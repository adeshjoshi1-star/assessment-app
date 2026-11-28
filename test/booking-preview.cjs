// Disposable localhost-only UI fixture. Never imported by the production server.
const express=require('express');
const Database=require('better-sqlite3');
const bcrypt=require('bcrypt');
const path=require('path');
const {createBookingPortal}=require('../lib/booking-portal');
const db=new Database(':memory:'),users=new Database(':memory:');
users.exec("CREATE TABLE users(id INTEGER PRIMARY KEY,name TEXT,role TEXT); INSERT INTO users VALUES(1,'Preview Admin','admin'),(2,'Asha Demo','teacher'),(3,'Ravi Demo','teacher');");
const app=express();app.use(express.json());
app.use((req,res,next)=>{req.session={userId:process.env.PREVIEW_ROLE==='teacher'?2:1};next();});
app.use('/api/booking',createBookingPortal({db,users,bcrypt,sameOrigin:(q,s,n)=>n(),loginRateLimit:(q,s,n)=>n(),externalSchedule:()=>({blocks:[],warnings:[],ready:true})}));
const day=new Date(Date.now()+86400000).toISOString().slice(0,10),start=`${day}T10:00:00+05:30`,end=`${day}T10:45:00+05:30`;
const tutors=[{id:'2',name:'Asha Demo',type:'full-time',languages:['Hindi','Malayalam'],minAge:5,maxAge:15},{id:'3',name:'Ravi Demo',type:'demo',languages:['Hindi'],minAge:5,maxAge:15}];
db.prepare('UPDATE booking_state SET payload=? WHERE id=1').run(JSON.stringify({tutors,slots:[{id:'slot-1',start,end,capacity:2,language:'Hindi',minAge:5,maxAge:12}],availability:tutors.map(t=>({id:`a-${t.id}`,tutorId:t.id,start,end})),blocks:[],bookings:[]}));
app.use(express.static(path.join(__dirname,'../public')));
app.listen(Number(process.env.PREVIEW_PORT||3097),'127.0.0.1',()=>console.log('Disposable booking preview ready'));
