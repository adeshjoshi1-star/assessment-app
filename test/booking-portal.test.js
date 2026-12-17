const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const bcrypt = require('bcrypt');
const ExcelJS = require('exceljs');
const { createBookingPortal } = require('../lib/booking-portal');
const { convertRows, template, readWorkbook } = require('../lib/booking-import');
const { operationalBlocks, sheetStart } = require('../lib/booking-sheet-guard');

async function harness(t) {
  const db = new Database(':memory:'), users = new Database(':memory:');
  users.exec("CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT, role TEXT); INSERT INTO users VALUES(1,'Admin','admin'),(2,'Tutor A','teacher'),(3,'Tutor B','teacher');");
  const app=express();app.use(express.json());
  // Only this disposable test harness uses a header to select a test session.
  app.use((req,res,next)=>{req.session={userId:Number(req.get('test-user'))||null, bookingAgent:req.get('test-agent'),sharedBookingId:req.get('test-shared')};next();});
  let external={blocks:[],warnings:[],ready:true};
  app.use('/api/booking',createBookingPortal({db,users,bcrypt,externalSchedule:()=>external,
    sameOrigin:(req,res,next)=>req.get('origin')==='https://evil.example'?res.status(403).end():next(),
    loginRateLimit:(req,res,next)=>next()}));
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(()=>{server.close();db.close();users.close();});
  const url=`http://127.0.0.1:${server.address().port}/api/booking`;
  async function call(path,method='GET',body,actor='1') {
    const response=await fetch(url+path,{method,headers:{'Content-Type':'application/json','test-user':actor},body:body?JSON.stringify(body):undefined});
    return {status:response.status,data:await response.json()};
  }
  return {db,users,call,url,setExternal(value){external=value;}};
}
const start='2090-01-01T10:00:00+05:30', end='2090-01-01T10:45:00+05:30';
test('bcrypt accepts existing v5 hashes after the dependency upgrade',async()=>{
  const legacy='$2b$10$oAb.2nX8yyn6VQgWvGw.oubPrjQjlJwrq/zkwZQKN6x0M10hFsBii';
  assert.equal(await bcrypt.compare('Regression password 123!',legacy),true);
  assert.equal(await bcrypt.compare('Wrong password',legacy),false);
});
test('tutors manage only their own availability and cannot expose another schedule',async t=>{
  const h=await harness(t);await setup(h);
  const added=await h.call('/availability','POST',{tutorId:'3',start,end},'2');
  assert.equal(added.status,200);
  const mine=(await h.call('/state','GET',null,'2')).data;
  assert.ok(mine.availability.every(a=>a.tutorId==='2'));
  assert.equal(mine.availability.length,2);
  assert.deepEqual((await h.call('/state','GET',null,'3')).data.availability,[]);
  const id=mine.availability[1].id;
  assert.equal((await h.call(`/availability/${id}`,'DELETE',null,'3')).status,400);
  assert.equal((await h.call(`/availability/${id}`,'DELETE',null,'2')).status,200);
});
async function setup(h, duration=45) {
  assert.equal((await h.call('/tutors','POST',{id:'2',type:'demo',languages:['Hindi'],minAge:5,maxAge:12})).status,200);
  assert.equal((await h.call('/availability','POST',{tutorId:'2',start,end})).status,200);
  assert.equal((await h.call('/slots','POST',{day:'2090-01-01',startTime:'10:00',duration,capacity:2,language:'Hindi',minAge:5,maxAge:12})).status,200);
  return (await h.call('/state')).data.slots[0].id;
}
test('routes deny unauthenticated, tutor-admin escalation and other tutor data',async t=>{
  const h=await harness(t);await setup(h);
  assert.equal((await h.call('/state','GET',null,'')).status,401);
  assert.equal((await h.call('/agents','POST',{name:'Oops'},'2')).status,403);
  assert.equal((await h.call('/bookings','POST',{},'2')).status,403);
  assert.equal((await h.call('/blocks','POST',{tutorId:'3',start,end,kind:'unavailable',reason:'Private appointment'},'2')).status,200);
  const other=(await h.call('/state','GET',null,'3')).data;
  assert.deepEqual(other.blocks,[]);
  assert.equal((await h.call('/state')).data.blocks[0].tutorId,'2');
  assert.equal((await h.call('/state')).data.blocks[0].reason,'Private appointment');
});
test('simultaneous requests cannot overbook and retries are idempotent',async t=>{
  const h=await harness(t),slotId=await setup(h);
  const booking={id:'request-one-123456',slotId,age:8,studentName:'Test student',phone:'+919111111111'};
  const results=await Promise.all([h.call('/bookings','POST',booking),h.call('/bookings','POST',{...booking,id:'request-two-123456',phone:'+919222222222'})]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,400]);
  const saved=(await h.call('/state')).data.bookings[0];
  assert.equal((await h.call('/bookings','POST',{...booking,id:saved.id})).status,200);
  assert.equal((await h.call('/state')).data.bookings.length,1);
  assert.equal((await h.call('/state')).data.slots.length,0);
  assert.equal((await h.call(`/bookings/${saved.id}/cancel`,'POST',{reason:'Test cancellation'})).status,200);
  assert.equal((await h.call('/state')).data.slots.length,1);
});

