'use strict';
const $ = id => document.getElementById(id);
let slotOffSelection, state, selectedSlot, requestId, previewToken, reassignId, reassignOptions=[], refreshing = false;
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const dateFormatter = new Intl.DateTimeFormat('en-IN', { timeZone:'Asia/Kolkata', day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit' });
const format = value => dateFormatter.format(new Date(value));
const dayOf = value => new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Kolkata', year:'numeric',month:'2-digit',day:'2-digit' }).format(new Date(value));
const filterISO=value=>/^\d{2}\/\d{2}\/\d{4}$/.test(value)?value.split('/').reverse().join('-'):value;
const filterDisplay=value=>value.split('-').reverse().join('/');
const localISO = value => `${value}:00+05:30`;
function notify(message, error=false) { $('notice').className = error ? 'error' : 'success'; $('notice').textContent = message; }
async function api(path, method='GET', body) {
  const response = await fetch(`/api/booking${path}`, { method, headers: body ? { 'Content-Type':'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await response.json();
  if (!response.ok) throw new Error(data.errors ? `${data.error}: ${data.errors.map(e => `row ${e.row || '?'} ${e.error}`).join('; ')}` : data.error || 'Request failed');
  return data;
}
function table(headers, rows) { return `<table><thead><tr>${headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>`; }
function row(cells) { return `<tr>${cells.map(c => `<td>${c}</td>`).join('')}</tr>`; }
function tutorName(id) { return state.tutors?.find(t => t.id === id)?.name || state.bookings?.find(b => b.tutorId === id)?.tutorName || id; }
function showTab(tab) {
  document.querySelectorAll('.view').forEach(v => { v.hidden = v.id !== `view-${tab}`; });
  document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('selected', b.dataset.tab === tab));
}
function renderSlots() {
  const lang = $('filterLanguage').value, age = '', date = filterISO($('filterDate').value);
  const slots = state.slots.filter(s => (!date || dayOf(s.start) === date) && (!lang || s.language === lang) && (!age || (Number(age)>=s.minAge && Number(age)<=s.maxAge)));
  $('slotCards').innerHTML = slots.length ? slots.sort((a,b) => Date.parse(a.start)-Date.parse(b.start)).map(s => `<article class="slot-card"><p class="eyebrow">${esc(s.language)} · AGES ${s.minAge}–${s.maxAge}</p><h2>${esc(format(s.start))}</h2><p>Until ${esc(format(s.end))}</p><p class="capacity">${s.remaining} ${s.remaining===1?'place':'places'} available</p><p>${s.tutors.length} eligible tutor${s.tutors.length===1?'':'s'}</p><button class="primary" data-book="${esc(s.id)}">Choose this slot</button></article>`).join('') : '<div class="empty"><h2>No available slots</h2><p>Try another date, language or age. Your admin may need to add tutor availability and slot capacity.</p></div>';
}
function renderMySlots() {
  if(state.user.role!=='teacher')return;
  const select=$('mySlotDay'), today=dayOf(new Date()), old=select.value;
  const days=Array.from({length:28},(_,i)=>dayOf(new Date(Date.parse(today+'T12:00:00+05:30')+i*86400000)));
  select.innerHTML=days.map(d=>`<option value="${d}">${filterDisplay(d)}</option>`).join('');
  select.value=days.includes(old)?old:today;
  const date=select.value, groups=new Map();
  for(const slot of state.slots.filter(s=>dayOf(s.start)===date)) {
    const key=Date.parse(slot.start)+':'+Date.parse(slot.end);
    if(!groups.has(key))groups.set(key,{...slot,languages:[]});
    groups.get(key).languages.push(slot.language);
  }
  const requests=(state.blocks||[]).filter(b=>b.kind==='unavailable'&&b.status!=='cancelled'&&dayOf(b.start)<=date&&dayOf(b.end)>=date);
  $('mySlotCards').innerHTML=[...groups.values()].sort((a,b)=>Date.parse(a.start)-Date.parse(b.start)).map(s=>{
    const pending=requests.some(b=>b.status==='pending'&&Date.parse(b.start)<Date.parse(s.end)&&Date.parse(s.start)<Date.parse(b.end));
    return `<article class="slot-card"><h2>${esc(format(s.start))}</h2><p>Until ${esc(format(s.end))}</p><p>${esc([...new Set(s.languages)].join(', '))}</p><p>${pending?'Pending admin approval — still available for demos':'Available for demo assignment'}</p><button data-slot-off="${esc(s.id)}" ${pending?'disabled':''}>${pending?'Awaiting approval':'Request unavailable'}</button></article>`;
  }).join('') || '<p class="panel">No available demo slots for this day.</p>';
  const status=b=>b.status==='pending'?'Pending admin approval — not confirmed':b.status==='active'?'Approved — unavailable':b.status==='rejected'?'Rejected — unavailability not approved':b.status;
  $('mySlotRequests').innerHTML=requests.length?table(['Slot (IST)','Reason','Approval status'],requests.map(b=>row([`${esc(format(b.start))}<br>${esc(format(b.end))}`,esc(b.reason),esc(status(b))]))):'<p>No time-off requests for this day.</p>';
}
function renderBookings() {
  const admin=state.user.role==='admin', teacher=state.user.role==='teacher';
  const demoDate=filterISO($('bookingDemoDate').value), bookedDate=filterISO($('bookingCreatedDate').value);
  const [sortField,direction]=$('bookingSort').value.split(':');
  const sign=direction==='desc'?-1:1;
  const matchesDemo=b=>!demoDate || dayOf(b.start)===demoDate;
  const compareDemo=(a,b)=>sign*(Date.parse(a.start)-Date.parse(b.start));
  const bookings=state.bookings.filter(b=>matchesDemo(b) && (!bookedDate || (Number.isFinite(Date.parse(b.createdAt)) && dayOf(b.createdAt)===bookedDate))).sort((a,b)=>{
    const left=Date.parse(a[sortField]), right=Date.parse(b[sortField]);
    if(!Number.isFinite(left)) return Number.isFinite(right)?1:0;
    if(!Number.isFinite(right)) return -1;
    return sign*(left-right) || Date.parse(a.start)-Date.parse(b.start);
  });
  $('bookingCount').textContent=`Showing ${bookings.length} of ${state.bookings.length} bookings`;
  $('bookingList').innerHTML=table(['Reservation / Student','Booking agent','Booked at (IST)','Demo date & time (IST)','Tutor','Status','Actions'],bookings.map(b=>row([
    `${esc(b.studentName || 'Slot reservation')}<br>${esc(b.phone || b.id)}`,esc(b.callerName || state.agents?.find(a=>a.id===b.agentId)?.name || 'Account booking'),esc(b.createdAt && Number.isFinite(Date.parse(b.createdAt)) ? format(b.createdAt) : 'Not recorded'),esc(format(b.start)),esc(tutorName(b.tutorId)),esc(b.status),
    b.status==='cancelled'||teacher?'':`<button data-cancel-booking="${esc(b.id)}">Cancel</button>${admin?`<button data-reassign="${esc(b.id)}">Reassign / reschedule</button>`:''}`])));
  if(!bookings.length) $('bookingList').innerHTML='<p>No bookings match these dates.</p>';
  const trialHolds=(state.trialReservations||[]).filter(matchesDemo), trialIssues=(state.trialIssues||[]).filter(matchesDemo);
  $('trialPanel').hidden=!(state.trialReservations?.length || state.trialIssues?.length);
  $('trialReservations').innerHTML=table(['Trial row','Demo date & time (IST)','Language','Reserved tutor','Reserved at (IST)'],trialHolds.slice().sort(compareDemo).map(h=>row([esc(h.row),esc(format(h.start)),esc(h.language),esc(h.tutorName),esc(format(h.reservedAt))])));
  if(!trialHolds.length) $('trialReservations').innerHTML='<p>No reservations match the demo date.</p>';
  $('trialIssues').innerHTML=trialIssues.length?'<h3>Could not reserve a tutor</h3>'+table(['Trial row','Demo date & time (IST)','Language','Issue'],trialIssues.slice().sort(compareDemo).map(h=>row([esc(h.row),esc(format(h.start)),esc(h.language),esc(h.reason)]))):'';
}
function render() {
  const role=state.user.role, admin=role==='admin', teacher=role==='teacher';
  if (teacher) {
    const panel=$('availabilityForm').closest('.panel');
    $('view-blocks').prepend(panel);
    panel.querySelector('h2').textContent='My available teaching hours';
    panel.querySelector('p').textContent='Add your available hours in IST. Existing lessons and time-off blocks still take precedence. Your admin can view these hours.';
    $('availabilityForm').elements.tutorId.closest('label').hidden=true;
    $('availabilityForm').elements.tutorId.required=false;
    document.querySelector('[data-tab="blocks"]').textContent='My availability & time off';
  }
  $('identity').textContent=`${state.user.name} · ${role}`;
  $('logout').hidden=false; $('loginPanel').hidden=true; $('workspace').hidden=false;
  document.querySelectorAll('.admin-only').forEach(e => { e.hidden=!admin; });
  document.querySelectorAll('[data-tab]').forEach(b => { b.hidden = (['admin','imports'].includes(b.dataset.tab) && !admin) || (b.dataset.tab==='blocks' && !admin && !teacher) || (b.dataset.tab==='book' && teacher) || (b.dataset.tab==='my-slots' && !teacher); });
  $('refreshed').textContent=`Checked ${format(state.assessedAt)}`;
  if (state.warnings?.length) notify(state.warnings.join(' '), true);
  if(!$('filterDate').value && state.slots.length) $('filterDate').value=filterDisplay(dayOf(state.slots.slice().sort((a,b)=>Date.parse(a.start)-Date.parse(b.start))[0].start));
  const language = $('filterLanguage').value;
  $('filterLanguage').innerHTML='<option value="">All languages</option>'+[...new Set(['English','Hindi','Malayalam','Tamil','Telugu',...state.slots.map(s=>s.language)])].sort().map(l=>`<option>${esc(l)}</option>`).join('');
  $('filterLanguage').value=language;
  renderSlots();
  renderBookings();
  renderMySlots();
  $('conflictPanel').hidden=!(state.conflicts?.length);
  $('conflicts').innerHTML=(state.conflicts||[]).map(c=>{const b=state.bookings.find(b=>b.id===c.bookingId);return `<div class="conflict"><strong>${esc(b?.studentName || c.bookingId)} · ${esc(tutorName(c.tutorId))}</strong><p>${c.reasons.map(esc).join('<br>')}</p></div>`;}).join('');
  const tutors = state.tutors || [];
  $('availabilityList').innerHTML=table(['Tutor','Start / End (IST)','Action'],(state.availability||[]).slice().sort((a,b)=>Date.parse(b.start)-Date.parse(a.start)).map(a=>row([esc(tutorName(a.tutorId)),`${esc(format(a.start))}<br>${esc(format(a.end))}`,`<button data-remove-availability="${esc(a.id)}">Remove</button>`])));
  document.querySelectorAll('.tutor-picker').forEach(s => { const old=s.value; s.innerHTML=tutors.map(t=>`<option value="${esc(t.id)}">${esc(t.name)}</option>`).join(''); if(tutors.some(t=>t.id===old))s.value=old; });
  $('blockList').innerHTML=table(['Tutor','From / To (IST)','Type','Reason','Status','Action'],(state.blocks||[]).filter(b=>b.status!=='cancelled').map(b=>row([esc(tutorName(b.tutorId)),`${esc(format(b.start))}<br>${esc(format(b.end))}`,esc(b.kind),esc(b.reason),esc(b.status || 'active'),admin&&b.status==='pending'?`<button data-review-block="${esc(b.id)}" data-decision="approve">Approve</button><button data-review-block="${esc(b.id)}" data-decision="reject">Reject</button>`:admin||b.createdBy===state.user.id?`<button data-remove-block="${esc(b.id)}">Remove block</button>`:''])));
  if(admin) {
    const selected=$('accountPicker').value;
    $('accountPicker').innerHTML=state.accounts.map(a=>`<option value="${a.id}">${esc(a.name)} (ID ${a.id})</option>`).join('');
    if(selected)$('accountPicker').value=selected;
    $('tutorList').innerHTML=table(['ID','Tutor','Type','Languages','Age range','Status'],tutors.map(t=>row([esc(t.id),esc(t.name),esc(t.type),esc(t.languages.join(', ')),`${t.minAge}–${t.maxAge}`,t.active===false?'Inactive':'Active'])));
    $('availabilityList').innerHTML=table(['Tutor','Start / End (IST)','Action'],state.availability.slice().sort((a,b)=>Date.parse(b.start)-Date.parse(a.start)).map(a=>row([esc(tutorName(a.tutorId)),`${esc(format(a.start))}<br>${esc(format(a.end))}`,`<button data-remove-availability="${esc(a.id)}">Remove</button>`])));
    $('configuredSlots').innerHTML=table(['Time (IST)','Language / Age','Capacity','Status','Actions'],state.configuredSlots.slice().sort((a,b)=>Date.parse(b.start)-Date.parse(a.start)).map(s=>row([esc(format(s.start)),`${esc(s.language)} / ${s.minAge}–${s.maxAge}`,String(s.capacity),s.active===false?'Disabled':'Active',`<button data-capacity="${esc(s.id)}">Change capacity</button><button data-toggle-slot="${esc(s.id)}">${s.active===false?'Enable':'Disable'}</button>`])));
    $('agentList').innerHTML=table(['Name','Email','Status','Action'],state.agents.map(a=>row([esc(a.name),esc(a.email),a.active?'Active':'Disabled',`<button data-agent="${esc(a.id)}">${a.active?'Disable':'Enable'}</button>`])));
  }
}
async function refresh() {
  if(refreshing)return; refreshing=true;
  try {state=await api('/state'); render();} catch(e) {notify(e.message,true);} finally{refreshing=false;}
}
function form(id, handler) {
  $(id).addEventListener('submit', async event=> {
    event.preventDefault(); const button=event.submitter; if(button)button.disabled=true;
    try {await handler(Object.fromEntries(new FormData(event.target)), event.target);}
    catch(e){notify(e.message,true);if(id==='bookingForm')$('bookingError').textContent=e.message;}
    finally{if(button)button.disabled=false;}
  });
}
$('mySlotDay').onchange=renderMySlots;
$('closeSlotOff').onclick=()=>$('slotOffDialog').close();
form('slotOffForm',async d=>{
  try {
    if(!slotOffSelection)throw new Error('Choose a slot first.');
    if(!d.reason.trim())throw new Error('Please enter a reason.');
    await api('/blocks','POST',{kind:'unavailable',start:slotOffSelection.start,end:slotOffSelection.end,reason:d.reason.trim()});
    $('slotOffDialog').close();notify('Request sent. Unavailability is confirmed only after admin approval.');await refresh();
  } catch(e) {$('slotOffError').textContent=e.message;throw e;}
});
form('loginForm',async data=>{await api('/login','POST',data);await boot();});
form('tutorForm',async d=>{await api('/tutors','POST',{...d,parameters:JSON.parse(d.parameters||'{}'),languages:d.languages.split(',').map(s=>s.trim()).filter(Boolean),minAge:Number(d.minAge),maxAge:Number(d.maxAge),active:d.active==='true'});notify('Tutor saved.');await refresh();});
form('availabilityForm',async d=>{await api('/availability','POST',{...d,start:localISO(d.start),end:localISO(d.end)});notify('Availability saved.');await refresh();});
form('blockForm',async d=>{await api('/blocks','POST',{...d,start:localISO(d.start),end:localISO(d.end)});notify(state.user.role==='teacher' && d.kind==='unavailable'?'Time-off request sent for admin approval.':'Blocked period saved.');await refresh();});
form('slotForm',async d=>{
  const weekdays=d.weekdays?d.weekdays.split(',').map(n=>Number(n.trim())):[];
  if(weekdays.some(n=>!Number.isInteger(n)||n<0||n>6))throw new Error('Weekdays must be 0–6');
  const result=await api('/slots','POST',{...d,parameters:JSON.parse(d.parameters||'{}'),weekdays,capacity:Number(d.capacity),duration:Number(d.duration),minAge:Number(d.minAge),maxAge:Number(d.maxAge)});notify(`${result.count} slots created.`);await refresh();
});
form('agentForm',async (d,f)=>{await api('/agents','POST',d);f.reset();notify('Caller account created. Share the password privately.');await refresh();});
form('bookingForm',async d=>{
  const result=await api('/bookings','POST',{...d,id:requestId,slotId:selectedSlot.id,language:selectedSlot.language,tutorId:d.tutorId||null});
  $('bookDialog').close();notify(`Demo booked at ${format(result.booking.start)}.`);await refresh();showTab('bookings');
});
form('importForm',async(d,f)=>{
  previewToken=null;$('importPreview').hidden=true;
  const file=f.elements.file.files[0];if(file.size>2*1024*1024)throw new Error('Maximum file size 2 MB');
  const response=await fetch(`/api/booking/import/${d.kind}/preview?filename=${encodeURIComponent(file.name)}`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file});
  const result=await response.json();if(!response.ok)throw new Error(result.errors?result.errors.map(e=>`Row ${e.row||'?'}: ${e.error}`).join('; '):result.error);
  previewToken=result.token;$('importPreview').hidden=false;$('importNote').textContent=result.note;
  $('importChanges').innerHTML=table(['Change','Record ID','Before','After'],result.changes.map(c=>row([esc(c.action),esc(c.id),esc(JSON.stringify(c.before)),esc(JSON.stringify(c.after))])));
  $('importConflicts').textContent=result.conflicts.length?`${result.conflicts.length} booking conflict(s) will need review: ${result.conflicts.map(c=>c.reasons.join('; ')).join(' | ')}`:'No booking conflicts detected.';
});
$('applyImport').onclick=async()=>{if(!previewToken||!confirm('Apply the reviewed schedule changes? Conflicting bookings will remain fixed for admin review.'))return;try{await api('/import/apply','POST',{token:previewToken});previewToken=null;$('importPreview').hidden=true;notify('Import applied.');await refresh();}catch(e){notify(e.message,true);}};
document.addEventListener('click',async event=>{
  const button=event.target.closest('button');if(!button)return;
  const d=button.dataset;
  try{
    if(d.tab)showTab(d.tab);
    if(d.slotOff && state.user.role==='teacher') {
      slotOffSelection=state.slots.find(s=>s.id===d.slotOff);if(!slotOffSelection)throw new Error('Slot changed. Refresh availability.');
      $('slotOffForm').reset();$('slotOffError').textContent='';$('slotOffTime').textContent=format(slotOffSelection.start)+' to '+format(slotOffSelection.end);$('slotOffDialog').showModal();
    }
    if(d.book){selectedSlot=state.slots.find(s=>s.id===d.book);requestId=crypto.randomUUID();$('selectedSlot').textContent=`${selectedSlot.language} · ${format(selectedSlot.start)} · ages ${selectedSlot.minAge}–${selectedSlot.maxAge}`;$('bookingTutor').innerHTML='<option value="">No preference — assign available tutor</option>'+selectedSlot.tutors.map(t=>`<option value="${esc(t.id)}">${esc(t.name)} · ${esc(t.type)}</option>`).join('');$('bookingForm').reset();$('bookingError').textContent='';$('bookDialog').showModal();}
    if(d.cancelBooking){const reason=prompt('Reason for cancelling this demo:');if(!reason)return;await api(`/bookings/${d.cancelBooking}/cancel`,'POST',{reason});notify('Booking cancelled.');await refresh();}
    if(d.reassign){reassignId=d.reassign;reassignOptions=(await api(`/bookings/${reassignId}/options`)).slots;if(!reassignOptions.length)throw new Error('No eligible replacement slots available. Add tutor availability first.');$('reassignSlot').innerHTML=reassignOptions.map(s=>`<option value="${esc(s.id)}">${esc(format(s.start))} · ${esc(s.language)}</option>`).join('');updateReassignTutors();$('reassignError').textContent='';$('reassignDialog').showModal();}
    if(d.reviewBlock){await api(`/blocks/${d.reviewBlock}/review`,'POST',{decision:d.decision});notify('Time-off request reviewed.');await refresh();}
    if(d.removeBlock&&confirm('Remove this blocked period?')){await api(`/blocks/${d.removeBlock}`,'DELETE');notify('Blocked period removed.');await refresh();}
    if(d.removeAvailability&&confirm('Remove availability? Existing booked demos will be flagged, not cancelled.')){await api(`/availability/${encodeURIComponent(d.removeAvailability)}`,'DELETE');await refresh();}
    if(d.capacity){const value=prompt('New capacity (0 closes this slot):');if(value===null)return;await api(`/slots/${d.capacity}`,'PATCH',{capacity:Number(value)});await refresh();}
    if(d.toggleSlot){const slot=state.configuredSlots.find(s=>s.id===d.toggleSlot);await api(`/slots/${slot.id}`,'PATCH',{active:slot.active===false});await refresh();}
    if(d.agent){const a=state.agents.find(a=>a.id===d.agent);await api(`/agents/${a.id}`,'PATCH',{active:!a.active});await refresh();}
  }catch(e){notify(e.message,true);}
});
$('closeDialog').onclick=()=>$('bookDialog').close();$('refresh').onclick=refresh;
function updateReassignTutors(){const slot=reassignOptions.find(s=>s.id===$('reassignSlot').value);$('reassignTutor').innerHTML=(slot?.tutors||[]).map(t=>`<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');}
$('reassignSlot').onchange=updateReassignTutors;
$('closeReassign').onclick=()=>$('reassignDialog').close();
form('reassignForm',async d=>{try{await api(`/bookings/${reassignId}/reassign`,'POST',d);$('reassignDialog').close();notify('Booking reassigned.');await refresh();}catch(e){$('reassignError').textContent=e.message;throw e;}});
for(const id of ['tutorForm','slotForm']){const label=document.createElement('label');label.className='wide';label.textContent=id==='tutorForm'?'Additional eligibility (JSON, optional), e.g. {"level":["beginner","advanced"]}':'Additional requirements (JSON, optional), e.g. {"level":"beginner"}';const input=document.createElement('input');input.name='parameters';input.placeholder='{}';label.append(input);$(id).insertBefore(label,$(id).querySelector('button'));}
['filterDate','filterLanguage'].forEach(id=>$(id).addEventListener('input',()=>state&&renderSlots()));
['bookingDemoDate','bookingCreatedDate','bookingSort'].forEach(id=>$(id).addEventListener('change',()=>state&&renderBookings()));
$('clearBookingFilters').onclick=()=>{$('bookingDemoDate').value='';$('bookingCreatedDate').value='';$('bookingSort').value='start:asc';if(state)renderBookings();};
$('logout').onclick=async()=>{await fetch('/api/logout',{method:'POST'});location.reload();};
async function boot(){try{const me=await api('/me');if(!me.user){$('loginPanel').hidden=false;$('workspace').hidden=true;return;}await refresh();const requested=location.hash.slice(1);const allowed=me.user.role==='admin'?['book','bookings','blocks','admin','imports']:me.user.role==='teacher'?['my-slots','bookings','blocks']:['book','bookings'];showTab(allowed.includes(requested)?requested:me.user.role==='teacher'?'my-slots':'book');}catch(e){notify(e.message,true);}}
setInterval(()=>{if(state&&!document.hidden)refresh();},60000);
boot();
