const $ = id => document.getElementById(id);
const nowIST = () => new Date(Date.now() + 19800000).toISOString().slice(0, 16);
const fmtDay = s => s.slice(0, 10).split('-').reverse().join('/');
const fmtTime = s => { const [h, m] = s.slice(11).split(':'); return `${h % 12 || 12}:${m} ${h < 12 ? 'AM' : 'PM'}`; };
async function call(body) {
  const r = await fetch('/api/data', body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({ error: 'Server error. Check the Vercel setup.' }));
  if (!r.ok || d.error) throw Error(d.error);
  return d;
}
// Open the calendar or clock when any part of a date/time box is clicked
document.addEventListener('click', e => {
  const i = e.target.closest('input[type=date],input[type=time],input[type=datetime-local]');
  if (i && i.showPicker) try { i.showPicker(); } catch {}
});
