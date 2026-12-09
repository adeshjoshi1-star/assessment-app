'use strict';
const approved = require('./approved-demo-week.json');
function extendPublishedSlots(state, now=Date.now()) {
  const first = new Date(now+330*60000).toISOString().slice(0,10);
  const existing = new Map(state.slots.map(s=>[s.id,s]));
  const profiles = state.tutors.filter(t=>approved.roster.some(r=>r.id===t.id));
  let added=0;
  for(let offset=0;offset<28;offset++){
    const date=new Date(Date.parse(first+'T00:00:00Z')+offset*86400000);
    const day=(date.getUTCDay()+6)%7, stamp=date.toISOString().slice(0,10);
    for(const item of approved.slots.filter(s=>s.day===day)){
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
