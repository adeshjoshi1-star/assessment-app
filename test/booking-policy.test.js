const {test}=require('node:test');
const assert=require('node:assert/strict');
const {applyBookingPolicy}=require('../lib/booking-policy');
const {extendPublishedSlots}=require('../lib/weekly-demo-slots');
const {reassess,planBooking}=require('../lib/demo-scheduling');
const now=Date.parse('2026-12-10T00:00:00+05:30');
function fixture(){return {tutors:[{id:'14',name:'lakshya',type:'demo',languages:['English'],active:true}],availability:[{id:'hours',tutorId:'14',start:'2026-12-10T10:00:00+05:30',end:'2026-12-10T12:00:00+05:30'}],slots:[],bookings:[],blocks:[]};}
test('all half-hour choices appear before booking, then a pair blocks the third demo',()=>{
 const s=fixture();extendPublishedSlots(s,now,s.availability);
 assert.equal(s.slots.length,4);
 s.bookings.push(planBooking(s,{id:'one',agentId:'agent',slotId:s.slots[0].id},{now:new Date(now).toISOString()}));
 assert.deepEqual(reassess(s,{now:new Date(now).toISOString()}).slots.map(s=>s.start.slice(11,16)),['10:30','11:00','11:30']);
 s.bookings.push(planBooking(s,{id:'two',agentId:'agent',slotId:s.slots[1].id},{now:new Date(now).toISOString()}));
 assert.deepEqual(reassess(s,{now:new Date(now).toISOString()}).slots.map(s=>s.start.slice(11,16)),['11:30']);
 s.bookings[1].status='cancelled';
 s.bookings[0].status='cancelled';assert.equal(reassess(s,{now:new Date(now).toISOString()}).slots.length,4);
});
test('freelancer capacity is one per time, recurring weekdays/weekends; only specified tutors deactivate',()=>{
 const s=fixture();s.tutors.push(...['4','815','820'].map(id=>({id,name:id,active:true,type:'demo',languages:['English']})));
 applyBookingPolicy(s,now);
 assert.equal(s.tutors.find(t=>t.id==='4').active,false);assert.equal(s.tutors.find(t=>t.id==='815').active,false);assert.equal(s.tutors.find(t=>t.id==='820').active,true);
 assert.deepEqual(s.slots.filter(s=>s.start.startsWith('2026-12-10')).map(s=>s.start.slice(11,16)),['16:30','17:30','18:30','19:30','20:30','21:30']);
 assert.deepEqual(s.slots.filter(s=>s.start.startsWith('2026-12-12')).map(s=>s.start.slice(11,16)),['10:00','11:00']);
 assert.equal(applyBookingPolicy(s,now),0);
 const slot=s.slots[0], request={id:'one',agentId:'agent',slotId:slot.id};s.bookings.push(planBooking(s,request,{now:new Date(now).toISOString()}));
 assert(!reassess(s,{now:new Date(now).toISOString()}).slots.some(s=>s.id===slot.id));
 assert.throws(()=>planBooking(s,{...request,id:'two'},{now:new Date(now).toISOString()}),/unavailable/);
});