test('concurrent adjacent demos allow two but reject a third, and cancellation restores capacity',async t=>{
  const h=await harness(t);await setup(h,30);
  await h.call('/availability','POST',{tutorId:'2',start,end:'2090-01-01T12:00:00+05:30'});
  await h.call('/slots','POST',{day:'2090-01-01',startTime:'10:30',duration:30,capacity:1,language:'Hindi',minAge:5,maxAge:12});
  await h.call('/slots','POST',{day:'2090-01-01',startTime:'11:00',duration:30,capacity:1,language:'Hindi',minAge:5,maxAge:12});
  const slots=(await h.call('/state')).data.slots;
  const results=await Promise.all(slots.map((slot,i)=>h.call('/bookings','POST',{id:'adjacent-request-'+i,slotId:slot.id,age:8,studentName:'Test',phone:'+91912345678'+i})));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,200,400]);
  const saved=(await h.call('/state')).data.bookings[0];
  assert.equal((await h.call('/state')).data.slots.length,0);
  await h.call(`/bookings/${saved.id}/cancel`,'POST',{reason:'Test cancellation'});
  assert.equal((await h.call('/state')).data.slots.length,2);
});

test('shared callers book atomically without authentication and cannot access private records',async t=>{
  const h=await harness(t),slotId=await setup(h);
  const publicCall=async(path,body,session='anonymous-a',origin)=>{
    const r=await fetch(h.url+'/public/'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(session?{'test-shared':session}:{}),...(origin?{origin}:{})},body:body?JSON.stringify(body):undefined});
    return {status:r.status,data:await r.json(),cache:r.headers.get('cache-control')};
  };
  const listing=await publicCall('slots');
  assert.equal(listing.status,200);assert.equal(listing.cache,'no-store');assert.equal(listing.data.slots.length,1);
  for(const privateKey of ['bookings','agents','accounts','audit','blocks','availability'])assert.equal(listing.data[privateKey],undefined);
  const body={id:'shared-request-one-123',slotId,age:8,studentName:'Private student',phone:'+919111111111',callerName:'Caller A',agentId:'forged-admin'};
  assert.equal((await publicCall('bookings',body,'')).status,400);
  const results=await Promise.all([publicCall('bookings',body),publicCall('bookings',{...body,id:'shared-request-two-123',phone:'+919222222222',callerName:'Caller B'},'anonymous-b')]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,400]);
  const saved=(await h.call('/state')).data.bookings[0];
  assert(saved.agentId.startsWith('shared:anonymous-'));assert.notEqual(saved.agentId,'forged-admin');assert.equal(saved.source,'shared-link');assert(saved.callerName);
  const owner=saved.agentId.slice(7),retry={...body,id:saved.id};
  const repeated=await publicCall('bookings',retry,owner);assert.equal(repeated.status,200);
  assert.equal(repeated.data.booking.phone,undefined);assert.equal(repeated.data.booking.studentName,undefined);
  assert.equal((await publicCall('bookings',retry,'different-session')).status,400);
  assert.equal((await publicCall('slots')).data.slots.length,0);
  assert.equal((await h.call('/state','GET',null,'')).status,401);
  await h.call(`/bookings/${saved.id}/cancel`,'POST',{reason:'Test cancellation'});
  assert.equal((await publicCall('slots')).data.slots.length,1);
  h.setExternal({blocks:[],warnings:['Private source issue'],ready:false});
  const stale=await publicCall('slots');assert.equal(stale.data.slots.length,0);assert(!JSON.stringify(stale.data).includes('Private source issue'));
});
test('stale operational schedule pauses bookings and blocks are enforced',async t=>{
  const h=await harness(t),slotId=await setup(h);
  h.setExternal({blocks:[],warnings:['Stale'],ready:false});
  assert.equal((await h.call('/state')).data.slots.length,0);
  assert.equal((await h.call('/bookings','POST',{id:'request-fresh-12345',slotId,age:8,studentName:'Test',phone:'+919333333333'})).status,400);
});
test('Excel preview never writes, detects updates, rejects stale apply',async t=>{
  const h=await harness(t);await setup(h);
  const workbook=new ExcelJS.Workbook(),sheet=workbook.addWorksheet('availability');
  sheet.addRow(['ID','Tutor ID','Date From','Date To','Weekdays','Start IST','End IST']);
  sheet.addRow(['weekly-a','2','2090-01-02','2090-01-03','','10:00','11:00']);
  const bytes=await workbook.xlsx.writeBuffer();
  const result=await fetch(h.url+'/import/availability/preview',{method:'POST',headers:{'Content-Type':'application/octet-stream','test-user':'1'},body:bytes});
  assert.equal(result.status,200);const preview=await result.json();assert.equal(preview.changes.length,2);
  assert.equal((await h.call('/state')).data.availability.length,1);
  assert.deepEqual((await h.call('/import-history')).data.imports,[]);
  assert.equal((await h.call('/import/apply','POST',{token:preview.token})).status,200);
  assert.equal((await h.call('/state')).data.availability.length,3);
  const history=(await h.call('/import-history')).data.imports;
  assert.equal(history.length,1);
  assert.equal(history[0].kind,'availability');
  assert.equal(history[0].record_count,2);
  assert.equal(history[0].changes.add,2);
  assert.ok(Number.isFinite(Date.parse(history[0].applied_at)));
  assert.equal((await h.call('/import-history','GET',null,'2')).status,403);
  assert.equal((await h.call('/import-history','GET',null,'')).status,401);
  const result2=await fetch(h.url+'/import/availability/preview',{method:'POST',headers:{'Content-Type':'application/octet-stream','test-user':'1'},body:bytes});
  const preview2=await result2.json();assert.ok(preview2.changes.every(c=>c.action==='unchanged'));
  await h.call('/availability','POST',{tutorId:'2',start:'2090-02-02T10:00:00+05:30',end:'2090-02-02T11:00:00+05:30'});
  assert.equal((await h.call('/import/apply','POST',{token:preview2.token})).status,400);
  assert.equal((await h.call('/import-history')).data.imports.length,1);
});

