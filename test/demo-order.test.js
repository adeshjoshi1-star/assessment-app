const {test}=require('node:test');
const assert=require('node:assert/strict');
const {timestamp,compare,pending,overdue}=require('../public/demo-order');
test('column A rescheduled rows are hidden even when stored demo status differs',()=>{
 const {visibleToTutor}=require('../public/demo-order');
 for(const sheet_status of ['Rescheduled',' RESCHEDULED ','rescheduled']) {
  const e={sheet_status,demo_status:'Demo Done',has_assessment:true};
  assert(!visibleToTutor(e));assert(!pending(e));
 }
 for(const sheet_status of ['New','Converted','Demo Done','','Not Rescheduled'])assert(visibleToTutor({sheet_status}));
 const rows=[{row:1,sheet_status:'Rescheduled'},{row:2,sheet_status:'New'}];
 assert.deepEqual(rows.filter(visibleToTutor).map(e=>e.row),[2]);
 const server=require('node:fs').readFileSync(require('node:path').join(__dirname,'../server.js'),'utf8');
 assert(server.includes("sheet_status: (r[0] || '').trim()"));
 assert(server.includes("entries.filter(require('./public/demo-order').visibleToTutor)"));
});
test('tutor rendering sorts actual dates and filters pending without altering row identity',async()=>{
 const fs=require('node:fs'), vm=require('node:vm');
 const html=fs.readFileSync(require('node:path').join(__dirname,'../public/tutor-view.html'),'utf8');
 const start=html.indexOf('    async function loadDemos()');
 const end=html.indexOf("    document.getElementById('demoFilter').addEventListener",start);
 const elements=Object.fromEntries(['tableBody','countBadge','demoFilters','assessmentSummary','demoFilter'].map(k=>[k,{style:{},value:'all'}]));
 const entries=[{row:1,date:'01/12/2026',time:'10 AM',student_name:'Later',has_assessment:false},{row:99,date:'30/11/2026',time:'9 AM',student_name:'Earlier',has_assessment:true}];
 const context=vm.createContext({document:{getElementById:id=>elements[id]},tutorName:'Test',handleUnauthorized:()=>false,DemoOrder:require('../public/demo-order'),fetch:async()=>({ok:true,json:async()=>entries}),console});
 vm.runInContext(html.slice(start,end),context);
 await vm.runInContext('loadDemos()',context);
 assert(elements.tableBody.innerHTML.indexOf('Earlier')<elements.tableBody.innerHTML.indexOf('Later'));
 assert(elements.tableBody.innerHTML.includes('data-row="99"'));
 elements.demoFilter.value='pending';await vm.runInContext('loadDemos()',context);
 assert(!elements.tableBody.innerHTML.includes('Earlier'));assert(elements.tableBody.innerHTML.includes('Later'));
});
test('sorts schedule rather than sheet row across months and years',()=>{
 const rows=[{row:1,date:'01/12/2026',time:'10:00 AM'},{row:5,date:'30/11/2026',time:'11:00 AM'},{row:2,date:'30/11/2026',time:'9:00 AM'}];
 assert.deepEqual(rows.sort(compare).map(x=>x.row),[2,5,1]);
 assert(compare({date:'31/12/2026',time:'11 PM'},{date:'01/01/2027',time:'1 AM'})<0);
});
test('strict dates, IST and AM/PM conversion',()=>{
 assert.equal(timestamp({date:'30/11/26',time:'12:00 AM'}),Date.parse('2026-11-29T18:30:00Z'));
 assert.equal(timestamp({date:'2026-11-30',time:'12:00 PM'}),Date.parse('2026-11-30T06:30:00Z'));
 for(const e of [{date:'31/11/2026',time:'10 AM'},{date:'30/11/2026',time:'25:00'},{date:'',time:''}])assert.equal(timestamp(e),null);
});
test('pending and overdue do not flag completed, cancelled or future demos',()=>{
 const e={date:'30/11/2026',time:'10:00 AM',demo_status:'New'};
 const t=timestamp(e);
 assert(pending(e));assert(!overdue(e,t));assert(!overdue(e,t+30*60000-1));assert(overdue(e,t+30*60000));
 for(const status of ['Demo Cancelled','Demo Not Done'])assert(!pending({...e,demo_status:status}));
 assert(!pending({...e,has_assessment:true}));assert(!overdue({...e,time:''},t));
});
