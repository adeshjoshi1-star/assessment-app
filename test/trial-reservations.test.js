const {test}=require('node:test');
const assert=require('node:assert/strict');
const Database=require('better-sqlite3');
const {createTrialReservations}=require('../lib/trial-reservations');
const {operationalBlocks}=require('../lib/booking-sheet-guard');
const {reassess}=require('../lib/demo-scheduling');
const at=m=>`2090-01-01T${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}:00+05:30`;
const now=Date.parse(at(480));
function fixture(){return {tutors:[{id:'a',name:'Tutor A',type:'demo',languages:['English'],minAge:5,maxAge:15},{id:'b',name:'Tutor B',type:'full-time',languages:['English','Hindi']}],availability:['a','b'].map(tutorId=>({tutorId,start:at(540),end:at(900)})),blocks:[],bookings:[],slots:[600,630,660].map(m=>({id:String(m),start:at(m),end:at(m+30),language:'English',minAge:5,maxAge:15,capacity:2}))};}
const trial=(row,start=600,language='English')=>({row,student_name:'Student '+row,phone:'12345678'+row,language,start:at(start),end:at(start+30)});
function harness(t){const db=new Database(':memory:');t.after(()=>db.close());return {db,reserve:createTrialReservations(db)};}
test('unassigned Trial rows reserve suitable tutors and remove shared capacity with demo breaks',t=>{
 const {reserve}=harness(t),s=fixture();
 s.blocks.push({id:'class',tutorId:'a',kind:'batch',reason:'Batch',start:at(600),end:at(630)});
 const result=reserve(s,[trial(1)],now);assert.equal(result.holds[0].tutorId,'b');
 const available=reassess({...s,blocks:[...s.blocks,...result.holds]},{now:new Date(now).toISOString()}).slots;
 assert(!available.some(s=>s.id==='600'));assert.equal(available.find(s=>s.id==='630').remaining,1);assert.equal(available.find(s=>s.id==='660').remaining,2);
});
test('multi-language demos reserve only one tutor; constrained demos receive priority and ages are deferred',t=>{
 const {reserve}=harness(t),s=fixture();
 const r=reserve(s,[trial(1,600,'English/Hindi'),trial(2,600,'Hindi')],now);
 assert.equal(r.holds.length,2);assert.equal(r.holds.find(h=>h.row===2).tutorId,'b');assert.equal(r.holds.find(h=>h.row===1).tutorId,'a');
 assert.equal(new Set(r.holds.map(h=>h.tutorId)).size,2);
});
test('reservations persist across refresh and row moves, release on removal, and never move confirmed bookings',t=>{
 const {reserve,db}=harness(t),s=fixture(),r=trial(1);
 const first=reserve(s,[r],now).holds[0];
 const moved=reserve(s,[{...r,row:99}],now+1000).holds[0];assert.equal(moved.id,first.id);assert.equal(moved.tutorId,first.tutorId);assert.equal(moved.reservedAt,first.reservedAt);
 s.bookings.push({id:'confirmed',slotId:'600',tutorId:first.tutorId,start:at(600),end:at(630),status:'booked'});
 assert.notEqual(reserve(s,[r],now).holds[0].tutorId,first.tutorId);assert.equal(s.bookings[0].tutorId,first.tutorId);
 reserve(s,[],now);assert.equal(db.prepare('SELECT count(*) n FROM trial_reservations').get().n,0);
});
test('holds survive the demo start and expire after its break; retired tutors and individual classes are excluded',t=>{
 const {reserve}=harness(t),s=fixture(),r=trial(1);s.tutors[0].active=false;
 assert.equal(reserve(s,[r],now).holds[0].tutorId,'b');
 assert.equal(reserve(s,[r],Date.parse(at(615))).holds.length,1);
 assert.equal(reserve(s,[r],Date.parse(at(660))).holds.length,0);
 s.blocks.push({id:'individual',tutorId:'b',kind:'individual',reason:'Individual',start:at(600),end:at(645)});
 const result=reserve(s,[r],now);assert.equal(result.holds.length,0);assert.equal(result.issues[0].row,1);
});
test('sheet parser includes unassigned future demos, skips rescheduled/completed rows and replaces holds when assigned',t=>{
 const {reserve}=harness(t),s=fixture();
 const rows=[{row:1,date:'1/1/90',time:'10:00 AM',student_name:'Student',language:'English',tutor_name:''},{row:2,date:'1/1/90',time:'10:00 AM',student_name:'Cancelled',language:'English',demo_status:'New',sheet_status:'Rescheduled'},{row:3,date:'1/1/90',time:'10:00 AM',student_name:'Done',language:'English',demo_status:'Demo Done'}];
 const parsed=operationalBlocks(s.tutors,rows,new Date(now).toISOString(),now);assert.equal(parsed.unassigned.length,1);
 const first=reserve(s,parsed.unassigned,now);assert.equal(first.holds.length,1);
 rows[0].tutor_name='Tutor B';const assigned=operationalBlocks(s.tutors,rows,new Date(now).toISOString(),now);
 assert.equal(assigned.unassigned.length,0);assert.equal(assigned.blocks.length,1);assert.equal(reserve({...s,blocks:assigned.blocks},assigned.unassigned,now).holds.length,0);
});