test('batch CRM imports block tutors, preserve bookings and reupload without duplicate blocks',async t=>{
  const h=await harness(t),slotId=await setup(h);
  const booking={id:'existing-booking-12345',slotId,age:8,studentName:'Test',phone:'+919333333333'};
  assert.equal((await h.call('/bookings','POST',booking)).status,200);
  const workbook=new ExcelJS.Workbook(),sheet=workbook.addWorksheet('batches');
  sheet.addRow(['ID','Tutor ID','Date From','Date To','Weekdays','Start IST','End IST','Reason']);
  sheet.addRow(['batch-A','2','2090-01-01','2090-01-01','','10:30','11:00','Batch A']);
  const bytes=await workbook.xlsx.writeBuffer();
  const preview=async()=>{
    const r=await fetch(h.url+'/import/batches/preview?filename=folder%2Fbatch-crm.xlsx',{method:'POST',headers:{'Content-Type':'application/octet-stream','test-user':'1'},body:bytes});
    assert.equal(r.status,200);return r.json();
  };
  let result=await preview();
  assert.equal(result.conflicts.length,1);
  assert.equal((await h.call('/import/apply','POST',{token:result.token})).status,200);
  let state=(await h.call('/state')).data;
  assert.equal(state.blocks.length,1);
  assert.equal(state.bookings[0].status,'booked');
  assert.equal(state.conflicts.length,1);
  result=await preview();
  assert.equal(result.changes[0].action,'unchanged');
  assert.equal((await h.call('/import/apply','POST',{token:result.token})).status,200);
  state=(await h.call('/state')).data;
  assert.equal(state.blocks.length,1);
  const imports=(await h.call('/import-history')).data.imports;
  assert.equal(imports.length,2);
  assert.equal(imports[0].filename,'batch-crm.xlsx');
  assert.equal(imports[0].changes.unchanged,1);
  await h.call(`/bookings/${booking.id}/cancel`,'POST',{reason:'Test'});
  assert.equal((await h.call('/state')).data.slots.length,0);
  assert.equal((await h.call('/bookings','POST',{...booking,id:'blocked-booking-12345'})).status,400);
});
test('recurring imports validate identities, weekday and overnight times',async()=>{
  const result=convertRows([{'ID':'batch','Tutor ID':'2','Date From':'2090-01-01','Date To':'2090-01-01',Weekdays:'','Start IST':'23:30','End IST':'00:15',Reason:'Batch'}],'batches');
  assert.equal(result.errors.length,0);assert.equal(result.records[0].end,'2090-01-02T00:15:00+05:30');
  assert.equal(convertRows([{'ID':'x','Tutor ID':'2','Date From':'2090-02-31','Start IST':'10:00','End IST':'11:00'}],'availability').errors.length,1);
  for(const kind of ['tutors','availability','batches'])assert.deepEqual((await readWorkbook(await template(kind),kind)).records,[]);
});
test('operational sheet guard handles IST, future demos, old rows and stale sync',()=>{
  const now=Date.parse('2026-11-28T08:00:00+05:30');
  assert.equal(sheetStart({date:'11/29/2026',time:'10:00 AM'}),'2026-11-29T10:00:00+05:30');
  const result=operationalBlocks([{id:'2',name:'Tutor A'}],[{row:1,tutor_name:'Tutor A',date:'11/29/2026',time:'10:00 AM'},{row:2,tutor_name:'Tutor A',date:'01/01/2020',time:'bad'}],new Date(now).toISOString(),now);
  assert.equal(result.blocks.length,1);assert.equal(result.ready,true);
  assert.equal(Date.parse(result.blocks[0].end)-Date.parse(result.blocks[0].start),30*60000);
  assert.equal(operationalBlocks([],[],null,now).ready,false);
});

