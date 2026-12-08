'use strict';
const crypto = require('crypto');
const { freeTutors } = require('./demo-scheduling');

// Internal capacity holds, not confirmed portal bookings or writes to Trial 2.0.
function createTrialReservations(db) {
  db.exec('CREATE TABLE IF NOT EXISTS trial_reservations (id TEXT PRIMARY KEY, payload TEXT NOT NULL)');
  const save = db.prepare('INSERT INTO trial_reservations VALUES (?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload');
  return db.transaction((state, rows, now = Date.now()) => {
    const previous = new Map(db.prepare('SELECT * FROM trial_reservations').all().map(r=>[r.id,JSON.parse(r.payload)]));
    const holds = [], issues = [], seen = new Set();
    // Age eligibility is intentionally deferred for demo scheduling.
    const effective = {...state, tutors:state.tutors.map(t=>({...t,minAge:0,maxAge:100})), blocks:[...state.blocks]};
    const candidates = [];
    for (const row of rows) {
      if (Date.parse(row.end)+30*60000 <= now) continue;
      const languages = String(row.language||'').split(/[/,;|]+/).map(s=>s.trim()).filter(Boolean);
      const identity = [row.student_name?.trim().toLowerCase(),String(row.phone||'').replace(/\D/g,''),row.start,languages.map(l=>l.toLowerCase()).sort().join('/')];
      const id = 'trial-reservation:'+crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0,32);
      if(seen.has(id))continue;
      seen.add(id); candidates.push({...row,id,languages});
    }
    function choices(row) {
      const byId = new Map();
      for(const language of row.languages)for(const tutor of freeTutors(effective,{start:row.start,end:row.end,language,minAge:0,maxAge:100}))byId.set(tutor.id,tutor);
      return [...byId.values()];
    }
    for(const row of candidates)row.initialChoices=choices(row).length;
    candidates.sort((a,b)=>Number(previous.has(b.id))-Number(previous.has(a.id)) || a.initialChoices-b.initialChoices || Date.parse(a.start)-Date.parse(b.start) || a.id.localeCompare(b.id));
    for(const row of candidates) {
      const available = choices(row), old = previous.get(row.id);
      const tutor = available.find(t=>t.id===old?.tutorId) || available.sort((a,b)=>a.languages.length-b.languages.length || a.id.localeCompare(b.id))[0];
      if(!tutor){issues.push({row:row.row,start:row.start,language:row.language,reason:row.languages.length?'No suitable free tutor':'Language missing'});continue;}
      const hold = {id:row.id,row:row.row,tutorId:tutor.id,tutorName:tutor.name,studentName:row.student_name||'',language:row.language,start:row.start,end:row.end,kind:'other',demo:true,status:'active',source:'trial-reservation',reservedAt:old?.reservedAt||new Date(now).toISOString(),reason:'Reserved for unassigned Trial 2.0 demo, row '+row.row};
      holds.push(hold);effective.blocks.push(hold);save.run(hold.id,JSON.stringify(hold));
    }
    const retained = new Set(holds.map(h=>h.id));
    for(const id of previous.keys())if(!retained.has(id))db.prepare('DELETE FROM trial_reservations WHERE id=?').run(id);
    return {holds,issues};
  });
}
module.exports = {createTrialReservations};
