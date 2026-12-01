export function automationStatus(job,failure,now=Date.now()) {
 if(!job)return null;
 const delayed=now-Date.parse(job.created)>5*60*1000;
 const base={phase:job.phase,startedAt:job.created,sentAt:job.sentAt||null};
 if(job.phase==='sent')return {...base,label:'Automatic reply sent',needsReview:false,description:'Yelp confirmed delivery of the automatic reply.'};
 if(job.phase==='ready'||job.phase==='preparing') {
  if(failure&&!failure.retrying)return {...base,label:'Automatic reply failed',needsReview:true,description:'The pre-send check failed before Yelp delivery: '+failure.detail};
  if(delayed)return {...base,label:'Automatic reply delayed',needsReview:true,description:job.phase==='ready'?'A reply was prepared, but Yelp delivery has not been confirmed. Check the automation run before retrying.':'Reply generation has taken longer than five minutes. Check the automation run.'};
  return {...base,label:job.phase==='ready'?'Waiting to send':'Preparing automatic reply',needsReview:false,description:'The bot is processing this inquiry. No human approval has been requested.'};
 }
 if(job.phase==='sending')return {...base,label:delayed?'Delivery unconfirmed':'Sending automatic reply',needsReview:delayed,description:'The send was authorized. Waiting for Yelp confirmation; do not resend until delivery is checked.'};
 if(job.phase==='failed')return {...base,label:'Automatic reply failed',needsReview:true,description:job.error||'The automatic reply failed. No delivery has been confirmed.'};
 return {...base,label:'Automatic reply held',needsReview:false,description:'Automatic sending is held. See the conversation’s review note.'};
}
