'use strict';
const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const dateFormatter = new Intl.DateTimeFormat('en-IN', {timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'});
const format = value => dateFormatter.format(new Date(value));
const dayOf = value => new Date(Date.parse(value) + 330 * 60000).toISOString().slice(0,10);
const imported = record => String(record.id).startsWith('import:availability:');
let state, history = [], refreshing = false;
function table(headers, rows, empty) {
  if (!rows.length) return `<p class="muted">${esc(empty)}</p>`;
  return `<table><thead><tr>${headers.map(h=>`<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(cells=>`<tr>${cells.map(c=>`<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
function scheduleTable(headers, records, cells, empty) {
  const limit = 200;
  const notice = records.length > limit ? `<p class="muted">Showing the first ${limit} of ${records.length} matching intervals. Filter by tutor, date or weekday to narrow the list. All intervals are used when calculating availability.</p>` : '';
  return notice + table(headers, records.slice(0, limit).map(cells), empty);
}
function matches(record) {
  if ($('tutor').value && record.tutorId !== $('tutor').value) return false;
  // End is exclusive: an interval ending at midnight does not occupy the next day.
  const first = dayOf(record.start), last = dayOf(new Date(Date.parse(record.end)-1).toISOString());
  const selected = $('date').value;
  if (selected && (selected < first || selected > last)) return false;
  const weekday = $('weekday').value;
  if (weekday !== '') {
    if (selected) return new Date(`${selected}T00:00:00Z`).getUTCDay() === Number(weekday);
    const length = Math.round((Date.parse(last)-Date.parse(first))/86400000);
    const startDay = new Date(`${first}T00:00:00Z`).getUTCDay();
    if (length < 6 && !Array.from({length:length+1},(_,i)=>(startDay+i)%7).includes(Number(weekday))) return false;
  }
  return true;
}
function render() {
  const name = id => state.tutors.find(t=>t.id===id)?.name || id;
  const source = $('source').value;
  const rows = state.availability.filter(matches).filter(r=>!source||(source==='excel'?imported(r):source==='ete'?r.source==='ete':!imported(r)&&r.source!=='ete')).sort((a,b)=>Date.parse(a.start)-Date.parse(b.start));
  $('availability').innerHTML = scheduleTable(['Tutor','Starts (IST)','Ends (IST)','Source','Source schedule ID'],rows,r=>[name(r.tutorId),format(r.start),format(r.end),r.source==='ete'?'ETE calling app':imported(r)?'Excel upload':'Other / manually added',r.sourceId||'—'],'No availability matches these filters.');
  const batches = state.blocks.filter(r=>r.kind==='batch'&&matches(r)).sort((a,b)=>Date.parse(a.start)-Date.parse(b.start));
  $('batches').innerHTML = scheduleTable(['Tutor','Starts (IST)','Ends (IST)','Batch / reason','Source ID','Status'],batches,r=>[name(r.tutorId),format(r.start),format(r.end),r.reason,r.sourceId||'Manually added',r.status==='cancelled'?'Cancelled':'Blocking tutor'],'No batch sessions match these filters.');
  const individuals = state.blocks.filter(r=>r.kind==='individual'&&matches(r)).sort((a,b)=>Date.parse(a.start)-Date.parse(b.start));
  $('individuals').innerHTML = scheduleTable(['Tutor','Starts (IST)','Ends (IST)','Basis','Status'],individuals,r=>[name(r.tutorId),format(r.start),format(r.end),r.estimated?'Estimated from ETE individual-class history':'Manually added',r.status==='cancelled'?'Cancelled':'Blocking tutor'],'No individual-class blocks match these filters.');
  const conflicts = state.conflicts.filter(c=>!$('tutor').value||c.tutorId===$('tutor').value);
  $('conflicts').innerHTML = table(['Tutor','Booking ID','Conflict'],conflicts.map(c=>[name(c.tutorId),c.bookingId,c.reasons.join('; ')]),'No booking conflicts for the selected tutor.');
}
async function get(path) {
  const response=await fetch(`/api/booking${path}`);
  const data=await response.json();
  if(!response.ok) { const error=new Error(data.error||'Could not load schedule');error.status=response.status;throw error; }
  return data;
}
async function refresh() {
  if(refreshing)return;refreshing=true;$('refresh').disabled=true;
  try {
    const me=await get('/me');
    if(me.user?.role!=='admin') {state=null;$('workspace').hidden=true;$('signIn').hidden=false;$('notice').textContent='Administrator access is required to view all tutor schedules.';return;}
    const [next, imports, sync]=await Promise.all([get('/state'),get('/import-history'),get('/schedule-sync')]);
    if(sync.enabled){
      const ids=new Set(sync.tutors.map(t=>t.id));
      next.availability=[...next.availability.filter(r=>!ids.has(r.tutorId)),...sync.availability];
      next.blocks=[...next.blocks.filter(r=>r.source!=='ete'),...sync.blocks];
      next.tutors=[...next.tutors.filter(t=>!ids.has(t.id)),...sync.tutors];
    }
    const batchCount=sync.blocks.filter(b=>b.kind==='batch').length, individualCount=sync.blocks.filter(b=>b.kind==='individual').length;
    $('syncStatus').textContent=sync.enabled?`Last sync: ${sync.lastSyncedAt?format(sync.lastSyncedAt):'Waiting'} · ${sync.availability.length} availability intervals · ${batchCount} batch sessions · ${individualCount} estimated individual-class intervals · ${sync.ready?(sync.warnings.length?'Connected · Bookings remain open; review the issues below.':'Connected'):'Schedule connection unavailable; waiting for a valid refresh.'}`:'ETE schedule sync is not enabled.';
    const h=sync.individualHistory;
    $('individualHistory').textContent=sync.enabled&&h?`Rolling ${h.days}-day history: ${format(h.from)} to ${format(h.through)}. ${h.sessionCount} completed individual classes, ${h.patternCount} weekly occupied intervals. Latest individual class in this history: ${h.latestSessionAt?format(h.latestSessionAt):'None'}. Estimates refresh with ETE every 30 seconds; this page refreshes every 60 seconds.`:'Individual-class history sync is not available yet.';
    $('mapping').innerHTML=sync.enabled?sync.unmatched.map(t=>`<p>${esc(t.name)} <select aria-label="Match ${esc(t.name)}" data-external="${esc(t.externalId)}"><option value="">Choose matching tutor login</option>${sync.accounts.map(a=>`<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}</select> <button data-map="${esc(t.externalId)}">Link tutor</button></p>`).join(''):'';
    next.warnings=[...new Set([...(next.warnings||[]),...sync.warnings])];
    state=next;history=imports.imports;
    $('workspace').hidden=false;$('signIn').hidden=true;$('identity').textContent=`${me.user.name} · admin`;
    const selected=$('tutor').value;
    $('tutor').innerHTML='<option value="">All tutors</option>'+state.tutors.map(t=>`<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');
    if(state.tutors.some(t=>t.id===selected))$('tutor').value=selected;
    const uploaded=state.availability.filter(imported);
    const count=new Set(uploaded.map(r=>r.tutorId)).size;
    $('summary').textContent=`${uploaded.length} Excel availability intervals for ${count} tutors are currently stored. ${state.availability.filter(r=>r.source==='ete').length} ETE intervals; ${state.availability.filter(r=>!imported(r)&&r.source!=='ete').length} other availability intervals. ${state.blocks.filter(b=>b.kind==='batch'&&b.status!=='cancelled').length} active batch sessions.`;
    const latest=history.find(r=>r.kind==='availability');
    $('latestImport').textContent=latest?`Last recorded availability import: ${format(latest.applied_at)} · ${latest.filename||'Filename not recorded'} · ${latest.record_count} intervals.`:uploaded.length?'Excel availability records exist, but their upload dates and filenames were not recorded.':'No recorded availability import history or current Excel availability records. This does not rule out older records that were removed.';
    $('history').innerHTML=table(['Applied (IST)','Type','Filename','Intervals / tutors','Added / updated / unchanged / removed'],history.map(r=>[format(r.applied_at),r.kind,r.filename||'Not recorded',r.record_count,`${r.changes.add} / ${r.changes.update} / ${r.changes.unchanged} / ${r.changes.remove}`]),'No imports have been recorded in the new history yet.');
    $('refreshed').textContent=`Checked ${format(state.assessedAt)}`;
    $('notice').className=state.warnings?.length?'warning':'';
    $('notice').textContent=(state.warnings||[]).join(' ');
    render();
  } catch(error) {
    $('notice').className='error';$('notice').textContent=`${error.message}. ${state?'The displayed schedule may be out of date.':''}`;
    if(error.status===401||error.status===403){state=null;$('workspace').hidden=true;$('signIn').hidden=false;}
  } finally {refreshing=false;$('refresh').disabled=false;}
}
for(const id of ['tutor','date','weekday','source'])$(id).addEventListener('input',()=>state&&render());
$('clear').onclick=()=>{for(const id of ['tutor','date','weekday','source'])$(id).value='';if(state)render();};
$('refresh').onclick=refresh;
setInterval(()=>{if(!document.hidden)refresh();},60000);
refresh();

$('mapping').addEventListener('click',async event=>{const id=event.target.dataset.map;if(!id)return;const select=[...$('mapping').querySelectorAll('select')].find(s=>s.dataset.external===id);if(!select?.value)return;try{const r=await fetch('/api/booking/schedule-sync/mapping',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({externalId:id,tutorId:select.value})});const d=await r.json();if(!r.ok)throw new Error(d.error);await refresh();}catch(e){$('notice').textContent=e.message;}});
