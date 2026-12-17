'use strict';
const $=id=>document.getElementById(id);
const escapeText=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const formatter=new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'});
const format=v=>formatter.format(new Date(v));
const demoTime=v=>weekday.format(new Date(day(v)))+', '+format(v);
const day=v=>new Date(Date.parse(v)+330*60000).toISOString().slice(0,10);
let data={slots:[]},selected=null,requestId=null,loading=false,saving=false;
async function api(path,body){const r=await fetch('/api/booking/public/'+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,cache:'no-store'});const d=await r.json();if(!r.ok)throw new Error(d.error||'Could not complete request');return d;}
function options(id,values,placeholder){const old=$(id).value;$(id).innerHTML=(placeholder?'<option value="">'+placeholder+'</option>':'')+values.map(([value,label])=>`<option value="${escapeText(value)}">${escapeText(label)}</option>`).join('');if(values.some(([v])=>v===old))$(id).value=old;}
const calendar = $('calendar');
const dateButton = $('date');
const weekday = new Intl.DateTimeFormat('en-GB',{weekday:'short',timeZone:'UTC'});
const monthLabel = new Intl.DateTimeFormat('en-GB',{month:'long',year:'numeric',timeZone:'UTC'});
const longDate = new Intl.DateTimeFormat('en-GB',{dateStyle:'full',timeZone:'UTC'});
let dates = [], months = [], month;
function updateDates() {
  const next = [...new Set(data.slots.map(s=>day(s.start)))].sort();
  if (next.join() === dates.join() && dateButton.textContent !== 'Loading dates…') return;
  dates = next;
  months = [...new Set(dates.map(d=>d.slice(0,7)))];
  if (!dates.includes(dateButton.value)) dateButton.value = dates[0] || '';
  const value = dateButton.value;
  dateButton.disabled = !value;
  dateButton.textContent = value ? weekday.format(new Date(value)) + ', ' + value.split('-').reverse().join('/') : 'No dates available';
  if (!value) calendar.close();
  else if (calendar.open) {
    if (!months.includes(month)) month = value.slice(0,7);
    drawMonth();
  }
}
function drawMonth() {
  const first = new Date(month+'-01');
  $('monthName').textContent = monthLabel.format(first);
  $('prevMonth').disabled = month === months[0];
  $('nextMonth').disabled = month === months.at(-1);
  const days = $('days');
  days.replaceChildren();
  const cursor = new Date(first);
  while (cursor.getUTCMonth() === first.getUTCMonth()) {
    const key = cursor.toISOString().slice(0,10);
    const button = document.createElement('button');
    button.dataset.day = key;
    button.textContent = cursor.getUTCDate();
    if (cursor.getUTCDate() === 1) button.style.gridColumnStart = first.getUTCDay()+1;
    button.disabled = !dates.includes(key);
    button.setAttribute('aria-label',longDate.format(cursor));
    button.setAttribute('aria-pressed',String(key === dateButton.value));
    days.append(button);
    cursor.setUTCDate(cursor.getUTCDate()+1);
  }
}
dateButton.onclick = () => {
  month = dateButton.value.slice(0,7);
  drawMonth();
  calendar.showModal();
  $('days').querySelector('[aria-pressed=true]').focus();
};
$('dismissDate').onclick = () => calendar.close();
$('prevMonth').onclick = () => { month = months[months.indexOf(month)-1]; drawMonth(); };
$('nextMonth').onclick = () => { month = months[months.indexOf(month)+1]; drawMonth(); };
$('days').onclick = e => {
  const key = e.target.dataset.day;
  if (!dates.includes(key)) return;
  dateButton.value = key;
  dateButton.textContent = weekday.format(new Date(key)) + ', ' + key.split('-').reverse().join('/');
  calendar.close();
  render();
};
function render(){
 const slots=data.slots.filter(s=>day(s.start)===$('date').value&&(!$('language').value||s.language===$('language').value)&&(!$('tutor').value||s.tutors.some(t=>t.id===$('tutor').value))).filter(s=>{const hour=new Date(Date.parse(s.start)+330*60000).getUTCHours();return !$('period').value||($('period').value==='morning'?hour<12:$('period').value==='afternoon'?hour>=12&&hour<17:hour>=17);});
 $('slots').innerHTML=slots.length?slots.sort((a,b)=>Date.parse(a.start)-Date.parse(b.start)).map(s=>`<article class="slot-card"><p class="eyebrow">${escapeText(s.language)}</p><h2>${escapeText(demoTime(s.start))}</h2><p>Until ${escapeText(format(s.end))}</p><p class="capacity">${s.remaining} ${s.remaining===1?'place':'places'} available</p><p>${s.tutors.map(t=>escapeText(t.name)).join(', ')}</p><button class="primary" data-slot="${escapeText(s.id)}">Book demo</button></article>`).join(''):'<div class="empty"><h2>No matching slots available</h2><p>Try another date, language, tutor or time of day.</p></div>';
}
async function refresh(){if(loading)return;loading=true;$('refresh').disabled=true;try{data=await api('slots');updateDates();options('language',[...new Set(['English','Hindi','Malayalam','Tamil','Telugu',...data.slots.map(s=>s.language)])].sort().map(v=>[v,v]),'All languages');const tutors=new Map(data.slots.flatMap(s=>s.tutors).map(t=>[t.id,t.name]));options('tutor',[...tutors].sort((a,b)=>a[1].localeCompare(b[1])),'Any tutor');$('notice').textContent=data.message||'';$('updated').textContent='Availability checked '+format(data.assessedAt);render();}catch(e){$('notice').textContent='Could not refresh availability. Please try again.';}finally{loading=false;$('refresh').disabled=false;}}
for(const id of ['language','tutor','period'])$(id).addEventListener('change',render);
$('refresh').onclick=refresh;
$('slots').onclick=e=>{const button=e.target.closest('[data-slot]');if(!button)return;if(!$('bookingAgent').reportValidity())return;selected=data.slots.find(s=>s.id===button.dataset.slot);if(!selected)return;requestId=crypto.randomUUID();$('error').textContent='';$('chosen').textContent='Booking agent: '+$('bookingAgent').value+' · '+selected.language+' · '+demoTime(selected.start)+' to '+format(selected.end);options('choice',selected.tutors.map(t=>[t.id,t.name]),'No preference — assign an available tutor');if(selected.tutors.some(t=>t.id===$('tutor').value))$('choice').value=$('tutor').value;else $('choice').value='';$('bookingDialog').showModal();};
$('close').onclick=()=>{if(!saving)$('bookingDialog').close();};
$('bookingDialog').addEventListener('cancel',e=>{if(saving)e.preventDefault();});
$('form').onsubmit=async e=>{e.preventDefault();if(saving||!selected)return;saving=true;$('submit').disabled=true;$('close').disabled=true;$('error').textContent='';try{const values=Object.fromEntries(new FormData(e.target));const result=await api('bookings',{...values,tutorId:values.tutorId||null,id:requestId,slotId:selected.id,language:selected.language});$('bookingDialog').close();$('confirmation').hidden=false;$('receipt').textContent=result.booking.language+' · '+demoTime(result.booking.start)+' · '+result.booking.tutorName;$('reference').textContent='Booking reference: '+result.booking.id;$('confirmation').focus();await refresh();}catch(error){$('error').textContent=error.message;await refresh();}finally{saving=false;$('submit').disabled=false;$('close').disabled=false;}};
$('another').onclick=()=>{$('confirmation').hidden=true;$('date').focus();};
setInterval(()=>{if(!document.hidden&&!saving)refresh();},20000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!saving)refresh();});
refresh();
