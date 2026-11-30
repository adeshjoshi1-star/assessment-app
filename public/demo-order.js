(function (root) {
  'use strict';
  function timestamp(entry) {
    const date = String(entry.date || '').trim();
    let y, m, d, match;
    if ((match = date.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) [, y, m, d] = match;
    else if ((match = date.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2}|\d{4})$/))) {
      [, d, m, y] = match; if (y.length === 2) y = '20' + y;
    } else return null;
    y = +y; m = +m; d = +d;
    const check = new Date(Date.UTC(y, m - 1, d));
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return null;
    const time = String(entry.time || '').trim().replace(/\./g, '').match(/^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(am|pm)?$/i);
    if (!time) return null;
    let h = +time[1], min = +(time[2] || 0);
    if (min > 59 || (time[3] ? h < 1 || h > 12 : h > 23)) return null;
    if (time[3]) h = h % 12 + (time[3].toLowerCase() === 'pm' ? 12 : 0);
    return Date.UTC(y, m - 1, d, h, min) - 330 * 60000;
  }
  function compare(a, b) {
    const x = timestamp(a), y = timestamp(b);
    if (x === null && y !== null) return 1;
    if (y === null && x !== null) return -1;
    return (x === null ? 0 : x - y) || Number(a.row) - Number(b.row);
  }
  function pending(e) {
    return visibleToTutor(e) && !e.has_assessment && !/cancel|not done|not conducted/i.test(e.demo_status || '');
  }
  function visibleToTutor(e) {
    return String(e.sheet_status || '').trim().toLowerCase() !== 'rescheduled';
  }
  function overdue(e, now = Date.now()) {
    const t = timestamp(e);
    return pending(e) && t !== null && t + 45 * 60000 <= now;
  }
  const api = { timestamp, compare, pending, overdue, visibleToTutor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DemoOrder = api;
})(typeof window !== 'undefined' ? window : this);