test('unassigned Trial holds protect public booking and keep student details private',async t=>{
 const h=await harness(t),slotId=await setup(h);
 h.setExternal({ready:true,warnings:[],blocks:[],unassigned:[{row:100,start,end:'2090-01-01T10:30:00+05:30',language:'Hindi',student_name:'Private Trial Student',phone:'123456789'}]});
 const publicState=await fetch(h.url+'/public/slots').then(r=>r.json());assert.equal(publicState.slots.length,0);assert(!JSON.stringify(publicState).includes('Private Trial Student'));
 const admin=(await h.call('/state')).data;assert.equal(admin.trialReservations.length,1);assert.equal(admin.trialReservations[0].studentName,'Private Trial Student');
 const request={id:'trial-race-123456789',callerName:'Sneha',studentName:'New Student',phone:'987654321',age:8,language:'Hindi',slotId};
 const response=await fetch(h.url+'/public/bookings',{method:'POST',headers:{'Content-Type':'application/json','test-shared':'session-123456789'},body:JSON.stringify(request)});assert.equal(response.status,400);
 h.setExternal({ready:true,warnings:[],blocks:[],unassigned:[]});assert.equal((await h.call('/state')).data.trialReservations.length,0);
 assert.equal((await fetch(h.url+'/public/slots').then(r=>r.json())).slots.length,1);
});

