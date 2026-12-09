const {test}=require('node:test');
const assert=require('node:assert/strict');
const Database=require('better-sqlite3');
const {createEteSchedule,validateSnapshot}=require('../lib/ete-schedule');
function snapshot(){const now=new Date();const day=new Date(now.getTime()+330*60000).toISOString().slice(0,10);const end=new Date(Date.parse(day)+90*86400000).toISOString().slice(0,10);return {schemaVersion:1,timezone:'Asia/Kolkata',generatedAt:now.toISOString(),from:day,through:end,tutors:[{id:'external-a',name:'Tutor A',enabled:true}],availability:[{id:'ete:availability:a',tutorId:'external-a',start:day+'T10:00:00+05:30',end:day+'T12:00:00+05:30'}],blocks:[{id:'ete:batch:b',tutorId:'external-a',start:day+'T10:30:00+05:30',end:day+'T11:00:00+05:30',kind:'batch',reason:'Batch A',status:'active'}],issues:[]};}
function harness(t){const db=new Database(':memory:'),users=new Database(':memory:');users.exec("CREATE TABLE users(id INTEGER,name TEXT,role TEXT);INSERT INTO users VALUES(2,'Tutor A','teacher')");t.after(()=>{db.close();users.close();});let payload=snapshot(),fail=false;const sync=createEteSchedule({db,users,enabled:true,secret:'x'.repeat(64),fetcher:async(url,opts)=>{assert.equal(opts.headers.Authorization,'Bearer '+'x'.repeat(64));if(fail)throw Error('network');return {ok:true,text:async()=>JSON.stringify(payload)};}});return {db,users,sync,set(p){payload=p;},fail(){fail=true;}};}
test('sync maps stable identity, replaces owned availability and keeps manual blocks/bookings',async t=>{const h=harness(t);await h.sync.refresh();assert.equal(h.sync.view().ready,true);const state={tutors:[{id:'2'}],availability:[{tutorId:'2',id:'manual'},{tutorId:'3',id:'other'}],blocks:[{id:'manual-block'}],bookings:[{id:'fixed'}]};const applied=h.sync.apply(state).state;assert.equal(applied.availability.length,2);assert.equal(applied.availability[1].tutorId,'2');assert.equal(applied.blocks.length,2);assert.deepEqual(applied.bookings,state.bookings);await h.sync.refresh();assert.equal(h.sync.apply(state).state.blocks.length,2);const p=snapshot();p.tutors[0].name='Renamed tutor';p.availability=[];p.blocks=[];h.set(p);await h.sync.refresh();assert.deepEqual(h.sync.apply(state).state.availability,[state.availability[1]]);assert.equal(h.sync.view().tutors[0].id,'2');});
test('invalid snapshots and failed requests retain last good state and pause bookings',async t=>{const h=harness(t);await h.sync.refresh();const good=h.sync.view().availability;const p=snapshot();p.blocks[0].tutorId='unknown';h.set(p);await h.sync.refresh();assert.deepEqual(h.sync.view().availability,good);assert.equal(h.sync.view().ready,false);h.fail();await h.sync.refresh();assert.equal(h.sync.view().ready,false);h.db.prepare('UPDATE ete_schedule_snapshot SET fetched_at=?').run('2020-01-01');assert.ok(h.sync.view().warnings.some(w=>w.includes('stale')));});
test('ambiguous names require explicit mapping without pausing bookings',async t=>{const h=harness(t);h.users.exec("INSERT INTO users VALUES(3,'Tutor A','teacher')");await h.sync.refresh();assert.equal(h.sync.view().unmatched.length,1);assert.equal(h.sync.view().ready,true);assert.ok(h.sync.view().warnings.some(w=>w.includes('matching assessment tutor login')));h.sync.mapTutor('external-a','2');assert.equal(h.sync.view().ready,true);assert.throws(()=>h.sync.mapTutor('missing','2'));});

test('source issues and unmatched tutors do not prevent bookings while known batch conflicts still block',async t=>{
  const h=harness(t),p=snapshot();
  p.issues=['Batch needs a tutor: Unassigned batch'];
  p.tutors.push({id:'unmatched',name:'Unlinked Tutor',enabled:true});
  p.availability.push({...p.availability[0],id:'ete:availability:unmatched',tutorId:'unmatched'});
  h.set(p);await h.sync.refresh();
  const slot=(id,start,end)=>({id,start:p.from+'T'+start+':00+05:30',end:p.from+'T'+end+':00+05:30',language:'Hindi',minAge:5,maxAge:12,capacity:1,active:true});
  const state={tutors:[{id:'2',name:'Tutor A',type:'demo',languages:['Hindi'],minAge:5,maxAge:12,active:true,parameters:{}}],availability:[],blocks:[],bookings:[],slots:[slot('blocked','10:30','11:00'),slot('available','11:00','11:45')]};
  const applied=h.sync.apply(state);
  assert.equal(applied.ready,true);
  assert.equal(applied.warnings.length,2);
  const {planBooking}=require('../lib/demo-scheduling');
  const request={id:'demo',agentId:'caller',studentName:'Test student',phone:'9999999999',age:8};
  const options={now:p.from+'T00:00:00+05:30'};
  assert.equal(planBooking(applied.state,{...request,slotId:'available'},options).tutorId,'2');
  assert.throws(()=>planBooking(applied.state,{...request,slotId:'blocked'},options),/Slot unavailable/);
});
test('snapshot rejects stale data and invalid intervals',()=>{const p=snapshot();p.generatedAt='2020-01-01T00:00:00Z';assert.throws(()=>validateSnapshot(p));const q=snapshot();q.blocks[0].end=q.blocks[0].start;assert.throws(()=>validateSnapshot(q));});

