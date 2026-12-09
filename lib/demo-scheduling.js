'use strict';

// Pure scheduling domain. All persisted timestamps must include an explicit zone.
// UI/import adapters should convert India-local inputs to ISO +05:30 first.
function instant(value) {
  if (typeof value !== 'string' || !/(Z|[+-]\d{2}:\d{2})$/.test(value)) {
    throw new Error('Date/time must include a timezone');
  }
  const result = Date.parse(value);
  if (!Number.isFinite(result)) throw new Error('Invalid date/time');
  return result;
}

function interval(record) {
  const start = instant(record.start);
  const end = instant(record.end);
  if (end <= start) throw new Error('End must be after start');
  return { start, end };
}

function overlaps(a, b) {
  const left = interval(a);
  const right = interval(b);
  return left.start < right.end && right.start < left.end;
}

const key = value => String(value || '').trim().toLowerCase();
const active = record => !['cancelled','pending','rejected'].includes(record.status);

function validateState(state) {
  for (const collection of ['tutors', 'slots', 'availability', 'blocks', 'bookings']) {
    if (!Array.isArray(state[collection])) throw new Error(`${collection} must be an array`);
  }
  for (const collection of ['tutors', 'slots', 'blocks', 'bookings']) {
    const ids = state[collection].map(record => record.id);
    if (ids.some(id => typeof id !== 'string' || !id.trim()) || new Set(ids).size !== ids.length) {
      throw new Error(`${collection} requires unique non-empty string ids`);
    }
  }
  const tutorIds = new Set(state.tutors.map(tutor => tutor.id));
  for (const tutor of state.tutors) {
    if (!Array.isArray(tutor.languages) || !['full-time', 'demo'].includes(tutor.type)) {
      throw new Error('Tutor needs languages and full-time/demo type');
    }
  }
  for (const collection of ['slots', 'availability', 'blocks', 'bookings']) {
    for (const record of state[collection]) interval(record);
  }
  for (const slot of state.slots) {
    if (!Number.isInteger(slot.capacity) || slot.capacity < 0 || !key(slot.language) ||
        !Number.isInteger(slot.minAge) || !Number.isInteger(slot.maxAge) ||
        slot.minAge < 0 || slot.maxAge < slot.minAge) throw new Error('Invalid slot parameters');
    if (slot.parameters && (typeof slot.parameters !== 'object' || Array.isArray(slot.parameters) || Object.values(slot.parameters).some(value => typeof value !== 'string'))) throw new Error('Slot parameters must contain text values');
  }
  for (const record of [...state.availability, ...state.blocks, ...state.bookings]) {
    if (!tutorIds.has(record.tutorId)) throw new Error('Unknown tutor');
  }
  for (const block of state.blocks) {
    if (!['unavailable', 'individual', 'batch', 'other'].includes(block.kind) ||
        !String(block.reason || '').trim()) throw new Error('Block requires a kind and reason');
  }
  for (const booking of state.bookings) {
    if (!state.slots.some(slot => slot.id === booking.slotId)) throw new Error('Unknown booking slot');
  }
}

function eligible(tutor, slot) {
  return tutor.active !== false && (!slot.tutorIds || slot.tutorIds.includes(tutor.id)) && tutor.languages.some(language => key(language) === key(slot.language)) &&
    (tutor.minAge == null || tutor.minAge <= slot.minAge) &&
    (tutor.maxAge == null || tutor.maxAge >= slot.maxAge) &&
    Object.entries(slot.parameters || {}).every(([name, value]) =>
      (tutor.parameters?.[name] || []).includes(value));
}

function isAvailable(state, tutorId, time) {
  const target = interval(time);
  // Merge adjacent windows, so two consecutive availability entries cover a demo.
  const windows = state.availability.filter(row => row.tutorId === tutorId)
    .map(interval).sort((a, b) => a.start - b.start);
  let coveredUntil = target.start;
  for (const window of windows) {
    if (window.start > coveredUntil) break;
    if (window.end > coveredUntil) coveredUntil = window.end;
    if (coveredUntil >= target.end) return true;
  }
  return false;
}

