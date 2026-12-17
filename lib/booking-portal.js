'use strict';
const express = require('express');
const {extendPublishedSlots} = require('./weekly-demo-slots');
const crypto = require('crypto');
const { reassess, planBooking, planBlock, validateState, instant } = require('./demo-scheduling');
const { readWorkbook, template, date, time } = require('./booking-import');
const { sameTutorName } = require('./tutors');
const { createEteSchedule } = require('./ete-schedule');

function createBookingPortal({ db, users, sameOrigin, loginRateLimit, bcrypt, externalSchedule }) {
  // Separate database: no migration of assessment/user/session tables.
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.exec(`CREATE TABLE IF NOT EXISTS booking_state (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS booking_agents (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS booking_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS booking_imports (id TEXT PRIMARY KEY, kind TEXT NOT NULL, filename TEXT NOT NULL, actor TEXT NOT NULL, applied_at TEXT NOT NULL, record_count INTEGER NOT NULL, changes TEXT NOT NULL);`);
  db.prepare('INSERT OR IGNORE INTO booking_state VALUES (1,0,?)').run(JSON.stringify({ tutors: [], slots: [], availability: [], blocks: [], bookings: [] }));
  const router = express.Router();
  const previews = new Map();
  const reserveTrials = require('./trial-reservations').createTrialReservations(db);
  const ete = createEteSchedule({db, users});
  ete.start();
  db.exec('CREATE TABLE IF NOT EXISTS booking_launch_backup (id INTEGER PRIMARY KEY, payload TEXT NOT NULL, created_at TEXT NOT NULL)');
  const read = db.transaction(() => {
    const row=db.prepare('SELECT * FROM booking_state WHERE id=1').get();
    const state=JSON.parse(row.payload);
    const policyChanges=state.tutors.some(t=>['41','14','832'].includes(t.id))?require('./booking-policy').applyBookingPolicy(state):0;
    const count=policyChanges+extendPublishedSlots(state,Date.now(),ete.apply(state).state.availability);
    if(count){
      db.prepare('INSERT OR IGNORE INTO booking_launch_backup VALUES(1,?,?)').run(row.payload,new Date().toISOString());
      validateState(state);
      db.prepare('UPDATE booking_state SET revision=revision+1,payload=? WHERE id=1').run(JSON.stringify(state));
    }
    return {...state,revision:row.revision+(count?1:0)};
  });
  function actor(req) {
    if (req.session?.userId) {
      const user = users.prepare('SELECT id, name, role FROM users WHERE id=?').get(req.session.userId);
      if (user && ['admin', 'teacher'].includes(user.role)) return { ...user, id: String(user.id), tutorId: String(user.id) };
    }
    const agent = req.session?.bookingAgent && db.prepare('SELECT id,name,active FROM booking_agents WHERE id=?').get(req.session.bookingAgent);
    return agent?.active ? { id: agent.id, name: agent.name, role: 'telecaller' } : null;
  }
  function auth(req, res, next) { req.bookingActor = actor(req); if (!req.bookingActor) return res.status(401).json({ error: 'Please sign in' }); next(); }
  function admin(req, res, next) { if (req.bookingActor.role !== 'admin') return res.status(403).json({ error: 'Administrator only' }); next(); }
  function callers(req, res, next) { if (!['admin', 'telecaller'].includes(req.bookingActor.role)) return res.status(403).json({ error: 'Caller or administrator only' }); next(); }
  function wrap(fn) { return (req, res, next) => Promise.resolve().then(() => fn(req, res)).catch(next); }
  function mutate(who, action, fn) {
    return db.transaction(() => {
      const state = read();
      const result = fn(state);
      validateState(state);
      const { revision, ...payload } = state;
      db.prepare('UPDATE booking_state SET revision=revision+1,payload=? WHERE id=1').run(JSON.stringify(payload));
      db.prepare('INSERT INTO booking_audit(actor,action,detail,created_at) VALUES (?,?,?,?)')
        .run(who.id, action, JSON.stringify({ id: result?.id || null, revision: revision + 1 }), new Date().toISOString());
      return result;
    }).immediate();
  }
  function withExternal(state) {
    const synced = ete.apply(state);
    state = synced.state;
    const external = externalSchedule ? externalSchedule(state.tutors) : { blocks: [], warnings: [], ready: true };
    state = {...state,blocks:[...state.blocks,...external.blocks]};
    const ready=external.ready && synced.ready;
    const trials=ready ? reserveTrials(state,external.unassigned||[]) : {holds:[],issues:[]};
    return {state:{...state,blocks:[...state.blocks,...trials.holds]},trialReservations:trials.holds,trialIssues:trials.issues,warnings:[...external.warnings,...synced.warnings],ready};
  }
  const noticeMs = 45 * 60 * 1000;
  function hasNotice(slot, now) {
    return instant(slot.start) >= now + noticeMs;
  }
  function planNewDemo(state, request) {
    const booking = planBooking(state, request);
    if (!hasNotice(booking, Date.now())) throw new Error('Book at least 45 minutes in advance. Refresh and choose a later slot.');
    return booking;
  }
  function assess(state, forBooking = false) {
    const ext = withExternal(state);
    const result = reassess(ext.state);
    if (!ext.ready) result.slots = [];
    else if (forBooking) {
      const now = Date.now();
      result.slots = result.slots.filter(slot => hasNotice(slot, now));
    }
    return { ...result, warnings: ext.warnings, ready: ext.ready, trialReservations:ext.trialReservations, trialIssues:ext.trialIssues };
  }
  // Shared callers can see availability and create bookings, never student lists
  // or administration data. Their server-side session scopes retry ownership.
  router.get('/public/slots', wrap((req,res)=>{
    if(!req.session.sharedBookingId) req.session.sharedBookingId=crypto.randomUUID();
    const result=assess(read(), true);
    res.set('Cache-Control','no-store').json({ready:result.ready,assessedAt:result.assessedAt,
      slots:result.slots.map(({id,start,end,language,minAge,maxAge,remaining,tutors})=>
        ({id,start,end,language,minAge,maxAge,remaining,tutors})),
      message:result.ready?'':'Availability is refreshing. Please try again shortly.'});
  }));
  const sharedAttempts=new Map();
  function sharedBookingRateLimit(req,res,next){
    const now=Date.now(),key=req.ip||req.socket.remoteAddress||'unknown';
    for(const [ip,attempts] of sharedAttempts)if(attempts[attempts.length-1]<now-60000)sharedAttempts.delete(ip);
    const recent=(sharedAttempts.get(key)||[]).filter(t=>t>now-60000);
    if(recent.length>=60)return res.status(429).json({error:'Too many booking attempts. Please wait a minute and retry.'});
    if(sharedAttempts.size>=10000&&!sharedAttempts.has(key))return res.status(429).json({error:'Please retry shortly.'});
    recent.push(now);sharedAttempts.set(key,recent);next();
  }
  router.post('/public/bookings', sameOrigin, sharedBookingRateLimit, wrap((req,res)=>{
    if(!req.session.sharedBookingId) throw new Error('Refresh the booking page before booking');
    const id=String(req.body.id||''), callerName=String(req.body.callerName||'').trim();
    if(!/^[a-zA-Z0-9-]{16,64}$/.test(id)) throw new Error('Booking request ID required');
    if(!callerName || callerName.length>120) throw new Error('Enter your caller name (maximum 120 characters)');
    const who={id:'shared:'+req.session.sharedBookingId};
    const booking=mutate(who,'shared-book',state=>{
      const existing=state.bookings.find(b=>b.id===id);
      if(existing){if(existing.agentId!==who.id)throw new Error('Duplicate request ID');return existing;}
      const ext=withExternal(state);
      if(!ext.ready)throw new Error('Availability is refreshing. Please try again shortly.');
      const planned=planNewDemo(ext.state,{...req.body,id,agentId:who.id});
      const normalize=p=>String(p).replace(/\D/g,'');
      if(planned.phone && state.bookings.some(b=>b.status!=='cancelled'&&normalize(b.phone)===normalize(planned.phone)&&instant(b.start)<instant(planned.end)&&instant(planned.start)<instant(b.end)))throw new Error('This phone already has a booking at this time');
      const saved={...planned,callerName,source:'shared-link',createdAt:new Date().toISOString()};
      state.bookings.push(saved);return saved;
    });
    const tutor=read().tutors.find(t=>t.id===booking.tutorId);
    res.set('Cache-Control','no-store').json({ok:true,booking:{id:booking.id,start:booking.start,end:booking.end,language:booking.language,tutorName:tutor?.name||'Assigned tutor',status:booking.status}});
  }));
  router.get('/schedule-sync', auth, admin, (req,res)=>res.json(ete.view()));
  router.post('/schedule-sync/mapping', auth, admin, sameOrigin, wrap((req,res)=>{ete.mapTutor(String(req.body.externalId),String(req.body.tutorId));res.json({ok:true});}));
  router.get('/me', (req, res) => res.json({ user: actor(req) }));
  router.get('/import-history', auth, admin, (req, res) => {
    res.json({ imports: db.prepare('SELECT * FROM booking_imports ORDER BY applied_at DESC, rowid DESC LIMIT 100').all()
      .map(record => ({ ...record, changes: JSON.parse(record.changes) })) });
  });
  router.post('/login', sameOrigin, loginRateLimit, wrap(async (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    const agent = db.prepare('SELECT * FROM booking_agents WHERE email=? AND active=1').get(email);
    if (!agent || !await bcrypt.compare(String(req.body.password || ''), agent.password)) return res.status(401).json({ error: 'Invalid email or password' });
    await new Promise((resolve, reject) => req.session.regenerate(error => error ? reject(error) : resolve()));
    req.session.bookingAgent = agent.id;
    res.json({ ok: true });
  }));
  router.get('/template/:kind', auth, admin, wrap(async (req, res) => {
    const buffer = await template(req.params.kind);
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', `attachment; filename="${req.params.kind}-template.xlsx"`).send(Buffer.from(buffer));
  }));
  router.get('/state', auth, wrap((req, res) => {
    const state = read();
    const who = req.bookingActor;
    const result = assess(state, who.role !== 'teacher');
    const bookings = state.bookings.filter(b => who.role === 'admin' || (who.role === 'teacher' ? b.tutorId === who.tutorId : b.agentId === who.id))
      .map(b => ({ ...b, tutorName: state.tutors.find(t => t.id === b.tutorId)?.name || b.tutorId }));
    if (who.role === 'admin') return res.json({ ...state, ...result, configuredSlots: state.slots,
      user: who, bookings, accounts: users.prepare("SELECT id,name FROM users WHERE role='teacher' ORDER BY name").all(),
      agents: db.prepare('SELECT id,name,email,active FROM booking_agents ORDER BY name').all(),
      audit: db.prepare('SELECT * FROM booking_audit ORDER BY id DESC LIMIT 50').all() });
    // Reasons and student contact details of other callers/tutors never leave the server.
    res.json({ user: who, revision: state.revision, assessedAt: result.assessedAt, ready: result.ready,
      warnings: result.ready ? [] : ['Availability temporarily paused until schedule synchronization issues are resolved.'],
      trialReservations:(result.trialReservations||[]).filter(r=>who.role!=='teacher'||r.tutorId===who.tutorId).map(({studentName,...safe})=>safe),
      trialIssues:who.role==='teacher'?[]:result.trialIssues,
      slots: who.role === 'teacher' ? result.slots.filter(s=>s.tutors.some(t=>t.id===who.tutorId)).map(s=>({...s, remaining:1, capacity:1, tutorIds:[who.tutorId], tutors:s.tutors.filter(t=>t.id===who.tutorId)})) : result.slots, bookings,
      tutors: who.role === 'teacher' ? state.tutors.filter(t => t.id === who.tutorId) : [],
      availability: who.role === 'teacher' ? state.availability.filter(a => a.tutorId === who.tutorId) : [],
      blocks: who.role === 'teacher' ? state.blocks.filter(b => b.tutorId === who.tutorId) : [],
      conflicts: who.role === 'teacher' ? result.conflicts.filter(c => c.tutorId === who.tutorId) : [] });
  }));
  router.post('/tutors', auth, admin, sameOrigin, wrap((req, res) => {
    const { id, type, languages, minAge, maxAge } = req.body;
    const account = users.prepare("SELECT id,name FROM users WHERE id=? AND role='teacher'").get(id);
    if (!account) throw new Error('Select an existing tutor login');
    if (!Array.isArray(languages) || !languages.length || languages.some(l => typeof l !== 'string' || !l.trim())) throw new Error('Choose languages');
    if (!Number.isInteger(minAge) || !Number.isInteger(maxAge) || minAge < 0 || maxAge < minAge) throw new Error('Invalid age range');
    const parameters = req.body.parameters || {};
    if (typeof parameters !== 'object' || Array.isArray(parameters) || Object.values(parameters).some(values => !Array.isArray(values) || values.some(v => typeof v !== 'string'))) throw new Error('Tutor parameters must contain lists of allowed values');
    const tutor = { id: String(account.id), name: account.name, type, languages: languages.map(l => l.trim()), minAge, maxAge, parameters, active: req.body.active !== false };
    mutate(req.bookingActor, 'configure-tutor', state => { state.tutors = [...state.tutors.filter(t => t.id !== tutor.id), tutor]; return tutor; });
    res.json({ ok: true });
  }));
  router.post('/agents', auth, admin, sameOrigin, wrap(async (req, res) => {
    const { name, email, password } = req.body;
    if (!name?.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || '') || typeof password !== 'string' || password.length < 12 || password.length > 72) throw new Error('Name, valid email and a 12–72 character password required');
    db.prepare('INSERT INTO booking_agents(id,name,email,password) VALUES (?,?,?,?)').run(crypto.randomUUID(), name.trim(), email.trim().toLowerCase(), await bcrypt.hash(password, 12));
    res.json({ ok: true });
  }));
  router.patch('/agents/:id', auth, admin, sameOrigin, wrap((req, res) => {
    db.prepare('UPDATE booking_agents SET active=? WHERE id=?').run(req.body.active ? 1 : 0, req.params.id);
    res.json({ ok: true });
  }));
  router.post('/slots', auth, admin, sameOrigin, wrap((req, res) => {
    const { day, startTime, duration, capacity, language, minAge, maxAge, repeatUntil, weekdays } = req.body;
    date(day); time(startTime);
    if (weekdays != null && (!Array.isArray(weekdays) || weekdays.some(n => !Number.isInteger(n) || n < 0 || n > 6))) throw new Error('Invalid weekdays');
    if (!Number.isInteger(duration) || duration < 15 || duration > 180) throw new Error('Duration must be 15–180 minutes');
    const until = date(repeatUntil || day);
    const count = (Date.parse(until) - Date.parse(day)) / 86400000;
    if (count < 0 || count > 90) throw new Error('Create up to 90 days of slots at once');
    const ids = [];
    mutate(req.bookingActor, 'add-slots', state => {
      for (let i = 0; i <= count; i++) {
        const d = new Date(Date.parse(day) + i * 86400000);
        if (Array.isArray(weekdays) && weekdays.length && !weekdays.includes(d.getUTCDay())) continue;
        const start = `${d.toISOString().slice(0, 10)}T${startTime}:00+05:30`;
        const end = new Date(instant(start) + duration * 60000).toISOString();
        if (state.slots.some(s => s.active !== false && s.start === start && s.language.toLowerCase() === String(language).toLowerCase() && s.minAge === minAge && s.maxAge === maxAge)) throw new Error('A slot with these parameters already exists');
        const slot = { id: crypto.randomUUID(), start, end, capacity, language, minAge, maxAge, parameters: req.body.parameters || {}, active: true };
        ids.push(slot.id); state.slots.push(slot);
      }
      if (!ids.length) throw new Error('No dates matched selected weekdays');
    });
    res.json({ ok: true, count: ids.length });
  }));
  router.patch('/slots/:id', auth, admin, sameOrigin, wrap((req, res) => {
    mutate(req.bookingActor, 'update-slot', state => {
      const slot = state.slots.find(s => s.id === req.params.id); if (!slot) throw new Error('Unknown slot');
      if (req.body.capacity != null) slot.capacity = req.body.capacity;
      if (req.body.active != null) slot.active = Boolean(req.body.active);
      return slot;
    }); res.json({ ok: true });
  }));
  router.post('/availability', auth, sameOrigin, wrap((req, res) => {
    if (!['admin','teacher'].includes(req.bookingActor.role)) return res.status(403).json({ error: 'Tutor or administrator only' });
    const record = { id: crypto.randomUUID(), tutorId: req.bookingActor.role === 'teacher' ? req.bookingActor.tutorId : String(req.body.tutorId), start: req.body.start, end: req.body.end, createdBy: req.bookingActor.id };
    mutate(req.bookingActor, 'availability', state => { state.availability.push(record); return record; }); res.json({ ok: true });
  }));
  router.delete('/availability/:id', auth, sameOrigin, wrap((req, res) => {
    mutate(req.bookingActor, 'remove-availability', state => {
      const record = state.availability.find(r => r.id === req.params.id);
      if (!record || (req.bookingActor.role !== 'admin' && (req.bookingActor.role !== 'teacher' || record.tutorId !== req.bookingActor.tutorId))) throw new Error('Not permitted');
      state.availability = state.availability.filter(r => r.id !== req.params.id);
    }); res.json({ ok: true });
  }));
  router.post('/blocks', auth, sameOrigin, wrap((req, res) => {
    const block = mutate(req.bookingActor, 'block', state => {
      const result = planBlock(state, { ...req.body, tutorId: req.bookingActor.role === 'teacher' ? req.bookingActor.tutorId : String(req.body.tutorId), id: crypto.randomUUID() }, req.bookingActor);
      state.blocks.push(result); return result;
    }); res.json({ ok: true, id: block.id });
  }));
  router.post('/blocks/:id/review', auth, admin, sameOrigin, wrap((req,res)=>{
    if(!['approve','reject'].includes(req.body.decision))throw new Error('Choose approve or reject');
    mutate(req.bookingActor,'review-time-off',state=>{
      const block=state.blocks.find(b=>b.id===req.params.id);
      if(!block || block.status!=='pending')throw new Error('Request is no longer pending');
      block.status=req.body.decision==='approve'?'active':'rejected';
      block.reviewedBy=req.bookingActor.id;block.reviewedAt=new Date().toISOString();
      return block;
    });res.json({ok:true});
  }));
  router.delete('/blocks/:id', auth, sameOrigin, wrap((req, res) => {
    mutate(req.bookingActor, 'cancel-block', state => {
      const block = state.blocks.find(b => b.id === req.params.id);
      if (!block || (req.bookingActor.role !== 'admin' && (req.bookingActor.role !== 'teacher' || block.createdBy !== req.bookingActor.id))) throw new Error('Not permitted');
      block.status = 'cancelled'; return block;
    }); res.json({ ok: true });
  }));
  router.post('/bookings', auth, callers, sameOrigin, wrap((req, res) => {
    const id = String(req.body.id || '');
    if (!/^[a-zA-Z0-9-]{16,64}$/.test(id)) throw new Error('Booking request ID required');
    const result = mutate(req.bookingActor, 'book', state => {
      const existing = state.bookings.find(b => b.id === id);
      if (existing) { if (existing.agentId !== req.bookingActor.id) throw new Error('Duplicate request ID'); return existing; }
      const ext = withExternal(state);
      if (!ext.ready) throw new Error('Operational sheet not synchronized; please try after refresh');
      const booking = planNewDemo(ext.state, { ...req.body, id, agentId: req.bookingActor.id });
      const normalize = p => String(p).replace(/\D/g, '');
      if (booking.phone && state.bookings.some(b => b.status !== 'cancelled' && normalize(b.phone) === normalize(booking.phone) && instant(b.start) < instant(booking.end) && instant(booking.start) < instant(b.end))) throw new Error('This phone already has a booking at this time');
      state.bookings.push({ ...booking, createdAt: new Date().toISOString() }); return booking;
    }); res.json({ ok: true, booking: result });
  }));
  router.post('/bookings/:id/cancel', auth, callers, sameOrigin, wrap((req, res) => {
    if (!String(req.body.reason || '').trim()) throw new Error('Cancellation reason required');
    mutate(req.bookingActor, 'cancel-booking', state => {
      const b = state.bookings.find(row => row.id === req.params.id);
      if (!b || (req.bookingActor.role !== 'admin' && b.agentId !== req.bookingActor.id)) throw new Error('Not permitted');
      b.status = 'cancelled'; b.cancelReason = req.body.reason.trim(); return b;
    }); res.json({ ok: true });
  }));
  router.post('/bookings/:id/reassign', auth, admin, sameOrigin, wrap((req, res) => {
    mutate(req.bookingActor, 'reassign-booking', state => {
      const old = state.bookings.find(b => b.id === req.params.id);
      if (!old || old.status === 'cancelled') throw new Error('Booking not found');
      const candidate = { ...state, bookings: state.bookings.filter(b => b.id !== old.id) };
      const ext = withExternal(candidate); if (!ext.ready) throw new Error('Sheet sync required');
      const next = planBooking(ext.state, { ...old, slotId: req.body.slotId || old.slotId, tutorId: req.body.tutorId || null, language: undefined });
      Object.assign(old, next); return old;
    }); res.json({ ok: true });
  }));
  router.get('/bookings/:id/options', auth, admin, wrap((req, res) => {
    const state = read(), booking = state.bookings.find(b => b.id === req.params.id);
    if (!booking || booking.status === 'cancelled') throw new Error('Booking not found');
    const candidate = withExternal({ ...state, bookings: state.bookings.filter(b => b.id !== booking.id) });
    res.json({ slots: candidate.ready ? reassess(candidate.state, { age: booking.age, language: booking.language==='Freelancer'?undefined:booking.language }).slots : [] });
  }));
  router.post('/import/:kind/preview', auth, admin, sameOrigin, express.raw({ type: 'application/octet-stream', limit: '2mb' }), wrap(async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new Error('Upload an XLSX file');
    const kind = req.params.kind;
    if (!['tutors', 'availability', 'batches'].includes(kind)) throw new Error('Unknown import kind');
    const parsed = await readWorkbook(req.body, kind);
    if (parsed.errors.length) return res.status(400).json({ error: 'Import contains errors', errors: parsed.errors });
    const state = read();
    if (kind === 'tutors') for (const tutor of parsed.records) {
      const account = users.prepare("SELECT name FROM users WHERE id=? AND role='teacher'").get(tutor.id);
      if (!account || !sameTutorName(account.name, tutor.name)) throw new Error(`Tutor ${tutor.id} does not match an existing login`);
      tutor.name = account.name;
    }
    const field = kind === 'batches' ? 'blocks' : kind;
    const changes = parsed.records.map(record => {
      const old = state[field].find(r => r.id === record.id);
      return { id: record.id, action: !old ? 'add' : JSON.stringify(old) === JSON.stringify(record) ? 'unchanged' : 'update', before: old || null, after: record };
    });
    const sourceIds = new Set(parsed.records.map(r => r.sourceId).filter(Boolean));
    const removed = kind === 'tutors' ? [] : state[field].filter(r => r.id.startsWith(`import:${kind}:`) && sourceIds.has(r.sourceId) && !parsed.records.some(n => n.id === r.id) && instant(r.start) > Date.now());
    for (const old of removed) changes.push({ id: old.id, action: 'remove', before: old, after: null });
    const apply = target => {
      const touched = new Set(changes.map(c => c.id));
      target[field] = [...target[field].filter(r => !touched.has(r.id)), ...parsed.records];
    };
    const candidate = structuredClone(state); apply(candidate); validateState(candidate);
    const conflicts = assess(candidate).conflicts;
    for (const [id, preview] of previews) if (preview.expires < Date.now()) previews.delete(id);
    if (previews.size >= 10) previews.delete(previews.keys().next().value);
    const token = crypto.randomUUID();
    const filename = String(req.query.filename || '').split(/[\\/]/).pop().replace(/[\x00-\x1f\x7f]/g, '').slice(0, 200);
    const counts = { add: 0, update: 0, unchanged: 0, remove: 0 };
    for (const change of changes) counts[change.action]++;
    previews.set(token, { actorId: req.bookingActor.id, revision: state.revision, expires: Date.now() + 15 * 60000, apply,
      kind, filename, recordCount: parsed.records.length, counts });
    res.json({ token, changes, conflicts, note: 'Only supplied stable IDs are updated. Other IDs remain unchanged. Review before applying.' });
  }));
  router.post('/import/apply', auth, admin, sameOrigin, wrap((req, res) => {
    const preview = previews.get(req.body.token);
    if (!preview || preview.actorId !== req.bookingActor.id || preview.expires < Date.now()) throw new Error('Preview expired; upload again');
    mutate(req.bookingActor, 'apply-import', state => {
      if (state.revision !== preview.revision) throw new Error('Schedule changed since preview; upload again');
      preview.apply(state);
      db.prepare('INSERT INTO booking_imports(id,kind,filename,actor,applied_at,record_count,changes) VALUES (?,?,?,?,?,?,?)')
        .run(req.body.token, preview.kind, preview.filename, req.bookingActor.id, new Date().toISOString(), preview.recordCount, JSON.stringify(preview.counts));
    });
    previews.delete(req.body.token); res.json({ ok: true });
  }));
  router.use((error, req, res, next) => {
    const message = error.code?.startsWith('SQLITE') ? 'Could not save: duplicate or conflicting record' : error.message;
    res.status(error.type === 'entity.too.large' ? 413 : 400).json({ error: message });
  });
  return router;
}
module.exports = { createBookingPortal };
