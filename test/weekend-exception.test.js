'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {weekendException}=require('../lib/ete-schedule');
const {extendPublishedSlots}=require('../lib/weekly-demo-slots');
const {freeTutors}=require('../lib/demo-scheduling');

test('26-27 December swap only changes the selected tutor and preserves class conflicts',()=>{
  const window=(date,hour,tutorId='829')=>({id:tutorId+date,tutorId,start:date+'T'+hour+':00:00+05:30',end:date+'T22:00:00+05:30'});
  const rows=[window('2026-12-26',20),window('2026-12-27',10),window('2027-01-02',20),window('2027-01-03',10),window('2026-12-27',10,'other')];
  const tutors=[{id:'829',enabled:true,mapped:true,type:'demo',active:true,languages:['English']}];
  const apply=r=>weekendException(r,tutors,'2026-12-24','2027-03-01');
  const availability=apply(rows);
  assert.deepEqual(apply(availability),availability);
  assert.deepEqual(availability.slice(0,3),rows.slice(2));
  assert.deepEqual(weekendException(rows,tutors,'2026-12-28','2027-03-01'),rows);
  const state={tutors,availability,slots:[],blocks:[],bookings:[]};
  extendPublishedSlots(state,Date.parse('2026-12-24T00:00:00Z'),availability);
  const times=date=>state.slots.filter(s=>s.start.startsWith(date)&&freeTutors(state,s).length);
  const saturday=times('2026-12-26');
  assert.equal(saturday.length,24);
  assert.equal(saturday[0].start,'2026-12-26T10:00:00+05:30');
  assert.equal(saturday.at(-1).start,'2026-12-26T21:30:00+05:30');
  assert.equal(times('2026-12-27').length,0);
  assert.equal(times('2027-01-02').length,4);
  assert.equal(times('2027-01-03').length,24);
  state.blocks.push({...saturday[0],tutorId:'829',kind:'batch',status:'active'});
  assert.equal(times('2026-12-26').length,23);
});
