import {createHash,randomUUID} from 'node:crypto';
import {draftReply,VERSION,fingerprint} from './agent.mjs';
import {LOCATION,OWNER} from './ghl-client.mjs';
import {isExplicitPause,releaseAccidentalHold} from './attention-gate.mjs';
import {blocksAuthorization,foldOlderEvents,isNewerThan} from './turn-order.mjs';
import {obligationFor} from '../yelp-follow-up.mjs';
import {appointmentDraft, contactPatch, createContactBody, extractVerifiedContact, formatEmail, formatPhone, isPlaceholderContact, planAppointment, relayEmail} from '../customer-contact.mjs';
import {bookingResult, planVisit} from '../scheduling.mjs';
import {commitBooking, loadLiveSchedule} from '../ghl-booking.mjs';
export const BUSINESS='0-r19KGUxshc2l7Z2_8alw',DUMMY='B52nzYD7y32zFGBgrN5S2g';
const hash=s=>createHash('sha256').update(s).digest('hex');
const tag=lead=>'lux-yelp-'+hash(lead).slice(0,24);
const statePrefix='LUX_YELP_STATE_V1:';
const suppressed=(lead,reason)=>({action:'stop',reply:'',lead_id:lead,reason});
function validEvent(e,mode){
 if(!['test','production'].includes(mode)||e.businessId!==BUSINESS||e.userType!=='CONSUMER'||!/^[-_A-Za-z0-9]{1,100}$/.test(e.leadId||'')||typeof e.eventId!=='string'||!e.eventId.trim()||e.eventId.length>200||typeof e.text!=='string'||!e.text.trim()||e.text.length>8000||typeof (e.original||'')!=='string'||(e.original||'').length>8000)throw Error('Invalid Yelp event');
 if(mode==='test'&&e.leadId!==DUMMY)throw Error('Only the owned dummy lead is enabled');
}
export function createWorkflow({api,store,pricing,complete,reviewComplete,draft=draftReply,mode='test',now=()=>new Date().toISOString(),pause=ms=>new Promise(r=>setTimeout(r,ms))}){
 const source=fingerprint(pricing);
 function identityError(check){const error=Error('Lead contact identity mismatch: '+check);error.contactCheck=check;return error;}
 function missingContact(){const error=Error('Lead contact not found yet');error.contactCheck='missing';error.retryable=true;return error;}
 function validateContact(c,lead,expectedId){
  if(!c)throw missingContact();
  if(!c.id||(expectedId&&c.id!==expectedId))throw identityError('id');
  if(c.locationId!==LOCATION)throw identityError('location');
  if(!Array.isArray(c.tags)||!c.tags.includes(tag(lead)))throw identityError('tag');
  return c;
 }
 function logContact(j,error,attempt,retrying){
  console.error(JSON.stringify({source:'yelp-contact',leadId:j.leadId,contactId:j.contactId||'',eventId:j.eventId||'',phase:j.phase||'',check:error.contactCheck||'request',attempt,retrying}));
 }
 async function fetchStoredContact(id){
  try{
   const data=await api('/contacts/'+encodeURIComponent(id));
   const c=data?.contact||(data?.id?data:null);
   if(!c)throw missingContact();
   return c;
  }catch(error){
   if(error.contactCheck)throw error;
   if(/\b404\b/.test(String(error.message||error)))throw missingContact();
   const failed=Error('Lead contact lookup failed');failed.contactCheck='request';failed.retryable=true;throw failed;
  }
 }
 async function loadStoredContact(j){
  if(!j?.contactId)throw identityError('id');
  let last;
  for(let attempt=1;attempt<=3;attempt++){
   try{return validateContact(await fetchStoredContact(j.contactId),j.leadId,j.contactId);}
   catch(error){
    last=error;const retrying=error.retryable===true&&attempt<3;
    logContact(j,error,attempt,retrying);
    if(!retrying)throw error;
    await pause(attempt===1?250:750);
   }
  }
  throw last;
 }
 async function searchContacts(filters){
  const data=await api('/contacts/search','POST',{locationId:LOCATION,page:1,pageLimit:2,filters});
  return data.contacts||[];
 }
 async function conflictingIdentity(lead,field,value){
  if(!value)return false;
  try{return (await searchContacts([{field,operator:'eq',value}])).some(item=>!(item.tags||[]).includes(tag(lead)));}
  catch{return false;}
 }
 async function getContact(lead,profile){
  const found=await searchContacts([{field:'tags',operator:'eq',value:tag(lead)}]);
  if(found.length>1)throw Error('Ambiguous lead contact');
  let c=found[0];
  if(!c){
   const conflicts=[];
   if(await conflictingIdentity(lead,'phone',profile.phone))conflicts.push({field:'phone'});
   if(await conflictingIdentity(lead,'email',profile.email))conflicts.push({field:'email'});
   const tags=[tag(lead),'lux-yelp-ai',...(String(lead).length<=80?['lux-yelp-id-'+lead]:[]),...(lead===DUMMY?['lux-yelp-dummy-test']:[])];
   c=(await api('/contacts/','POST',createContactBody({leadId:lead,locationId:LOCATION,tags,profile:{...profile,conflicts}}))).contact;
   c.identityConflicts=conflicts;
  }
  return validateContact(c,lead);
 }
 async function updateContact(c,lead,profile){
  const conflicts=[];
  if(profile.phone&&formatPhone(c.phone)!==profile.phone&&await conflictingIdentity(lead,'phone',profile.phone))conflicts.push({field:'phone'});
  if(profile.email&&(formatEmail(c.email)||relayEmail(c.email))!==profile.email&&await conflictingIdentity(lead,'email',profile.email))conflicts.push({field:'email'});
  const decision=contactPatch(c,{displayName:profile.displayName,phone:conflicts.some(item=>item.field==='phone')?'':profile.phone,email:conflicts.some(item=>item.field==='email')?'':profile.email},lead);
  if(Object.keys(decision.patch).length){
   try{const updated=await api('/contacts/'+encodeURIComponent(c.id),'PUT',decision.patch);Object.assign(c,updated?.contact||decision.patch);}
   catch(error){console.error('contact update',error instanceof Error?error.message:'failed');}
  }
  c.identityConflicts=[...(c.identityConflicts||[]),...conflicts,...decision.conflicts];
  return decision;
 }
 function rememberIdentity(s,c,seen){
  const placeholder=isPlaceholderContact(c,s.leadId||'');
  s.yelpLeadId=s.leadId;
  s.identity={display:(!placeholder&&textName(c))||seen?.displayName?.display||s.identity?.display||'',firstName:(!placeholder&&textOf(c.firstName))||seen?.displayName?.firstName||s.identity?.firstName||'',lastName:placeholder?(seen?.displayName?.lastName||''):textOf(c.lastName),phone:formatPhone(c.phone)||s.identity?.phone||'',email:formatEmail(c.email)||relayEmail(c.email)||s.identity?.email||''};
  s.identityConflicts=c.identityConflicts||[];
 }
 function textName(c){return [c.firstName,c.lastName].filter(Boolean).join(' ');}
 function textOf(value){return typeof value==='string'?value.trim():'';}
 async function readState(c,lead){
  const notes=(await api(`/contacts/${c.id}/notes`)).notes||[];
  const states=notes.map(n=>{const m=(n.bodyText||n.body||'').match(/LUX_YELP_STATE_V1:([A-Za-z0-9+/=]+)/);return m?JSON.parse(Buffer.from(m[1],'base64').toString()):null;}).filter(Boolean).sort((a,b)=>b.revision-a.revision);
  const s=states[0]||{revision:0,leadId:lead,messages:[],processedEventIds:[]};
  if(s.leadId!==lead||!Array.isArray(s.messages)||!Array.isArray(s.processedEventIds))throw Error('Lead state mismatch');
  if(c.tags.includes('lux-yelp-stop'))s.stopped=true;
  // The pause tag is the durable explicit stop. A stored humanOwned flag or
  // lux-yelp-human tag is an old manual-reply hold and does not survive this read.
  s.paused=c.tags.includes('lux-yelp-paused');s.humanOwned=false;return s;
 }
 async function migrateAccidentalHold(c){
  if(!c?.tags?.includes('lux-yelp-human'))return;
  try{await api(`/contacts/${c.id}/tags`,'DELETE',{tags:['lux-yelp-human']});}catch{/* leftover tag is not a pause */}
  c.tags=c.tags.filter(t=>t!=='lux-yelp-human');
 }
 async function acquireLead(lock,key,eventId){
  if(await store.acquire(lock,key))return true;
  const owner=(await store.get(lock))?.owner;
  if(typeof owner==='string'&&owner.startsWith('agent-job:')&&owner!==key){
   const job=await store.get(owner);
   // A person or a newer customer message may cancel a draft that has not
   // been authorized. A send already in flight is left alone.
   if(job&&job.eventId!==eventId&&job.phase!=='sending'){
    if(['preparing','ready'].includes(job.phase)&&!await store.transition(owner,job.phase,'cancelled'))return false;
    await store.release(lock,owner);
   }
  }
  return store.acquire(lock,key);
 }
 async function save(c,s){s.revision++;await api(`/contacts/${c.id}/notes`,'POST',{title:'Yelp responder — processing state',body:statePrefix+Buffer.from(JSON.stringify(s)).toString('base64')});}
 async function snapshot(j,s,status){const identity=s.identity||{};const name=[identity.firstName,identity.lastName].filter(Boolean).join(' ')||identity.display||'Yelp customer';const label=s.schedule?.booked?'Appointment booked':s.schedule?.phase==='uncertain'?'Booking unconfirmed':s.schedule?.phase==='failed'?'Scheduling failed':s.schedule?.needed?'Needs to schedule':status;await store.snapshot({id:'yelp:'+j.leadId,leadId:j.leadId,yelpLeadId:j.leadId,contactId:j.contactId,customerName:identity.display||name,name,source:j.leadId===DUMMY?'test':'live',email:identity.email||'',phone:identity.phone||'',schedule:s.schedule||null,identityConflicts:s.identityConflicts||[],status:label,updated:now(),messages:s.messages,events:s.processedEventIds.length,pending:!!s.pending});}
 async function listIncoming(lead){return store.listIncoming?await store.listIncoming(lead):[];}
 async function alert(j,s,reason,draft=''){
  const receipt=await store.alert({businessId:BUSINESS,leadId:j.leadId,eventId:j.eventId,contactId:j.contactId,messages:s.messages,reason:reason.slice(0,2000),draft,agentVersion:VERSION,fingerprint:source});
  if(receipt.acknowledged!==true||receipt.conversationId!=='yelp:'+j.leadId||receipt.customerMessagesSent!==0)throw Error('Internal attention receipt mismatch');
  j.attentionDelivered=true;
 }
 const response=j=>j.phase==='ready'?{action:'reply',plan_json:JSON.stringify({job_key:j.key,reply:j.reply,leadId:j.leadId,eventId:j.eventId,version:VERSION}),receipts_json:'[]',contact_id:j.contactId,lead_id:j.leadId,event_id:j.eventId,lock_key:j.key,history_context:'',choices:'No question selection required'}:suppressed(j.leadId,j.phase);
 async function prepare(e){
  validEvent(e,mode);const key='agent-job:'+hash(JSON.stringify([BUSINESS,e.leadId,e.eventId]));
  const existing=await store.get(key);if(existing)return response(existing);
  const eventAt=Number.isFinite(Date.parse(e.at||''))?new Date(e.at).toISOString():'';
  const receivedAt=now();
  const current={...e,receivedAt,...(eventAt?{at:eventAt}:{})};
  await store.acceptIncoming(current);
  const lock='agent-lock:'+e.leadId;
  if(!await acquireLead(lock,key,e.eventId))throw Error('Another reply is already being delivered. Retry this customer message.');
  const j={key,leadId:e.leadId,eventId:e.eventId,phase:'preparing',created:receivedAt,eventAt:eventAt||null,receivedAt,version:VERSION,fingerprint:source};let c,s;
  try{
   const opened=extractVerifiedContact({event:e,messages:[]});
   c=await getContact(e.leadId,{displayName:opened.displayName,phone:opened.phone,email:opened.email});j.contactId=c.id;s=await readState(c,e.leadId);
   if(s.processedEventIds.includes(e.eventId)){
    j.phase='suppressed';await store.set(key,j);await store.release(lock,key);return response(j);
   }
   if(!s.messages.length&&e.original&&e.original!==e.text)s.messages.push({role:'user',content:e.original});
   if(!s.messages.some(m=>m.eventId===e.eventId))s.messages.push({role:'user',content:e.text,eventId:e.eventId,at:eventAt||receivedAt});
   const incoming=await listIncoming(e.leadId);
   if(incoming.some(ev=>isNewerThan(ev,current,s.messages))){
    const seen=extractVerifiedContact({event:e,messages:s.messages,asked:s.contact||{}});
    await updateContact(c,e.leadId,{displayName:seen.displayName,phone:seen.phone,email:seen.email});
    rememberIdentity(s,c,seen);
    if(!s.processedEventIds.includes(e.eventId))s.processedEventIds.push(e.eventId);
    await save(c,s);j.phase='suppressed';await store.set(key,j);await snapshot(j,s,'Ready to reply');await store.release(lock,key);return response(j);
   }
   const folded=foldOlderEvents(s.messages,incoming,current);
   s.messages=folded.messages;
   for(const ev of folded.added)if(!s.processedEventIds.includes(ev.eventId))s.processedEventIds.push(ev.eventId);
   await migrateAccidentalHold(c);
   const rawAttention=await store.attention(e.leadId),released=releaseAccidentalHold(rawAttention,now());
   if(released&&store.saveAttention)await store.saveAttention(e.leadId,released);
   const attention=released||rawAttention;
   if(isExplicitPause(attention))s.paused=true;
   if(s.pending?.agentJob){
    const pendingJob=await store.get(s.pending.agentJob);
    if(!pendingJob||['cancelled','failed','held','sent','suppressed','handoff','stopped'].includes(pendingJob.phase))delete s.pending;
    else if(pendingJob.phase==='sending')throw Error('Another reply is already being delivered. Retry this customer message.');
    else if(pendingJob.eventId!==e.eventId&&['preparing','ready'].includes(pendingJob.phase)&&await store.transition(pendingJob.key,pendingJob.phase,'cancelled'))delete s.pending;
   }
   if(s.stopped||s.paused){
    const seen=extractVerifiedContact({event:e,messages:s.messages,asked:s.contact||{}});
    await updateContact(c,e.leadId,{displayName:seen.displayName,phone:seen.phone,email:seen.email});
    rememberIdentity(s,c,seen);
    if(!s.processedEventIds.includes(e.eventId))s.processedEventIds.push(e.eventId);
    await save(c,s);j.phase='suppressed';await store.set(key,j);await snapshot(j,s,s.stopped?'Opted out':'Bot paused');await store.release(lock,key);return response(j);
   }
   const seen=extractVerifiedContact({event:e,messages:s.messages,asked:s.contact||{}});
   const blocked={phone:!!(seen.phone&&formatPhone(c.phone)!==seen.phone&&await conflictingIdentity(e.leadId,'phone',seen.phone)),email:!!(seen.email&&(formatEmail(c.email)||relayEmail(c.email))!==seen.email&&await conflictingIdentity(e.leadId,'email',seen.email))};
   if(blocked.phone||blocked.email)c.identityConflicts=[...(c.identityConflicts||[]),...(blocked.phone?[{field:'phone'}]:[]),...(blocked.email?[{field:'email'}]:[])];
   const plan=planAppointment({event:e,messages:s.messages,contact:c,memory:s.contact||{},blocked});
   const incomingPhone=blocked.phone||(plan.extracted.phoneSource==='yelp-relay'&&formatPhone(c.phone))?'':plan.extracted.phone;
   const incomingEmail=blocked.email||(plan.extracted.emailSource==='yelp-relay'&&(formatEmail(c.email)||relayEmail(c.email)))?'':plan.extracted.email;
   await updateContact(c,e.leadId,{displayName:plan.extracted.displayName,phone:incomingPhone,email:incomingEmail});
   s.contact=plan.memory;s.yelpLeadId=e.leadId;
   if(plan.appointment){
    const clock=new Date(now());
    const base={messages:s.messages,knownPhone:blocked.phone?'':plan.knownPhone,knownEmail:blocked.email?'':plan.knownEmail,phoneDeclined:!!plan.memory.phoneDeclined,emailDeclined:!!plan.memory.emailDeclined,blockedPhone:blocked.phone,blockedEmail:blocked.email,memory:s.scheduling||{},now:clock};
    let visit=planVisit(base);
    if(visit.needsCalendar){
     try{const context=await loadLiveSchedule(api,clock);visit=planVisit({...base,memory:visit.memory,context});if(context.staffChanges?.length&&visit.schedule)visit.schedule.configuration=context.staffChanges;if(context.mismatches?.length&&visit.schedule)visit.schedule.mismatches=context.mismatches;}
     catch(error){visit=planVisit({...base,memory:visit.memory,context:{error:error instanceof Error?error.message:'Calendar read failed'}});}
    }
    if(visit.commit){
     s.scheduling=visit.memory;s.schedule={...visit.schedule,at:now()};rememberIdentity(s,c,plan.extracted);await snapshot(j,s,'Scheduling');
     const result=await commitBooking({api,store,request:{...visit.commit,leadId:e.leadId,contactId:c.id,mismatches:visit.schedule?.mismatches||[]},now:clock});
     visit=bookingResult(visit,result);
    }
    plan.reply=visit.reply;plan.handoff=visit.handoff;plan.nextActor=visit.nextActor;plan.handoffReason=visit.handoffReason||'';plan.scheduler=true;plan.scheduleBooked=!!visit.schedule?.booked;
    s.scheduling=visit.memory;s.schedule=visit.schedule?{...visit.schedule,at:now()}:null;
   }else s.schedule=s.schedule?.needed?s.schedule:null;
   rememberIdentity(s,c,plan.extracted);
   if(c.identityConflicts?.length&&s.schedule&&!/was not merged|was not replaced/.test(s.schedule.detail||''))s.schedule.detail+=(c.identityConflicts.some(item=>item.kept)?' A different phone or email was not replaced on this customer.':' A different customer record already uses that phone or email, so it was not merged.');
   s.pending={eventId:e.eventId,startedAt:now(),phase:'drafting',agentJob:key};
   await save(c,s);await store.set(key,j);await snapshot(j,s,'Preparing reply');
   const drafted=plan.appointment&&!plan.asksPrice?null:await draft({messages:s.messages.map(({role,content})=>({role,content})),pricing,complete,reviewComplete});
   const result=appointmentDraft(plan,drafted);j.result=result;
   const candidate=result.candidate,approved=result.status==='awaiting_human_review'&&result.attempts.at(-1)?.review?.pass===true;
   if(approved&&candidate.action==='stop'){
    s.stopped=true;await api(`/contacts/${c.id}/tags`,'POST',{tags:['lux-yelp-stop']});j.phase='stopped';
   }else if(!approved||candidate.handoff||candidate.action==='handoff'){
    await alert(j,s,approved?candidate.handoffReason:(result.reason||'Reply could not be verified'),candidate?.reply||'');
    // A handoff answers this turn only. It does not pause the next customer message.
    // The dashboard acknowledgement is the primary handoff receipt. GHL task
    // creation is additional visibility; failure cannot turn a hold into a reply.
    try{const task=await api(`/contacts/${c.id}/tasks`,'POST',{title:(mode==='test'?'[DUMMY TEST] ':'')+'Yelp conversation needs your reply',body:`Lead ${e.leadId}. ${candidate?.handoffReason||result.reason||'Draft needs review'}. Open the Lux Yelp inbox.`,dueDate:now(),completed:false,assignedTo:OWNER});j.taskId=task.task?.id||null;}catch{j.taskError=true;}
    j.phase=approved&&candidate.reply.trim()?'ready':'handoff';
   }else j.phase='ready';
   if(j.phase==='ready'){
    j.reply=candidate.reply;j.obligation=obligationFor({nextActor:candidate.nextActor,handoff:!!candidate.handoff,text:candidate.reply}).obligation;j.nonce=randomUUID();s.pending.phase='awaiting-yelp-send';s.pending.replyHash=hash(j.reply);s.pending.agentJob=key;
   }else{s.processedEventIds.push(e.eventId);delete s.pending;}
   await save(c,s);
   // A manual reply may have cancelled this draft while it was being written.
   if(!await store.completeDraft(key,j)){delete s.pending;await save(c,s);await store.release(lock,key);return suppressed(e.leadId,'Stale draft cancelled');}
   await snapshot(j,s,j.phase==='stopped'?'Opted out':j.attentionDelivered?'Human follow-up':'Ready to reply');
   if(j.phase!=='ready')await store.release(lock,key);return response(j);
  }catch(error){
   const message=String(error?.message||error);
   // A send already in flight must be retried later, not recorded as a failed turn.
   if(/already being delivered/i.test(message)){await store.release(lock,key);throw error;}
   const current=await store.get(key);
   if(current?.phase==='cancelled'){await store.release(lock,key);return suppressed(e.leadId,'Stale draft cancelled');}
   j.phase='failed';j.error=message;
   // A failure answers this turn only. It does not pause the next customer message.
   if(c&&s){try{await alert(j,s,'Automatic reply failed: '+j.error);delete s.pending;await save(c,s);await snapshot(j,s,'Human follow-up');}catch{j.alertFailed=true;}}
   await store.set(key,j);await store.release(lock,key);throw Error('Yelp turn held for internal review');
  }
 }
 async function authorize(key,{inspect=false}={}){
  const j=await store.get(key);if(!j||j.phase!=='ready'||j.fingerprint!==source)return suppressed(j?.leadId||'','Draft is not ready to send');
  if(mode==='test'&&j.leadId!==DUMMY)throw Error('Non-dummy send blocked');
  const c=await loadStoredContact(j),s=await readState(c,j.leadId),q=await store.attention(j.leadId);
  const incoming=await listIncoming(j.leadId);
  const currentEvent=incoming.find(ev=>ev.eventId===j.eventId)||{eventId:j.eventId,at:j.eventAt,receivedAt:j.receivedAt||j.created};
  const unseen=[];
  for(const ev of incoming){
   if(ev.eventId===j.eventId)continue;
   const other=await store.get('agent-job:'+hash(JSON.stringify([BUSINESS,j.leadId,ev.eventId])));
   if(blocksAuthorization(ev,currentEvent,{messages:s.messages,jobs:other?[other]:[]}))unseen.push(ev);
  }
  if(inspect)return {inspectionOnly:true,customerMessagesSent:0,phase:j.phase,contactId:c.id,pending:s.pending||null,stopped:!!s.stopped,humanOwned:!!s.humanOwned,attention: q||null,unhandledEvents:unseen.map(e=>e.eventId),candidate:j.result?.candidate,review:j.result?.attempts?.at(-1)?.review};
  if(unseen.length){
   for(const e of unseen)if(!s.messages.some(m=>m.eventId===e.eventId))s.messages.push({role:'user',content:e.text,eventId:e.eventId,at:e.receivedAt});
   await alert(j,s,'Another customer message arrived while this reply was being prepared. This draft was cancelled. The newer message can still get its own automatic reply.',j.reply);
   await save(c,s);await snapshot(j,s,'Human follow-up');
   j.phase='held';await store.set(key,j);await store.release('agent-lock:'+j.leadId,key);return suppressed(j.leadId,'Stale draft cancelled');
  }
  const olderLate=incoming.filter(ev=>ev.eventId!==j.eventId&&!s.messages.some(m=>m.eventId===ev.eventId)&&!isNewerThan(ev,currentEvent,s.messages));
  if(olderLate.length){
   for(const ev of olderLate){s.messages.push({role:'user',content:ev.text,eventId:ev.eventId,at:ev.at||ev.receivedAt||''});if(!s.processedEventIds.includes(ev.eventId))s.processedEventIds.push(ev.eventId);}
   await save(c,s);
  }
  const claimedThisDraft=q?.status==='claimed'&&q.owner&&q.automationEventId===j.eventId;
  if(s.stopped||s.paused||isExplicitPause(q)||s.processedEventIds.includes(j.eventId)||s.pending?.agentJob!==key||s.pending?.replyHash!==hash(j.reply)||claimedThisDraft){
   j.phase='held';await store.set(key,j);return suppressed(j.leadId,'Send stopped for this turn');
  }
  if(!await store.transition(key,'ready','sending'))return suppressed(j.leadId,'Send already started');
  return {action:'reply',reply:j.reply,lead_id:j.leadId,event_id:j.eventId,job_key:key,agent_version:VERSION};
 }
 async function finish(input){
  const key='agent-job:'+hash(JSON.stringify([BUSINESS,input.leadId,input.eventId])),j=await store.get(key);
  if(!j||j.contactId!==input.contactId||input.reply!==j.reply||!(input.yelpSuccess===true||input.yelpMessageId))throw Error('Yelp send receipt does not match the staged reply');
  if(j.phase==='sent')return {recorded:true,duplicate:true};if(j.phase!=='sending')throw Error('Send was not authorized');
  const c=await loadStoredContact(j),s=await readState(c,j.leadId);
  if(!s.processedEventIds.includes(j.eventId)){
   if(s.pending?.agentJob!==key)throw Error('Pending receipt mismatch');
   s.messages.push({role:'assistant',content:j.reply,at:now(),eventId:'reply:'+j.eventId});s.processedEventIds.push(j.eventId);delete s.pending;
   s.lastYelpReceipt={success:true,eventId:j.eventId,...(input.yelpMessageId?{messageId:input.yelpMessageId}:{}),agentVersion:VERSION};await save(c,s);
  }
  j.phase='sent';j.sentAt=now();await store.set(key,j);await snapshot(j,s,'Replied');
  if(!s.humanOwned&&store.resolvePassiveNotice)await store.resolvePassiveNotice(j.leadId,j.eventId);
  await store.release('agent-lock:'+j.leadId,key);return {recorded:true,version:VERSION};
 }
 return {prepare,authorize,finish};
}
