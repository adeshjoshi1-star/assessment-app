'use strict';
const $=id=>document.getElementById(id);
const escapeText=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const formatter=new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'});
const format=v=>formatter.format(new Date(v));
const day=v=>new Date(Date.parse(v)+330*60000).toISOString().slice(0,10);
let data={slots:[]},selected=null,requestId=null,loading=false,saving=false;
async function api(path,body){const r=await fetch('/api/booking/public/'+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,cache:'no-store'});const d=await r.json();if(!r.ok)throw new Error(d.error||'Could not complete request');return d;}
function options(id,values,placeholder){const old=$(id).value;$(id).innerHTML=(placeholder?'<option value="">'+placeholder+'</option>':'')+values.map(([value,label])=>`<option value="${escapeText(value)}">${escapeText(label)}</option>`).join('');if(values.some(([v])=>v===old))$(id).value=old;}
function render(){
 const slots=data.slots.filter(s=>day(s.start)===$('date').value&&(!$('language').value||s.language===$('language').value)&&(!$('tutor').value||s.tutors.some(t=>t.id===$('tutor').value))).filter(s=>{const hour=new Date(Date.parse(s.start)+330*60000).getUTCHours();return !$('period').value||($('period').value==='morning'?hour<12:$('period').value==='afternoon'?hour>=12&&hour<17:hour>=17);});
 $('slots').innerHTML=slots.length?slots.map(s=>`<article class="slot-card"><p class="eyebrow">${escapeText(s.language)}</p><h2>${escapeText(format(s.start))}</h2><p>Until ${escapeText(format(s.end))}</p><p class="capacity">${s.remaining} ${s.remaining===1?'place':'places'} available</p><p>${s.tutors.map(t=>escapeText(t.name)).join(', ')}</p><button class="primary" data-slot="${escapeText(s.id)}">Book demo</button></article>`).join(''):'<div class="empty"><h2>No matching slots available</h2><p>Try another date, language, tutor or time of day.</p></div>';
}
async function refresh(){if(loading)return;loading=true;$('refresh').disabled=true;try{data=await api('slots');options('date',[...new Set(data.slots.map(s=>day(s.start)))].sort().map(v=>[v,v]));options('language',[...new Set(data.slots.map(s=>s.language))].sort().map(v=>[v,v]),'All languages');const tutors=new Map(data.slots.flatMap(s=>s.tutors).map(t=>[t.id,t.name]));options('tutor',[...tutors].sort((a,b)=>a[1].localeCompare(b[1])),'Any tutor');$('notice').textContent=data.message||'';$('updated').textContent='Availability checked '+format(data.assessedAt);render();}catch(e){$('notice').textContent='Could not refresh availability. Please try again.';}finally{loading=false;$('refresh').disabled=false;}}
for(const id of ['date','language','tutor','period'])$(id).addEventListener('change',render);
$('refresh').onclick=refresh;
$('slots').onclick=e=>{const button=e.target.closest('[data-slot]');if(!button)return;selected=data.slots.find(s=>s.id===button.dataset.slot);if(!selected)return;requestId=crypto.randomUUID();$('error').textContent='';$('chosen').textContent=selected.language+' · '+format(selected.start)+' to '+format(selected.end);options('choice',selected.tutors.map(t=>[t.id,t.name]),'No preference — assign an available tutor');if(selected.tutors.some(t=>t.id===$('tutor').value))$('choice').value=$('tutor').value;else $('choice').value='';$('bookingDialog').showModal();};
$('close').onclick=()=>{if(!saving)$('bookingDialog').close();};
$('bookingDialog').addEventListener('cancel',e=>{if(saving)e.preventDefault();});
$('form').onsubmit=async e=>{e.preventDefault();if(saving||!selected)return;saving=true;$('submit').disabled=true;$('close').disabled=true;$('error').textContent='';try{const values=Object.fromEntries(new FormData(e.target));const result=await api('bookings',{...values,age:Number(values.age),tutorId:values.tutorId||null,id:requestId,slotId:selected.id,language:selected.language});$('bookingDialog').close();$('confirmation').hidden=false;$('receipt').textContent=result.booking.language+' · '+format(result.booking.start)+' · '+result.booking.tutorName;$('reference').textContent='Booking reference: '+result.booking.id;$('confirmation').focus();e.target.elements.studentName.value='';e.target.elements.phone.value='';e.target.elements.age.value='';await refresh();}catch(error){$('error').textContent=error.message;await refresh();}finally{saving=false;$('submit').disabled=false;$('close').disabled=false;}};
$('another').onclick=()=>{$('confirmation').hidden=true;$('date').focus();};
setInterval(()=>{if(!document.hidden&&!saving)refresh();},20000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!saving)refresh();});
refresh();
