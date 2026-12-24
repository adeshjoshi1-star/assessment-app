'use strict';
const { sameTutorName } = require('./tutors');
const { instant } = require('./demo-scheduling');
// One-off demo hours in IST. Never change the recurring ETE snapshot or class blocks.
function weekendException(rows, tutors, from, through) {
  const tutorId = '829';
  const tutor = tutors.find(t => t.id === tutorId && t.mapped && t.enabled);
  if (!tutor || !from || !through || from > '2026-12-27' || through < '2026-12-26') return rows;
  const first = '2026-12-26T00:00:00+05:30';
  const after = '2026-12-28T00:00:00+05:30';
  const start = Date.parse(first), end = Date.parse(after);
  const result = rows.flatMap(r => {
    if (r.tutorId !== tutorId || instant(r.end) <= start || instant(r.start) >= end) return [r];
    const outside = [];
    if (instant(r.start) < start) outside.push({...r, end:first});
    if (instant(r.end) > end) outside.push({...r, id:r.id + ':after', start:after});
    return outside;
  });
  if (from <= '2026-12-26') result.push({
    id:'exception:829:2026-12-26', tutorId, sourceId:tutor.externalId, source:'exception',
    start:'2026-12-26T10:00:00+05:30', end:'2026-12-26T22:00:00+05:30'
  });
  return result;
}
function validateSnapshot(data, now = Date.now()) {
  if (![1,2].includes(data?.schemaVersion) || data.timezone !== 'Asia/Kolkata' ||
      Math.abs(instant(data.generatedAt) - now) > 120000) throw new Error('Invalid or stale ETE snapshot');
  for (const field of ['tutors','availability','blocks','issues']) if (!Array.isArray(data[field])) throw new Error('Incomplete ETE snapshot');
  if (data.tutors.length > 2000 || data.availability.length + data.blocks.length > 200000) throw new Error('ETE snapshot too large');
  const ids = new Set();
  for (const t of data.tutors) {
    if (typeof t.id !== 'string' || !t.id || ids.has(t.id) || typeof t.name !== 'string' || typeof t.enabled !== 'boolean') throw new Error('Invalid ETE tutor');
    ids.add(t.id);
  }
  const records = new Set();
  const first = instant(data.from+'T00:00:00+05:30'), last = instant(data.through+'T00:00:00+05:30');
  if (first > now || last < now + 86400000 || last-first > 92*86400000) throw new Error('Invalid ETE date horizon');
  for (const r of [...data.availability,...data.blocks]) {
    if (typeof r.id !== 'string' || !r.id.startsWith('ete:') || records.has(r.id) || !ids.has(r.tutorId) ||
        instant(r.start) < first || instant(r.end) > last || instant(r.end) <= instant(r.start)) throw new Error('Invalid ETE schedule interval');
    records.add(r.id);
  }
  if (data.blocks.some(b => !(b.kind === 'batch' || (data.schemaVersion === 2 && b.kind === 'individual' && b.estimated === true)) || b.status !== 'active' || typeof b.reason !== 'string' || !b.reason)) throw new Error('Invalid ETE class block');
  if (data.schemaVersion === 2) {
    const h = data.individualHistory;
    if (!h || h.days !== 28 || instant(h.through) !== instant(data.generatedAt) ||
        instant(h.through)-instant(h.from) !== 28*86400000 ||
        !Number.isInteger(h.sessionCount) || h.sessionCount < 0 ||
        !Number.isInteger(h.patternCount) || h.patternCount < 0 ||
        (h.latestSessionAt !== null && (instant(h.latestSessionAt) < instant(h.from) || instant(h.latestSessionAt) >= instant(h.through)))) {
      throw new Error('Invalid ETE individual history');
    }
  }
  if (data.issues.some(i=>typeof i !== 'string')) throw new Error('Invalid ETE issues');
  return data;
}
function configuredList(name) {
  try {
    const values = JSON.parse(process.env[name] || '[]');
    return Array.isArray(values) ? values.filter(value => typeof value === 'string') : [];
  } catch { return []; }
}
function createEteSchedule({db, users, enabled = process.env.ETE_SCHEDULE_SYNC_ENABLED === 'true',
  ignoredTutorIds = configuredList('ETE_SCHEDULE_IGNORED_TUTOR_IDS'),
  ignoredIssues = configuredList('ETE_SCHEDULE_IGNORED_ISSUES'),
  secret = process.env.ETE_SCHEDULE_SYNC_SECRET, fetcher = fetch,
  url = 'https://ete-portal-production.up.railway.app/api/integrations/assessment/schedule'}) {
  db.exec(`CREATE TABLE IF NOT EXISTS ete_schedule_snapshot (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL, fetched_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ete_tutor_mapping (external_id TEXT PRIMARY KEY, tutor_id TEXT UNIQUE NOT NULL);`);
  let running = false, error = null;
  async function refresh() {
    if (!enabled || running) return;
    running = true;
    try {
      if (!secret || secret.length < 32) throw new Error('ETE schedule credential is not configured');
      const response = await fetcher(url, {headers:{Authorization:'Bearer '+secret}, signal:AbortSignal.timeout(15000), redirect:'error', cache:'no-store'});
      if (!response.ok) throw new Error(`ETE schedule request failed (${response.status})`);
      const text = await response.text();
      if (text.length > 20*1024*1024) throw new Error('ETE snapshot too large');
      const data = validateSnapshot(JSON.parse(text));
      db.transaction(()=>{
        const previous = db.prepare('SELECT payload FROM ete_schedule_snapshot WHERE id=1').get();
        if (previous && instant(JSON.parse(previous.payload).generatedAt) > instant(data.generatedAt)) throw new Error('Out-of-order ETE snapshot');
        db.prepare('INSERT INTO ete_schedule_snapshot VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,fetched_at=excluded.fetched_at')
          .run(JSON.stringify(data),new Date().toISOString());
        const accounts = users.prepare("SELECT id,name FROM users WHERE role='teacher'").all();
        for (const t of data.tutors) {
          if (db.prepare('SELECT 1 FROM ete_tutor_mapping WHERE external_id=?').get(t.id)) continue;
          const candidates = accounts.filter(a=>sameTutorName(a.name,t.name));
          if (candidates.length===1 && data.tutors.filter(other=>sameTutorName(other.name,t.name)).length===1)
            db.prepare('INSERT OR IGNORE INTO ete_tutor_mapping VALUES (?,?)').run(t.id,String(candidates[0].id));
        }
      }).immediate();
      error = null;
    } catch (e) { error = e.message.startsWith('ETE') || e.message.includes('snapshot') ? e.message : 'Could not refresh ETE schedule'; }
    finally { running = false; }
  }
  function view() {
    const row = db.prepare('SELECT * FROM ete_schedule_snapshot WHERE id=1').get();
    const data = row ? JSON.parse(row.payload) : {tutors:[],availability:[],blocks:[],issues:[]};
    const accounts = users.prepare("SELECT id,name FROM users WHERE role='teacher'").all();
    const mappings = db.prepare('SELECT * FROM ete_tutor_mapping').all().filter(m=>accounts.some(a=>String(a.id)===m.tutor_id));
    const map = new Map(mappings.map(m=>[m.external_id,m.tutor_id]));
    const tutors = data.tutors.map(t=>({...t,externalId:t.id,id:map.get(t.id)||'ete:'+t.id,mapped:map.has(t.id)}));
    const unmatched = tutors.filter(t=>!t.mapped && !ignoredTutorIds.includes(t.externalId) && (data.availability.some(a=>a.tutorId===t.externalId) || data.blocks.some(b=>b.tutorId===t.externalId)));
    const warnings = data.issues.filter(issue=>!ignoredIssues.includes(issue));
    if (unmatched.length) warnings.push(`${unmatched.length} ETE tutors need a matching assessment tutor login.`);
    const fresh = !!row && Date.now()-Date.parse(row.fetched_at) <= 120000 && Date.now()-Date.parse(data.generatedAt) <= 120000;
    if (enabled && !fresh) warnings.push('ETE schedule sync is stale; new bookings are paused until it recovers.');
    if (error) warnings.push(error);
    // Incomplete source records and unresolved identities are advisory. They must
    // not prevent bookings using the schedules that are already configured.
    return {enabled,ready:!enabled||(fresh&&!error),lastSyncedAt:row?.fetched_at||null,through:data.through,
      individualHistory:data.individualHistory||null,
      warnings,unmatched,tutors,accounts,availability:weekendException(data.availability.map(r=>({...r,tutorId:map.get(r.tutorId)||'ete:'+r.tutorId,source:'ete'})),tutors,data.from,data.through),
      blocks:data.blocks.map(r=>({...r,tutorId:map.get(r.tutorId)||'ete:'+r.tutorId,source:'ete'}))};
  }
  function apply(state) {
    const info=view();
    if (!enabled) return {state,warnings:[],ready:true};
    const mappedIds = new Set(db.prepare('SELECT tutor_id FROM ete_tutor_mapping').all().map(m=>m.tutor_id));
    const configuredIds = new Set(state.tutors.map(t=>t.id));
    return {state:{...state,tutors:state.tutors.map(t=>({...t,active:t.active!==false && (!mappedIds.has(t.id)||info.tutors.some(e=>e.id===t.id&&e.enabled))})),availability:[...state.availability.filter(a=>!mappedIds.has(a.tutorId)),...info.availability.filter(a=>configuredIds.has(a.tutorId))],
      blocks:[...state.blocks,...info.blocks.filter(b=>configuredIds.has(b.tutorId))]},warnings:info.warnings,ready:info.ready};
  }
  function mapTutor(externalId,tutorId) {
    if (!view().tutors.some(t=>t.externalId===externalId) || !users.prepare("SELECT id FROM users WHERE id=? AND role='teacher'").get(tutorId)) throw new Error('Choose an existing ETE tutor and assessment tutor login');
    db.prepare('INSERT INTO ete_tutor_mapping VALUES(?,?) ON CONFLICT(external_id) DO UPDATE SET tutor_id=excluded.tutor_id').run(externalId,String(tutorId));
  }
  return {refresh,view,apply,mapTutor,start(){if(!enabled)return;void refresh();const timer=setInterval(()=>void refresh(),30000);timer.unref();return ()=>clearInterval(timer);}};
}
module.exports = {createEteSchedule,validateSnapshot,weekendException};
