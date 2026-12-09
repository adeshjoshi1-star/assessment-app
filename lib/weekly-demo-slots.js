'use strict';
const approved = require('./approved-demo-week.json');
function extendPublishedSlots(state, now=Date.now(), availability) {
  const first = new Date(now+330*60000).toISOString().slice(0,10);
  const existing = new Map(state.slots.map(s=>[s.id,s]));
  // Current availability supports newly configured tutors, not just the original roster.
  // Freelancer capacity is published separately by the booking policy.
  const profiles = state.tutors.filter(t=>availability
    ? t.active!==false && !t.assignmentPending && ['full-time','demo'].includes(t.type)
    : approved.roster.some(r=>r.id===t.id));
  const windows=new Map();
  for(const a of availability||[]){
    if(!windows.has(a.tutorId))windows.set(a.tutorId,[]);
    windows.get(a.tutorId).push({start:Date.parse(a.start),end:Date.parse(a.end)});
  }
  for(const rows of windows.values())rows.sort((a,b)=>a.start-b.start);
  let added=0;
  for(let offset=0;offset<28;offset++){
    const date=new Date(Date.parse(first+'T00:00:00Z')+offset*86400000);
    const day=(date.getUTCDay()+6)%7, stamp=date.toISOString().slice(0,10);
    // Publish every half-hour option; only actual bookings impose the demo gap.
    const items=availability ? Array.from({length:48},(_,i)=>({start:i*30,tutors:profiles.filter(t=>{
      const start=Date.parse(stamp+'T00:00:00+05:30')+i*1800000, end=start+1800000;
      let covered=start;
      for(const a of windows.get(t.id)||[]){
        if(a.start>covered) break;
        covered=Math.max(covered,a.end);
        if(covered>=end)return true;
      }
      return false;
    }).map(t=>t.id)})) : approved.slots.filter(s=>s.day===day);
    for(const item of items){
      const tutors=profiles.filter(t=>item.tutors.includes(t.id));
      const start=stamp+'T'+String(Math.floor(item.start/60)).padStart(2,'0')+':'+String(item.start%60).padStart(2,'0')+':00+05:30';
      if(Date.parse(start)<=now)continue;
      for(const language of [...new Set(tutors.flatMap(t=>t.languages))]){
        const id='weekly-demo:'+stamp+':'+item.start+':'+language.toLowerCase();
        const tutorIds=tutors.filter(t=>t.languages.includes(language)).map(t=>t.id);
        const previous=existing.get(id);
        if(previous){
          if(previous.source==='approved-weekly' && JSON.stringify(previous.tutorIds)!==JSON.stringify(tutorIds)){
            // Retain explicit capacity limits and disabled slots while repairing generated membership.
            if(previous.capacity===(previous.tutorIds||[]).length) previous.capacity=tutorIds.length;
            previous.tutorIds=tutorIds;added++;
          }
          continue;
        }
        state.slots.push({id,start,end:new Date(Date.parse(start)+30*60000).toISOString(),language,
          minAge:0,maxAge:100,capacity:tutorIds.length,tutorIds,active:true,source:'approved-weekly'});
        existing.set(id,state.slots[state.slots.length-1]);added++;
      }
    }
  }
  return added;
}
module.exports={extendPublishedSlots};
