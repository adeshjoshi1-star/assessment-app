'use strict';
const ExcelJS = require('exceljs');

const HEADERS = {
  tutors: ['Tutor ID', 'Name', 'Type', 'Languages', 'Min Age', 'Max Age'],
  availability: ['ID', 'Tutor ID', 'Date From', 'Date To', 'Weekdays', 'Start IST', 'End IST'],
  batches: ['ID', 'Tutor ID', 'Date From', 'Date To', 'Weekdays', 'Start IST', 'End IST', 'Reason'],
};
function date(value) {
  const text = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || new Date(text).toISOString().slice(0, 10) !== text) throw new Error('Use date YYYY-MM-DD');
  return text;
}
function time(value) {
  const text = String(value || '').trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) throw new Error('Use 24-hour time HH:mm');
  return text;
}
function expand(row, kind) {
  const first = date(row['Date From']);
  const last = date(row['Date To'] || first);
  const startTime = time(row['Start IST']);
  const endTime = time(row['End IST']);
  const days = String(row.Weekdays || '0,1,2,3,4,5,6').split(',').map(s => Number(s.trim()));
  if (days.some(n => !Number.isInteger(n) || n < 0 || n > 6)) throw new Error('Weekdays must be 0–6, Sunday=0');
  const length = (Date.parse(last) - Date.parse(first)) / 86400000;
  if (length < 0 || length > 366) throw new Error('Date range must be between 1 and 367 days');
  if (!row.ID || !row['Tutor ID']) throw new Error('ID and Tutor ID required');
  const output = [];
  for (let i = 0; i <= length; i++) {
    const d = new Date(Date.parse(first) + i * 86400000);
    if (!days.includes(d.getUTCDay())) continue;
    const day = d.toISOString().slice(0, 10);
    const endDay = endTime <= startTime ? new Date(d.getTime() + 86400000).toISOString().slice(0, 10) : day;
    output.push({ id: `import:${kind}:${row.ID}:${day}`, sourceId: String(row.ID), tutorId: String(row['Tutor ID']),
      start: `${day}T${startTime}:00+05:30`, end: `${endDay}T${endTime}:00+05:30`,
      ...(kind === 'batches' ? { kind: 'batch', reason: String(row.Reason || row.ID), status: 'active' } : {}) });
  }
  if (!output.length) throw new Error('No matching weekdays in range');
  return output;
}
function convertRows(rows, kind) {
  if (!HEADERS[kind]) throw new Error('Unknown import kind');
  const records = [], errors = [];
  rows.forEach((row, index) => {
    try {
      if (kind === 'tutors') {
        if (!row['Tutor ID'] || !row.Name || !['full-time', 'demo'].includes(row.Type)) throw new Error('Tutor ID, Name and Type (full-time/demo) required');
        const languages = String(row.Languages || '').split(',').map(s => s.trim()).filter(Boolean);
        const minAge = Number(row['Min Age'] || 0), maxAge = Number(row['Max Age'] || 100);
        if (!languages.length || !Number.isInteger(minAge) || !Number.isInteger(maxAge) || minAge < 0 || maxAge < minAge) throw new Error('Invalid language or age range');
        records.push({ id: String(row['Tutor ID']), name: String(row.Name), type: row.Type, languages, minAge, maxAge, active: true });
      } else records.push(...expand(row, kind));
    } catch (error) { errors.push({ row: index + 2, error: error.message }); }
  });
  const seen = new Set();
  for (const record of records) {
    if (seen.has(record.id)) errors.push({ error: `Duplicate ID ${record.id}` });
    seen.add(record.id);
  }
  if (records.length > 10000) errors.push({ error: 'Maximum 10,000 expanded entries per upload' });
  return { records, errors };
}
async function readWorkbook(buffer, kind) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(buffer);
  const sheet = book.worksheets[0];
  if (!sheet || sheet.rowCount > 1001) throw new Error('Use one template sheet with at most 1,000 rows');
  const headers = sheet.getRow(1).values.slice(1).map(v => String(v || '').trim());
  if (HEADERS[kind].some(h => !headers.includes(h))) throw new Error('Columns do not match the downloadable template');
  const rows = [];
  sheet.eachRow((r, number) => {
    if (number === 1) return;
    const row = {};
    headers.forEach((h, i) => {
      const cell = r.getCell(i + 1);
      if (cell.formula) throw new Error(`Formula not allowed in row ${number}`);
      row[h] = cell.value instanceof Date ? cell.value.toISOString().slice(0, 10) : cell.text.trim();
    });
    if (Object.values(row).some(Boolean)) rows.push(row);
  });
  return convertRows(rows, kind);
}
async function template(kind) {
  if (!HEADERS[kind]) throw new Error('Unknown template');
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet(kind);
  sheet.addRow(HEADERS[kind]);
  sheet.getRow(1).font = { bold: true };
  sheet.columns.forEach(column => { column.width = 22; column.numFmt = '@'; });
  const help = book.addWorksheet('Instructions');
  ['Fill the first sheet; do not rename headers. No sample rows are imported automatically.',
    'Tutor IDs must match an existing tutor login. Find IDs in the booking Admin setup.',
    'Type: full-time or demo. Languages: comma separated. All dates: YYYY-MM-DD. Times: HH:mm in IST.',
    'Weekdays: comma separated 0–6, Sunday=0. Blank means every day. End before start means next day.',
    'IDs are stable timetable/batch identifiers. Reusing the same IDs previews updates; new IDs add records.',
    'Imports are an upsert, not a full replacement. Missing rows are NOT removed. Cancel obsolete records explicitly.',
    'Always review the preview and conflicts before applying. Maximum 1,000 source rows / 10,000 expanded rows.']
    .forEach(text => help.addRow([text]));
  help.getColumn(1).width = 120;
  return book.xlsx.writeBuffer();
}
module.exports = { HEADERS, date, time, expand, convertRows, readWorkbook, template };