function withIndividual(p) {
  p.schemaVersion=2;
  p.individualHistory={days:28,from:new Date(Date.parse(p.generatedAt)-28*86400000).toISOString(),through:p.generatedAt,sessionCount:1,patternCount:1,latestSessionAt:new Date(Date.parse(p.generatedAt)-86400000).toISOString()};
  p.blocks.push({id:'ete:individual:a',tutorId:'external-a',start:p.from+'T11:00:00+05:30',end:p.from+'T11:45:00+05:30',kind:'individual',estimated:true,reason:'Estimated individual class (past 28 days)',status:'active'});
  return p;
}
test('individual history sync reduces capacity, flags existing bookings, and releases expired patterns',async t=>{
  const h=harness(t),p=snapshot();h.set(p);await h.sync.refresh();
  const state={tutors:[{id:'2',name:'Tutor A',type:'demo',languages:['Hindi'],active:true}],availability:[],blocks:[],bookings:[],slots:[{id:'slot',start:p.from+'T11:00:00+05:30',end:p.from+'T11:30:00+05:30',language:'Hindi',minAge:0,maxAge:100,capacity:1}]};
  const {reassess}=require('../lib/demo-scheduling'),options={now:p.from+'T00:00:00+05:30'};
  assert.equal(reassess(h.sync.apply(state).state,options).slots[0].remaining,1);
  withIndividual(p);h.set(p);await h.sync.refresh();
  assert.equal(h.sync.view().individualHistory.sessionCount,1);
  assert.equal(reassess(h.sync.apply(state).state,options).slots.length,0);
  state.bookings=[{id:'confirmed',slotId:'slot',tutorId:'2',start:state.slots[0].start,end:state.slots[0].end,status:'active'}];
  const applied=h.sync.apply(state).state;
  assert.deepEqual(applied.bookings,state.bookings);
  assert.match(reassess(applied,options).conflicts[0].reasons.join(' '),/individual/);
  p.blocks=p.blocks.filter(b=>b.kind!=='individual');p.individualHistory.sessionCount=0;p.individualHistory.patternCount=0;p.individualHistory.latestSessionAt=null;
  h.set(p);await h.sync.refresh();state.bookings=[];
  assert.equal(reassess(h.sync.apply(state).state,options).slots[0].remaining,1);
});
test('individual exports require fresh complete history metadata and estimate labels',()=>{
  const good=withIndividual(snapshot());assert.doesNotThrow(()=>validateSnapshot(good));
  for(const change of [p=>{delete p.individualHistory;},p=>{p.individualHistory.days=27;},p=>{p.individualHistory.through='2020-01-01T00:00:00Z';},p=>{p.blocks[1].estimated=false;},p=>{p.schemaVersion=1;}]){
    const p=structuredClone(good);change(p);assert.throws(()=>validateSnapshot(p));
  }
});

test('acknowledged issues stay hidden while new issues and source schedules remain visible',async t=>{
  const h=harness(t),p=snapshot();
  h.users.exec('DELETE FROM users');
  p.issues=['Batch needs a tutor: Ignored batch'];
  h.set(p);await h.sync.refresh();
  const muted=createEteSchedule({db:h.db,users:h.users,enabled:true,ignoredTutorIds:['external-a'],ignoredIssues:p.issues.slice()});
  assert.deepEqual(muted.view().warnings,[]);
  assert.deepEqual(muted.view().unmatched,[]);
  assert.equal(muted.view().availability.length,1);
  assert.equal(muted.view().blocks.length,1);
  assert.equal(muted.view().ready,true);
  p.issues.push('Batch needs a tutor: New batch');
  p.tutors.push({id:'new-tutor',name:'New Tutor',enabled:true});
  p.availability.push({...p.availability[0],id:'ete:availability:new',tutorId:'new-tutor'});
  h.set(p);await h.sync.refresh();
  assert.deepEqual(muted.view().warnings,['Batch needs a tutor: New batch','1 ETE tutors need a matching assessment tutor login.']);
  assert.equal(muted.view().unmatched[0].externalId,'new-tutor');
});

test('new Telugu tutor outside original roster gets synced half-hour slots excluding classes',async t=>{
 const h=harness(t),p=snapshot();h.set(p);await h.sync.refresh();
 const state={tutors:[{id:'2',name:'Tutor A',type:'demo',languages:['Telugu'],active:true}],availability:[],blocks:[],bookings:[],slots:[]};
 const effective=h.sync.apply(state).state;
 const now=Date.parse(p.from+'T00:00:00+05:30');
 require('../lib/weekly-demo-slots').extendPublishedSlots(state,now,effective.availability);
 assert.equal(state.slots.length,4);assert(state.slots.every(s=>s.language==='Telugu'&&s.tutorIds.includes('2')));
 const {reassess}=require('../lib/demo-scheduling');
 const available=reassess(h.sync.apply(state).state,{now:new Date(now).toISOString(),language:'Telugu'}).slots;
 assert.deepEqual(available.map(s=>s.start.slice(11,16)),['10:00','11:00','11:30']);
 state.tutors[0].active=false;
 assert.equal(reassess(h.sync.apply(state).state,{now:new Date(now).toISOString(),language:'Telugu'}).slots.length,0);
});
