const {test}=require('node:test');
const assert=require('node:assert/strict');
const {reassess,planBooking}=require('../lib/demo-scheduling');
const {extendPublishedSlots}=require('../lib/weekly-demo-slots');
const approved=require('../lib/approved-demo-week.json');
const {sheetStart,operationalBlocks}=require('../lib/booking-sheet-guard');
const at=m=>`2090-01-01T${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}:00+05:30`;
function fixture(){return {tutors:[{id:'a',name:'Tutor',type:'demo',languages:['English'],active:true}],availability:[{tutorId:'a',start:at(540),end:at(900)}],blocks:[],bookings:[],slots:[600,630,659,660,570].map(m=>({id:String(m),start:at(m),end:at(m+30),capacity:1,language:'English',minAge:0,maxAge:100}))};}
test('demo break applies in both directions, releases after cancellation and permits exact boundary',()=>{
 const s=fixture(),now='2089-12-31T00:00:00Z';
 s.bookings.push(planBooking(s,{id:'one',agentId:'caller',slotId:'600',studentName:'Test',phone:'123456789',age:10},{now}));
 assert.deepEqual(reassess(s,{now}).slots.map(s=>s.id),['630','659','660','570']);
 s.bookings.push(planBooking(s,{id:'two',agentId:'caller',slotId:'630'},{now}));
 assert.equal(reassess(s,{now}).slots.length,0);
 s.bookings[1].status='cancelled';
 s.bookings[0].status='cancelled';assert.equal(reassess(s,{now}).slots.length,5);
});
test('batch lessons do not count toward the consecutive demo limit',()=>{
 const s=fixture(),now='2089-12-31T00:00:00Z';
 s.blocks=[{id:'class',tutorId:'a',kind:'batch',reason:'Class',start:at(570),end:at(600)}];
 assert(reassess(s,{now}).slots.some(s=>s.id==='600'));
 s.blocks[0].demo=true;assert(reassess(s,{now}).slots.some(s=>s.id==='600'));
 s.slots.find(s=>s.id==='660').tutorIds=['other'];assert(!reassess(s,{now}).slots.some(s=>s.id==='660'));
});
test('approved weekly allocation has 321 places, correct IST weekdays, no adjacent demos and idempotent publication',()=>{
 assert.equal(approved.slots.reduce((n,s)=>n+s.tutors.length,0),321);
 for(const t of approved.roster)for(let day=0;day<7;day++){
  const starts=approved.slots.filter(s=>s.day===day&&s.tutors.includes(t.id)).map(s=>s.start).sort((a,b)=>a-b);
  assert(starts.every((s,i)=>!i||s-starts[i-1]>=60));
 }
 const s={tutors:approved.roster.map(t=>({...t,languages:['English'],type:'demo'})),slots:[]};
 const now=Date.parse('2026-12-07T00:00:00+05:30');
 assert(extendPublishedSlots(s,now)>0);
 assert.equal(s.slots.reduce((n,s)=>n+s.tutorIds.length,0),321*4);
 assert.equal(extendPublishedSlots(s,now),0);
 s.slots[0].active=false;extendPublishedSlots(s,now);assert.equal(s.slots[0].active,false);
 assert(s.slots.every(s=>Date.parse(s.end)-Date.parse(s.start)===1800000));
});
test('short Trial dates and IST times parse; rescheduled records do not reserve tutor time',()=>{
 assert.equal(sheetStart({date:'08/12/26',time:'7PM IST'}),'2026-12-08T19:00:00+05:30');
 assert.equal(sheetStart({date:'8/12/26',time:'3.00 PM IST'}),'2026-12-08T15:00:00+05:30');
 assert.equal(sheetStart({date:'2026-12-08 10:30:00',time:'4:00 PM IST'}),'2026-12-08T16:00:00+05:30');
 assert.equal(sheetStart({date:'2026-12-08 16:00:00',time:'9:30 PM IST'}),'2026-12-08T21:30:00+05:30');
 assert.equal(sheetStart({date:'08/12/2026',time:'7:30 PM IST'}),'2026-12-08T19:30:00+05:30');
 assert.equal(sheetStart({date:'12/08/2026',time:'7:30 PM IST'}),'2026-08-12T19:30:00+05:30');
});
test('Trial dates with either year length block only the scheduled demo and preserve pending rows',()=>{
 const now=Date.parse('2026-12-22T10:00:00Z');
 for (const year of ['26','2026']) {
   const rows=[
     {row:1,date:'22/12/'+year,time:'6:30 PM IST',tutor_name:'Tutor'},
     {row:2,date:'29/12/'+year,time:'2:00 PM IST',student_name:'Student',tutor_name:''}
   ];
   const result=operationalBlocks([{id:'a',name:'Tutor'}],rows,new Date(now).toISOString(),now);
   assert.deepEqual(result.warnings,[]);
   assert.deepEqual(result.blocks.map(b=>[b.start,b.end]),[['2026-12-22T18:30:00+05:30','2026-12-22T13:30:00.000Z']]);
   assert.deepEqual(result.unassigned.map(b=>b.start),['2026-12-29T14:00:00+05:30']);
 }
});
test('rescheduled Trial dates do not block tutors',()=>{
 const now=Date.parse('2026-12-08T10:00:00Z');
 const r=operationalBlocks([{id:'a',name:'Tutor'}],[{row:1,tutor_name:'Tutor',date:'08/12/26',time:'7PM IST',demo_status:'Reschedule'}],new Date(now).toISOString(),now);
 assert.equal(r.blocks.length,0);
});