test('time off stays pending until admin approval; rejection leaves slots open',async t=>{
 const h=await harness(t),slotId=await setup(h);
 const off=await h.call('/blocks','POST',{start,end,kind:'unavailable',reason:'Away'},'2');
 assert.equal((await h.call('/state')).data.blocks[0].status,'pending');
 assert.equal((await h.call('/state')).data.slots.length,1);
 assert.equal((await h.call(`/blocks/${off.data.id}/review`,'POST',{decision:'approve'},'2')).status,403);
 assert.equal((await h.call(`/blocks/${off.data.id}/review`,'POST',{decision:'approve'})).status,200);
 assert.equal((await h.call('/state')).data.slots.length,0);
 await h.call(`/blocks/${off.data.id}`,'DELETE');
 const rejected=await h.call('/blocks','POST',{start,end,kind:'unavailable',reason:'Away'},'2');
 await h.call(`/blocks/${rejected.data.id}/review`,'POST',{decision:'reject'});
 assert.equal((await h.call('/state')).data.slots.length,1);
 assert.equal((await h.call(`/blocks/${rejected.data.id}/review`,'POST',{decision:'approve'})).status,400);
});
test('agent reservations need no student details and empty phones do not collide',async t=>{
 const h=await harness(t),slotId=await setup(h);
 await h.call('/tutors','POST',{id:'3',type:'demo',languages:['Hindi'],minAge:5,maxAge:12});
 await h.call('/availability','POST',{tutorId:'3',start,end});
 for(const id of ['no-student-one-1234','no-student-two-1234'])assert.equal((await h.call('/bookings','POST',{id,slotId})).status,200);
 assert.equal((await h.call('/state')).data.bookings.length,2);
 assert.equal((await h.call('/bookings','POST',{id:'no-student-three-1234',slotId})).status,400);
});

test('tutors see only their eligible slots; slot time off remains bookable pending approval',async t=>{
 const h=await harness(t),slotId=await setup(h,30);
 await h.call('/tutors','POST',{id:'3',type:'demo',languages:['Hindi'],minAge:5,maxAge:12});
 await h.call('/availability','POST',{tutorId:'3',start,end});
 const mine=(await h.call('/state','GET',null,'2')).data;
 assert.equal(mine.slots.length,1);assert.deepEqual(mine.slots[0].tutorIds,['2']);
 assert.deepEqual(mine.slots[0].tutors.map(t=>t.id),['2']);assert.equal(mine.slots[0].remaining,1);
 const request={kind:'unavailable',start:mine.slots[0].start,end:mine.slots[0].end,reason:'Appointment',tutorId:'3'};
 assert.equal((await h.call('/blocks','POST',{...request,reason:'   '},'2')).status,400);
 assert.equal((await h.call('/blocks','POST',request,'2')).status,200);
 const pending=(await h.call('/state','GET',null,'2')).data;
 const block=pending.blocks.find(b=>b.reason==='Appointment');assert.equal(block.status,'pending');assert.equal(block.tutorId,'2');
 assert.equal(pending.slots.length,1);
 assert.equal((await h.call('/blocks/'+block.id+'/review','POST',{decision:'approve'},'2')).status,403);
 assert.equal((await h.call('/blocks/'+block.id+'/review','POST',{decision:'approve'})).status,200);
 const approved=(await h.call('/state','GET',null,'2')).data;
 assert.equal(approved.slots.length,0);assert.equal(approved.blocks.find(b=>b.id===block.id).status,'active');
 const other=(await h.call('/state','GET',null,'3')).data;
 assert.equal(other.slots.length,1);assert.equal(other.blocks.length,0);assert.deepEqual(other.slots[0].tutors.map(t=>t.id),['3']);
});

test('new bookings require 45 minutes notice including stale shared and signed-in requests', async t => {
  const h = await harness(t);
  const slotId = await setup(h, 30);
  let now = Date.parse(start) - 45 * 60000;
  t.mock.method(Date, 'now', () => now);
  const shared = async () => (await (await fetch(h.url+'/public/slots')).json()).slots;
  assert.ok((await shared()).some(s => s.id === slotId));
  assert.ok((await h.call('/state')).data.slots.some(s => s.id === slotId));
  now++;
  assert.ok(!(await shared()).some(s => s.id === slotId));
  assert.ok(!(await h.call('/state')).data.slots.some(s => s.id === slotId));
  assert.ok((await h.call('/state','GET',null,'2')).data.slots.some(s => s.id === slotId));
  const body = {id:'lead-time-request-123',slotId,callerName:'Surya',age:8};
  const response = await fetch(h.url+'/public/bookings',{method:'POST',headers:{'Content-Type':'application/json','test-shared':'session-123456789'},body:JSON.stringify(body)});
  assert.match((await response.json()).error,/45 minutes/);
  assert.match((await h.call('/bookings','POST',body)).data.error,/45 minutes/);
  now--;
  assert.equal((await h.call('/bookings','POST',body)).status,200);
  now++;
  assert.equal((await h.call('/bookings','POST',body)).status,200);
});