// Count the candidate's connected run of demos, separated by less than a
// 30-minute break. Combining both sides prevents filling the middle of a triple.
function demoLimitClash(state, tutorId, candidate, excludeBookingId) {
  const demos = [...state.bookings.filter(b => active(b) && b.id !== excludeBookingId),
    ...state.blocks.filter(b => active(b) && b.demo === true)]
    .filter(b => b.tutorId === tutorId).map(interval);
  const target = interval(candidate);
  if (demos.some(d => d.start < target.end && target.start < d.end)) return true;
  const run = [...demos, { ...target, candidate: true }].sort((a,b) => a.start-b.start);
  let count = 0, end = -Infinity, includesCandidate = false;
  for (const demo of run) {
    if (demo.start-end >= 30*60000) {
      if (includesCandidate && count > 2) return true;
      count = 0; includesCandidate = false;
    }
    count++;
    includesCandidate ||= demo.candidate === true;
    end = Math.max(end, demo.end);
  }
  return includesCandidate && count > 2;
}
function freeTutors(state, slot) {
  return state.tutors.filter(tutor => eligible(tutor, slot) && isAvailable(state, tutor.id, slot) &&
    !state.blocks.some(block => active(block) && block.demo !== true && block.tutorId === tutor.id && overlaps(block, slot)) &&
    !demoLimitClash(state, tutor.id, slot))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function reassess(state, { now = new Date().toISOString(), language, age } = {}) {
  validateState(state);
  const current = instant(now);
  if (age != null && (!Number.isInteger(age) || age < 0)) throw new Error('Invalid student age');
  const slots = state.slots.filter(slot => slot.active !== false && instant(slot.start) > current &&
    (!language || key(language) === key(slot.language)) &&
    (age == null || (age >= slot.minAge && age <= slot.maxAge))).map(slot => {
    const tutors = freeTutors(state, slot);
    const occupied = state.bookings.filter(booking => active(booking) && booking.slotId === slot.id).length;
    return { ...slot, remaining: Math.max(0, Math.min(slot.capacity - occupied, tutors.length)),
      tutors: tutors.map(({ id, name, type }) => ({ id, name, type })) };
  });
  const conflicts = [];
  for (const booking of state.bookings.filter(active)) {
    if (instant(booking.end) <= current) continue;
    const tutor = state.tutors.find(row => row.id === booking.tutorId);
    const slot = state.slots.find(row => row.id === booking.slotId);
    const reasons = [];
    if (!eligible(tutor, slot)) reasons.push('Tutor no longer meets slot requirements');
    if (slot.active === false) reasons.push('Slot disabled');
    if (booking.start !== slot.start || booking.end !== slot.end) reasons.push('Slot timing changed');
    if (state.bookings.filter(row => active(row) && row.slotId === slot.id).length > slot.capacity) {
      reasons.push('Slot capacity reduced below existing bookings');
    }
    if (!isAvailable(state, tutor.id, booking)) reasons.push('Tutor availability no longer covers booking');
    for (const block of state.blocks.filter(block => active(block) && block.tutorId === tutor.id && overlaps(block, booking))) {
      reasons.push(`${block.kind}: ${block.reason}`);
    }
    if (demoLimitClash(state, tutor.id, booking, booking.id))
      reasons.push('Tutor demos overlap or exceed two consecutive demos without a 30-minute break');
    if (reasons.length) conflicts.push({ bookingId: booking.id, tutorId: tutor.id, reasons });
  }
  return { assessedAt: now, slots: slots.filter(slot => slot.remaining > 0), conflicts };
}

// Call inside the persistence adapter's transaction, with freshly loaded state.
// Even when an agent chooses "no preference", reserve a tutor internally so a
// second language/age pool cannot sell the same tutor's time twice.
function planBooking(state, request, options) {
  if (!request.id || !request.agentId ||
      (request.studentName != null && (typeof request.studentName !== 'string' || request.studentName.length>120)) ||
      (request.phone != null && request.phone!=='' && (typeof request.phone!=='string' || !/^[+\d ()-]{7,30}$/.test(request.phone))) ||
      (request.age != null && (!Number.isInteger(request.age)||request.age<0))) throw new Error('Invalid booking fields');
  if (state.bookings.some(row => row.id === request.id)) throw new Error('Booking id already exists');
  const slot = reassess(state, { ...options, age: request.age, language: request.language })
    .slots.find(row => row.id === request.slotId);
  if (!slot) throw new Error('Slot unavailable; refresh availability');
  const tutor = request.tutorId ? slot.tutors.find(row => row.id === request.tutorId) : slot.tutors[0];
  if (!tutor) throw new Error('Selected tutor is no longer available');
  return { id: request.id, slotId: slot.id, tutorId: tutor.id,
    tutorPreference: request.tutorId || null, agentId: request.agentId,
    studentName: request.studentName?.trim() || '', phone: request.phone?.trim() || '', age: request.age ?? null,
    language: slot.language, start: slot.start, end: slot.end, status: 'booked' };
}

function planBlock(state, request, actor) {
  validateState(state);
  if (!actor || !['admin', 'teacher'].includes(actor.role)) throw new Error('Not permitted');
  if (actor.role === 'teacher' && request.tutorId !== actor.tutorId) throw new Error('Cannot block another tutor');
  if (actor.role === 'teacher' && !['unavailable', 'individual'].includes(request.kind)) throw new Error('Not permitted');
  interval(request);
  if (!request.id || state.blocks.some(row => row.id === request.id) ||
      !state.tutors.some(row => row.id === request.tutorId)) throw new Error('Invalid block identity');
  if (!String(request.reason || '').trim() || request.reason.length > 1000) throw new Error('Reason required (maximum 1000 characters)');
  if (request.kind === 'individual' && instant(request.end) - instant(request.start) !== 45 * 60000) {
    throw new Error('Individual sessions must be 45 minutes');
  }
  const block = { id: request.id, tutorId: request.tutorId, start: request.start, end: request.end,
    kind: request.kind, reason: request.reason.trim(), createdBy: actor.id, status: actor.role==='teacher' && request.kind==='unavailable'?'pending':'active', requestedAt:new Date().toISOString() };
  validateState({ ...state, blocks: [...state.blocks, block] });
  return block;
}

// Read/recompute only: no automatic movement of confirmed demos. UI subscribers
// receive refreshed capacity; admins receive conflicts including block reasons.
function startReassessment({ loadState, publish, intervalMs = 60000, onError = () => {} }) {
  if (!Number.isInteger(intervalMs) || intervalMs < 1000) throw new Error('Invalid reassessment interval');
  let running = false;
  let stopped = false;
  async function refresh() {
    if (running || stopped) return;
    running = true;
    try {
      const result = reassess(await loadState());
      if (!stopped) await publish(result);
    } catch (error) { onError(error); }
    finally { running = false; }
  }
  const timer = setInterval(refresh, intervalMs);
  timer.unref?.();
  void refresh();
  return { refresh, stop() { stopped = true; clearInterval(timer); } };
}

module.exports = { freeTutors, instant, overlaps, validateState, reassess, planBooking, planBlock, startReassessment };
