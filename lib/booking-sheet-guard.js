'use strict';
const { sameTutorName, normalizeTutorName } = require('./tutors');

function sheetDate(raw) {
  const text = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)) return text.slice(0,10);
  const short = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2})$/);
  // Trial 2.0's short-year dates are day/month/year.
  if (short) return `20${short[3]}-${short[2].padStart(2,'0')}-${short[1].padStart(2,'0')}`;
  const numeric = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  // Operational sheet uses US date formatting, as displayed by the existing app.
  if (numeric) return `${numeric[3]}-${numeric[1].padStart(2, '0')}-${numeric[2].padStart(2, '0')}`;
  const named = text.match(/^(\d{1,2})[ -]([A-Za-z]{3,9})[ ,/-]+(\d{4})$/);
  if (named) {
    const month = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(named[2].slice(0,3).toLowerCase()) + 1;
    if (month) return `${named[3]}-${String(month).padStart(2,'0')}-${named[1].padStart(2,'0')}`;
  }
  throw new Error('Unrecognized operational sheet date');
}
function sheetStart(row) {
  const day = sheetDate(row.date);
  const match = String(row.time || '').trim().replace(/\s*IST$/i,'').trim().match(/^(\d{1,2})(?:[:.](\d{2})(?::\d{2})?)?\s*(AM|PM)?$/i);
  if (!match) throw new Error('Unrecognized operational sheet time');
  let hour = Number(match[1]); const minute = Number(match[2] || 0);
  if (match[3]) { if (hour < 1 || hour > 12) throw new Error('Invalid hour'); hour = hour % 12 + (match[3].toLowerCase() === 'pm' ? 12 : 0); }
  if (hour > 23 || minute > 59 || new Date(day).toISOString().slice(0,10) !== day) throw new Error('Invalid date/time');
  return `${day}T${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}:00+05:30`;
}
function operationalBlocks(tutors, rows, syncedAt, now = Date.now()) {
  const blocks = [], warnings = [], unassigned = [];
  const ready = Boolean(syncedAt && now - Date.parse(syncedAt) < 5 * 60000);
  if (!ready) warnings.push('Operational demo sheet is not fresh; new bookings are paused until synchronization succeeds.');
  for (const row of rows) {
    const matching = tutors.filter(tutor => sameTutorName(tutor.name, row.tutor_name));
    if (/cancel|not done|converted|demo done|reschedul/i.test(row.sheet_status || row.demo_status || '')) continue;
    const pending = !normalizeTutorName(row.tutor_name) && row.student_name;
    if (!matching.length && !pending) continue;
    let start;
    try { start = sheetStart(row); } catch (_) {
      // A known old date with a malformed time cannot affect new slots.
      try { if (Date.parse(`${sheetDate(row.date)}T23:59:59+05:30`) < now) continue; } catch (_) {}
      warnings.push(`Trial row ${row.row}: date/time needs review; ${row.tutor_name} is blocked until corrected.`);
      for (const tutor of matching) blocks.push({ id: `trial-invalid:${row.row}:${tutor.id}`, tutorId: tutor.id,
        start: new Date(now).toISOString(), end: new Date(now + 367 * 86400000).toISOString(),
        kind: 'other', reason: `Unresolved Trial 2.0 date/time, row ${row.row}`, status: 'active' });
      continue;
    }
    const end = new Date(Date.parse(start) + 30 * 60000).toISOString();
    if (Date.parse(end)+30*60000 <= now) continue;
    if (pending) unassigned.push({...row,start,end});
    for (const tutor of matching) blocks.push({ id: `trial:${row.row}:${tutor.id}`, tutorId: tutor.id, start, end,
      kind: 'other', demo: true, reason: `Existing Trial 2.0 demo, row ${row.row}`, status: 'active' });
  }
  return { blocks, warnings, ready, unassigned };
}
module.exports = { operationalBlocks, sheetDate, sheetStart };
