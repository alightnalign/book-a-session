const { randomUUID } = require('crypto');
async function redis(...cmd) {
  const r = await fetch(process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN}` },
    body: JSON.stringify(cmd)
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}
const SLOT = /^\d{4}-\d\d-\d\dT\d\d:\d\d$/;
// Times are stored as India time (UTC+5:30)
const nowIST = () => new Date(Date.now() + 19800000).toISOString().slice(0, 16);
const open = async () => {
  const [slots, held] = await Promise.all([redis('SMEMBERS', 'slots'), redis('HKEYS', 'held')]);
  const now = nowIST();
  return slots.filter(s => s > now && !held.includes(s)).sort();
};

const when = s => {
  const [d, t] = s.split('T'), [h, m] = t.split(':');
  return `${d.split('-').reverse().join('/')} at ${h % 12 || 12}:${m} ${h < 12 ? 'AM' : 'PM'} IST`;
};

// Sends one email through Resend. A failure never blocks the booking.
async function mail(to, subject, message) {
  const { RESEND_API_KEY: key, MAIL_FROM: from, MAIL_REPLY_TO: replyTo } = process.env;
  if (!key || !from) return false;
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from, to: to.email, reply_to: replyTo || undefined, subject,
        text: `Hi ${to.name.slice(0, 80)},\n\n${message}\n\nThank you,\nSh Mustansir Dungarpurwala`
      })
    });
    if (!r.ok) console.error(await r.text());
    return r.ok;
  } catch (e) { console.error(e); return false; }
}

module.exports = async (req, res) => {
  const fail = (code, error) => res.status(code).json({ error });
  try {
    if (req.method === 'GET') return res.json({ slots: await open() });
    const b = req.body || {};
    if (b.action === 'book') {
      const f = {};
      for (const k of ['type', 'slot', 'name', 'email', 'phone', 'about']) f[k] = String(b[k] || '').trim().slice(0, 1000);
      if (!['In person', 'Online', 'Phone call'].includes(f.type) || !f.name ||
          !/^\S+@\S+\.\S+$/.test(f.email) || f.phone.replace(/\D/g, '').length < 7)
        return fail(400, 'Check your name, email and phone number.');
      const id = randomUUID();
      if (!(await open()).includes(f.slot) || !(await redis('HSETNX', 'held', f.slot, id)))
        return fail(409, 'That time was just taken. Pick another.');
      await redis('HSET', 'bookings', id, JSON.stringify({ ...f, id, status: 'pending' }));
      const emailed = await mail(f, 'We received your meeting request',
        `We have received your request for a meeting on ${when(f.slot)} (${f.type}). We will get back to you shortly.`);
      return res.json({ ok: true, emailed });
    }
    // Everything below is admin only
    if (!process.env.ADMIN_PASSWORD || b.password !== process.env.ADMIN_PASSWORD) return fail(401, 'Wrong password.');
    let warning;
    if (b.action === 'add') {
      const s = [].concat(b.slots || []).filter(x => SLOT.test(x)).slice(0, 200);
      if (s.length) await redis('SADD', 'slots', ...s);
    }
    if (b.action === 'remove') await redis('SREM', 'slots', b.slot);
    if (['attended', 'missed'].includes(b.action)) {
      const raw = await redis('HGET', 'bookings', b.id);
      if (!raw) return fail(404, 'Meeting not found.');
      const m = JSON.parse(raw);
      if (m.status !== 'approved' || m.slot >= nowIST()) return fail(400, 'Only past approved meetings can be marked.');
      m.outcome = b.action;
      await redis('HSET', 'bookings', m.id, JSON.stringify(m));
    }
    if (['approve', 'reject', 'reschedule'].includes(b.action)) {
      const raw = await redis('HGET', 'bookings', b.id);
      if (!raw) return fail(404, 'Meeting not found.');
      const m = JSON.parse(raw);
      if (m.status === 'rejected') return fail(400, 'This meeting was already rejected.');
      const was = m.status, old = m.slot;
      if (b.action === 'approve') m.status = 'approved';
      if (b.action === 'reject') {
        m.status = 'rejected';
        await redis('HDEL', 'held', m.slot);
      }
      if (b.action === 'reschedule' && b.slot !== m.slot) {
        if (!SLOT.test(b.slot)) return fail(400, 'Pick a new date and time.');
        if (!(await redis('HSETNX', 'held', b.slot, m.id))) return fail(409, 'Another meeting is at that time.');
        await redis('HDEL', 'held', m.slot);
        m.slot = b.slot;
        delete m.outcome;
      }
      await redis('HSET', 'bookings', m.id, JSON.stringify(m));
      // Email on approval, and again if an approved meeting is moved
      if (m.status === 'approved' && (was !== 'approved' || m.slot !== old)) {
        const sent = await mail(m, was === 'approved' ? 'Your meeting has been rescheduled' : 'Your meeting is confirmed',
          `Your meeting (${m.type}) has been scheduled for ${when(m.slot)}.`);
        if (!sent) warning = 'Saved, but the email did not send. Please contact them directly.';
      }
    }
    const [all, slots] = await Promise.all([redis('HVALS', 'bookings'), open()]);
    res.json({ bookings: all.map(x => JSON.parse(x)), slots, warning });
  } catch (e) {
    console.error(e);
    fail(500, 'Server error. Check the database setup.');
  }
};
