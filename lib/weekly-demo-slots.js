'use strict';
const approved = require('./approved-demo-week.json');
const {sameTutorName} = require('./tutors');
function extendPublishedSlots(state, now=Date.now()) {
  const first = new Date(now+330*60000).toISOString().slice(0,10);
  const existing = new Set(state.slots.map(s=>s.id));
  const profiles = state.tutors.filter(t=>approved.roster.some(r=>r.id===t.id&&sameTutorName(r.name,t.name)));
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
        if(existing.has(id))continue;
        const tutorIds=tutors.filter(t=>t.languages.includes(language)).map(t=>t.id);
        state.slots.push({id,start,end:new Date(Date.parse(start)+30*60000).toISOString(),language,
          minAge:0,maxAge:100,capacity:tutorIds.length,tutorIds,active:true,source:'approved-weekly'});
        existing.add(id);added++;
      }
    }
  }
  return added;
}
module.exports={extendPublishedSlots};