test('approved tutors use stable account IDs after display-name changes and repair published membership',()=>{
 const now=Date.parse('2026-12-10T00:00:00+05:30');
 const state={tutors:approved.roster.map(t=>({...t,name:'Short '+t.id,languages:['English'],type:'demo'})),slots:[]};
 extendPublishedSlots(state,now);
 const thursday=state.slots.filter(s=>s.start.startsWith('2026-12-10'));
 assert.equal(thursday.length,17);
 assert.equal(thursday.reduce((n,s)=>n+s.tutorIds.length,0),40);
 const shared=thursday.find(s=>s.tutorIds.length>2);
 shared.tutorIds=shared.tutorIds.slice(0,1);shared.capacity=1;shared.active=false;
 const limited=thursday.find(s=>s!==shared && s.tutorIds.length>2);
 limited.tutorIds=limited.tutorIds.slice(0,2);limited.capacity=1;
 assert(extendPublishedSlots(state,now)>0);
 assert(shared.tutorIds.length>2);assert.equal(shared.capacity,shared.tutorIds.length);assert.equal(shared.active,false);
 assert(limited.tutorIds.length>2);assert.equal(limited.capacity,1);
 assert.equal(extendPublishedSlots(state,now),0);
});


for (const type of ['demo','full-time']) for (const order of [[600,630,660],[660,630,600],[600,660,630]]) {
 test(`${type}: third consecutive demo rejected in order ${order}`,()=>{
  const s=fixture(), now='2089-12-31T00:00:00Z';s.tutors[0].type=type;
  for(const minute of order.slice(0,2))s.bookings.push(planBooking(s,{id:String(minute),agentId:'caller',slotId:String(minute)},{now}));
  assert.throws(()=>planBooking(s,{id:'third',agentId:'caller',slotId:String(order[2])},{now}),/unavailable/);
  assert.equal(reassess(s,{now}).conflicts.length,0);
  s.bookings[0].status='cancelled';
  assert(reassess(s,{now}).slots.some(s=>s.id===String(order[2])));
 });
}
test('sheet holds and portal bookings share the two-demo limit with an exact 30-minute reset',()=>{
 const s=fixture(),now='2089-12-31T00:00:00Z';
 s.blocks.push({id:'sheet',tutorId:'a',kind:'other',reason:'Trial',demo:true,start:at(570),end:at(600)});
 s.bookings.push(planBooking(s,{id:'portal',agentId:'caller',slotId:'600'},{now}));
 assert(!reassess(s,{now}).slots.some(s=>s.id==='630'));
 assert(!reassess(s,{now}).slots.some(s=>s.id==='659'));
 assert(reassess(s,{now}).slots.some(s=>s.id==='660'));
 s.bookings.push({id:'invalid-third',slotId:'630',tutorId:'a',start:at(630),end:at(660),status:'booked'});
 assert.equal(reassess(s,{now}).conflicts.length,2);
});
