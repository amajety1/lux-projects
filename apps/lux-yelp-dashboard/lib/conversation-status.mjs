const FIVE_MIN=5*60*1000;
const time=v=>{const t=Date.parse(v||'');return Number.isFinite(t)?t:0};
const iso=t=>t?new Date(t).toISOString():'';

function result(label,description,needsReview,at){return {label,description,needsReview,at:iso(at)};}

// Latest event wins. A review-queue flag is not an input: a later customer
// message, automatic send, or manual send replaces whatever came before it.
function statusForTurn({messages=[],jobs=[],manual=[],now=Date.now()}={}){
 const events=[];
 const customerAt=new Map();
 for(const m of messages||[])if(m.role==='user'&&m.eventId){const t=time(m.at||m.sentAt||m.receivedAt);if(t)customerAt.set(String(m.eventId),Math.max(customerAt.get(String(m.eventId))||0,t));}
 let cursor=0;
 for(const [index,m] of (messages||[]).entries()){
  const stamped=time(m.at||m.sentAt||m.receivedAt);
  cursor=stamped||cursor+1;
  const id=String(m.eventId||'');
  const kind=m.role==='user'?'customer':id.startsWith('reply:')?'automatic':'manual';
  events.push({kind,t:cursor,n:index});
 }
 for(const job of jobs||[]){
  const created=time(job.created),sent=time(job.sentAt),delayed=created&&now-created>FIVE_MIN,failure=job.failure;
  // The customer message is often saved just after the job starts. Keep the job
  // tied to that message so "still writing" is not hidden behind it.
  const covered=job.eventId?customerAt.get(String(job.eventId))||0:0;
  const at=base=>Math.max(base||0,covered);
  if(job.phase==='sent')events.push({kind:'automatic',t:at(sent||created),n:1000});
  else if(job.phase==='sending')events.push({kind:delayed?'unconfirmed':'sending',t:at(created),n:1000});
  else if(job.phase==='ready'||job.phase==='preparing'){
   if(failure&&!failure.retrying)events.push({kind:'failed',t:at(time(failure.at)||created),n:1000,detail:failure.detail||''});
   else if(delayed)events.push({kind:'failed',t:at(created),n:1000,detail:job.phase==='ready'?'A reply was prepared, but Yelp delivery was not confirmed.':'Reply generation took longer than five minutes.'});
   else events.push({kind:'preparing',t:at(created),n:1000,phase:job.phase});
  }
  else if(job.phase==='failed')events.push({kind:'failed',t:at(time(job.updated)||created),n:1000,detail:job.error||''});
  else if(job.phase)events.push({kind:'held',t:at(created),n:1000});
 }
 for(const job of manual||[]){
  const t=time(job.sentAt||job.updated||job.created);
  if(job.status==='sent')events.push({kind:'manual',t,n:2000});
  else if(job.status==='queued'||job.status==='sending')events.push({kind:'manual-pending',t,n:2000});
  else if(job.status==='uncertain')events.push({kind:'unconfirmed',t,n:2000,manual:true});
  else if(job.status==='failed')events.push({kind:'failed',t,n:2000,detail:job.error||'The manual reply did not send.'});
 }
 const live=events.filter(e=>e.t>0).sort((a,b)=>a.t-b.t||a.n-b.n);
 const last=live.at(-1);
 if(!last)return result('Yelp','No reply has been sent yet.',false,0);
 const before=live.slice(0,-1);
 const previous=(kind)=>before.filter(e=>e.kind===kind).at(-1)?.t||0;
 if(last.kind==='customer')return result('Needs review','A new customer message has no reply yet.',true,last.t);
 if(last.kind==='automatic')return result('Automatic reply sent','Yelp confirmed delivery of the automatic reply.',false,last.t);
 if(last.kind==='manual'){
  const fixed=previous('failed')>previous('automatic');
  return fixed
   ? result('Manually fixed','A person sent the latest reply after the automatic send failed.',false,last.t)
   : result('Manual reply sent','A person sent the latest reply on Yelp.',false,last.t);
 }
 if(last.kind==='manual-pending')return result('Sending manual reply','A manual reply is waiting for Yelp to confirm delivery.',false,last.t);
 if(last.kind==='sending')return result('Sending automatic reply','The send was authorized. Waiting for Yelp confirmation.',false,last.t);
 if(last.kind==='preparing')return result(last.phase==='ready'?'Waiting to send':'Preparing automatic reply',last.phase==='ready'?'The reply is written and waiting for Yelp to accept it.':'The agent is writing a reply to the latest message. Nothing has been sent yet.',false,last.t);
 if(last.kind==='unconfirmed')return result('Delivery unconfirmed',last.manual?'A manual reply may have been sent. Check Yelp before sending again.':'The send was authorized, but Yelp has not confirmed delivery. Check before sending again.',true,last.t);
 if(last.kind==='held')return result('Automatic reply held','Automatic sending is held. See the conversation’s review note.',false,last.t);
 const why=last.detail?String(last.detail):'';
 return result('Delivery failed, manual reply required','The automatic reply did not reach Yelp. A person needs to send the reply.'+(why?' '+why:''),true,last.t);
}
export function conversationStatus(options={}){
 const turn=statusForTurn(options);
 const scheduling=options.scheduling?.status==='open'?options.scheduling:null;
 const lastCustomer=[...(options.messages||[])].reverse().find(m=>m.role==='user');
 const schedulingIsLatest=!!(scheduling&&lastCustomer&&String(lastCustomer.eventId||'')===String(scheduling.eventId||''));
 const note='The customer requested scheduling. Someone must confirm availability. No appointment was booked.';
 let next={...turn,paused:false,schedulingOpen:false,turnLabel:turn.label,turnDescription:turn.description,turnNeedsReview:turn.needsReview};
 if(scheduling){
  const failed=/^Delivery failed|^Delivery unconfirmed/.test(turn.label);
  if(failed)next={...next,schedulingOpen:true,needsReview:true,schedulingNote:note};
  else if(schedulingIsLatest&&turn.label==='Automatic reply sent')next={...next,schedulingOpen:true,needsReview:true,label:'Needs to schedule',description:note,schedulingNote:note};
  else next={...next,schedulingOpen:true,needsReview:true,schedulingNote:note};
 }
 if(!options.paused)return next;
 return {...next,paused:true,schedulingOpen:!!scheduling,label:'Bot paused',description:'Automatic replies are off until someone resumes the bot.'};
}
