const { test } = require('node:test');
const assert = require('node:assert/strict');
const { reassess, planBooking, planBlock, overlaps, startReassessment } = require('../lib/demo-scheduling');

const now = '2026-11-28T08:00:00+05:30';
const start = '2026-11-29T10:00:00+05:30';
const end = '2026-11-29T10:45:00+05:30';
function fixture() {
  return {
    tutors: ['a', 'b'].map(id => ({ id, name: id, type: 'full-time', languages: ['Hindi', 'Malayalam'] })),
    slots: [{ id: 'hindi', start, end, capacity: 2, language: 'Hindi', minAge: 5, maxAge: 12 },
      { id: 'malayalam', start, end, capacity: 1, language: 'Malayalam', minAge: 5, maxAge: 12 }],
    availability: ['a', 'b'].map(tutorId => ({ tutorId, start, end })), blocks: [], bookings: [],
  };
}
function request(overrides = {}) {
  return { id: 'demo1', slotId: 'hindi', agentId: 'caller1', studentName: 'Student',
    phone: '+919999999999', age: 8, language: 'Hindi', ...overrides };
}
test('capacity respects tutor supply, language, age and parameter eligibility', () => {
  const state = fixture();
  assert.equal(reassess(state, { now, language: 'hindi', age: 8 }).slots[0].remaining, 2);
  assert.equal(reassess(state, { now, age: 15 }).slots.length, 0);
  state.slots[0].parameters = { level: 'advanced' };
  state.tutors[0].parameters = { level: ['advanced'] };
  assert.equal(reassess(state, { now }).slots[0].remaining, 1);
});
test('no-preference booking reserves tutor across language pools', () => {
  const state = fixture();
  state.bookings.push(planBooking(state, request(), { now }));
  assert.equal(state.bookings[0].tutorPreference, null);
  assert.equal(reassess(state, { now }).slots[0].remaining, 1);
  assert.throws(() => planBooking(state, request({ id: 'demo2', tutorId: 'a' }), { now }), /no longer available/);
  state.bookings.push(planBooking(state, request({ id: 'demo2', slotId: 'malayalam', language: 'Malayalam' }), { now }));
  assert.equal(reassess(state, { now }).slots.length, 0);
  assert.throws(() => planBooking(state, request({ id: 'demo3' }), { now }), /unavailable/);
});
test('unavailability reasons produce conflicts without moving existing bookings', () => {
  const state = fixture();
  state.bookings.push(planBooking(state, request({ tutorId: 'a' }), { now }));
  const before = JSON.stringify(state.bookings);
  state.blocks.push(planBlock(state, { id: 'block1', tutorId: 'a', start, end,
    kind: 'unavailable', reason: 'Medical appointment' }, { id: 'a', tutorId: 'a', role: 'teacher' }));
  assert.equal(state.blocks[0].status,'pending');
  assert.equal(reassess(state,{now}).conflicts.length,0);
  state.blocks[0].status='active';
  const result = reassess(state, { now });
  assert.deepEqual(result.conflicts[0].reasons, ['unavailable: Medical appointment']);
  assert.equal(JSON.stringify(state.bookings), before);
  assert.equal(result.slots[0].remaining, 1);
});
test('tutor cannot block other tutors and must supply a reason', () => {
  const state = fixture();
  const actor = { id: 'a', tutorId: 'a', role: 'teacher' };
  const block = { id: 'b1', tutorId: 'a', start, end, kind: 'unavailable', reason: 'Away' };
  assert.throws(() => planBlock(state, { ...block, tutorId: 'b' }, actor), /another tutor/);
  assert.throws(() => planBlock(state, { ...block, reason: ' ' }, actor), /Reason required/);
  assert.throws(() => planBlock(state, { ...block, kind: 'batch' }, actor), /Not permitted/);
  assert.throws(() => planBlock(state, block, { role: 'telecaller' }), /Not permitted/);
});
test('45-minute individual session and batch blocks remove available tutors', () => {
  const state = fixture();
  const block = { id: 'individual1', tutorId: 'a', start, end, kind: 'individual', reason: 'Individual lesson' };
  state.blocks.push(planBlock(state, block, { role: 'teacher', tutorId: 'a', id: 'a' }));
  assert.equal(reassess(state, { now }).slots[0].remaining, 1);
  assert.throws(() => planBlock(state, { ...block, id: 'x', end: '2026-11-29T11:00:00+05:30' },
    { role: 'admin', id: 'admin' }), /45 minutes/);
  state.blocks.push(planBlock(state, { ...block, id: 'batch1', tutorId: 'b', kind: 'batch' }, { role: 'admin', id: 'admin' }));
  assert.equal(reassess(state, { now }).slots.length, 0);
});
test('adjacent windows allowed, timezone required, cancelled bookings free capacity', () => {
  assert.equal(overlaps({ start, end }, { start: end, end: '2026-11-29T11:30:00+05:30' }), false);
  const state = fixture();
  state.bookings.push({ ...planBooking(state, request(), { now }), status: 'cancelled' });
  assert.equal(reassess(state, { now }).slots[0].remaining, 2);
  state.slots[0].start = '2026-11-29T10:00:00';
  assert.throws(() => reassess(state, { now }), /timezone/);
});
test('past slots hidden and modified capacity flags existing bookings', () => {
  const state = fixture();
  state.bookings.push(planBooking(state, request(), { now }));
  state.slots[0].capacity = 0;
  assert.match(reassess(state, { now }).conflicts[0].reasons.join(' '), /capacity reduced/);
  assert.equal(reassess(state, { now: '2026-11-30T08:00:00+05:30' }).slots.length, 0);
});
test('scheduler refreshes immediately, skips overlapping runs and stops cleanly', async () => {
  let resolveLoad;
  let reads = 0;
  let publications = 0;
  const worker = startReassessment({ loadState() { reads++; return new Promise(resolve => { resolveLoad = resolve; }); },
    publish() { publications++; } });
  await worker.refresh();
  assert.equal(reads, 1);
  worker.stop();
  resolveLoad(fixture());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(publications, 0);
});
