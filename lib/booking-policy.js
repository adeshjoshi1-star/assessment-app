 'use strict';
function applyBookingPolicy(state, now=Date.now()) {
  let changed=0;
  if(!state.bookingPolicyV2){
    for(const tutor of state.tutors)if(['4','815'].includes(tutor.id))tutor.active=false;
    state.bookingPolicyV2=true;changed++;
  }
  const id='freelancer-pool';
  if(!state.tutors.some(t=>t.id===id)){
    state.tutors.push({id,name:'Freelancer',type:'demo',languages:['Freelancer'],minAge:0,maxAge:100,active:true,assignmentPending:true});changed++;
  }
  const first=new Date(now+330*60000).toISOString().slice(0,10);
  const existing=new Set(state.slots.map(s=>s.id));
  const windows=new Set(state.availability.map(s=>s.id));
  for(let day=0;day<28;day++){
    const date=new Date(Date.parse(first+'T00:00:00Z')+day*86400000),stamp=date.toISOString().slice(0,10);
    const minutes=[0,6].includes(date.getUTCDay())?[600,660]:[990,1050,1110,1170,1230,1290];
    for(const minute of minutes){
      const start=stamp+'T'+String(Math.floor(minute/60)).padStart(2,'0')+':'+String(minute%60).padStart(2,'0')+':00+05:30';
      if(Date.parse(start)<=now)continue;
      const end=new Date(Date.parse(start)+1800000).toISOString(),key='freelancer:'+stamp+':'+minute;
      if(!windows.has(key)){state.availability.push({id:key,tutorId:id,start,end,source:'freelancer'});changed++;}
      if(!existing.has(key)){state.slots.push({id:key,start,end,language:'Freelancer',minAge:0,maxAge:100,capacity:1,tutorIds:[id],active:true,source:'freelancer'});changed++;}
    }
  }
  return changed;
}
module.exports={applyBookingPolicy};
