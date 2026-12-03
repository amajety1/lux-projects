import {createHash,randomUUID} from 'node:crypto';
import {draftReply,VERSION,fingerprint} from './agent.mjs';
import {LOCATION,OWNER} from './ghl-client.mjs';
import {attentionBlocksAutomation} from './attention-gate.mjs';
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
 async function getContact(lead,create=false){
  const d=await api('/contacts/search','POST',{locationId:LOCATION,page:1,pageLimit:2,filters:[{field:'tags',operator:'eq',value:tag(lead)}]});
  if(d.contacts?.length>1)throw Error('Ambiguous lead contact');let c=d.contacts?.[0];
  if(!c&&create)c=(await api('/contacts/','POST',{locationId:LOCATION,firstName:'Yelp inquiry',lastName:lead,source:'Yelp',type:'lead',dnd:true,tags:[tag(lead),'lux-yelp-ai',...(lead===DUMMY?['lux-yelp-dummy-test']:[])]})).contact;
  return validateContact(c,lead);
 }
 async function readState(c,lead){
  const notes=(await api(`/contacts/${c.id}/notes`)).notes||[];
  const states=notes.map(n=>{const m=(n.bodyText||n.body||'').match(/LUX_YELP_STATE_V1:([A-Za-z0-9+/=]+)/);return m?JSON.parse(Buffer.from(m[1],'base64').toString()):null;}).filter(Boolean).sort((a,b)=>b.revision-a.revision);
  const s=states[0]||{revision:0,leadId:lead,messages:[],processedEventIds:[]};
  if(s.leadId!==lead||!Array.isArray(s.messages)||!Array.isArray(s.processedEventIds))throw Error('Lead state mismatch');
  if(c.tags.includes('lux-yelp-stop'))s.stopped=true;if(c.tags.includes('lux-yelp-human'))s.humanOwned=true;return s;
 }
 async function save(c,s){s.revision++;await api(`/contacts/${c.id}/notes`,'POST',{title:'Yelp responder — processing state',body:statePrefix+Buffer.from(JSON.stringify(s)).toString('base64')});}
 async function snapshot(j,s,status){await store.snapshot({id:'yelp:'+j.leadId,leadId:j.leadId,contactId:j.contactId,name:'Yelp inquiry '+j.leadId,source:j.leadId===DUMMY?'test':'live',email:'',phone:'',status,updated:now(),messages:s.messages,events:s.processedEventIds.length,pending:!!s.pending});}
 async function alert(j,s,reason,draft=''){
  const receipt=await store.alert({businessId:BUSINESS,leadId:j.leadId,eventId:j.eventId,contactId:j.contactId,messages:s.messages,reason:reason.slice(0,2000),draft,agentVersion:VERSION,fingerprint:source});
  if(receipt.acknowledged!==true||receipt.conversationId!=='yelp:'+j.leadId||receipt.customerMessagesSent!==0)throw Error('Internal attention receipt mismatch');
  j.attentionDelivered=true;
 }
 const response=j=>j.phase==='ready'?{action:'reply',plan_json:JSON.stringify({job_key:j.key,reply:j.reply,leadId:j.leadId,eventId:j.eventId,version:VERSION}),receipts_json:'[]',contact_id:j.contactId,lead_id:j.leadId,event_id:j.eventId,lock_key:j.key,history_context:'',choices:'No question selection required'}:suppressed(j.leadId,j.phase);
 async function prepare(e){
  validEvent(e,mode);const key='agent-job:'+hash(JSON.stringify([BUSINESS,e.leadId,e.eventId]));
  const existing=await store.get(key);if(existing)return response(existing);
  await store.acceptIncoming({...e,receivedAt:now()});
  const lock='agent-lock:'+e.leadId;if(!await store.acquire(lock,key)){
   // Preserve a newer customer message when an earlier event is still working.
   // Its queue flag also cancels the older draft at the final send check.
   const c=await getContact(e.leadId),s=await readState(c,e.leadId);
   if(!s.messages.some(m=>m.eventId===e.eventId))s.messages.push({role:'user',content:e.text,eventId:e.eventId,at:now()});
   await alert({leadId:e.leadId,eventId:e.eventId,contactId:c.id},s,'A newer customer message arrived while a prior reply was processing. Review both messages before responding.');
   return suppressed(e.leadId,'New message saved for human review');
  }
  const j={key,leadId:e.leadId,eventId:e.eventId,phase:'preparing',created:now(),version:VERSION,fingerprint:source};let c,s;
  try{
   c=await getContact(e.leadId,true);j.contactId=c.id;s=await readState(c,e.leadId);
   if(s.processedEventIds.includes(e.eventId)){
    j.phase='suppressed';await store.set(key,j);await store.release(lock,key);return response(j);
   }
   if(!s.messages.length&&e.original&&e.original!==e.text)s.messages.push({role:'user',content:e.original});
   s.messages.push({role:'user',content:e.text,eventId:e.eventId,at:now()});
   const attention=await store.attention(e.leadId);
   if(s.stopped||s.humanOwned||s.pending||attentionBlocksAutomation(attention)){
    if(!s.stopped)await alert(j,s,'New customer reply on a conversation held for your response. Review the latest message and existing handling history.');
    s.processedEventIds.push(e.eventId);await save(c,s);j.phase='suppressed';await store.set(key,j);await snapshot(j,s,s.stopped?'Opted out':'Human follow-up');await store.release(lock,key);return response(j);
   }
   s.pending={eventId:e.eventId,startedAt:now(),phase:'drafting',agentJob:key};
   await save(c,s);await store.set(key,j);await snapshot(j,s,'Preparing reply');
   const result=await draft({messages:s.messages.map(({role,content})=>({role,content})),pricing,complete,reviewComplete});j.result=result;
   const candidate=result.candidate,approved=result.status==='awaiting_human_review'&&result.attempts.at(-1)?.review?.pass===true;
   if(approved&&candidate.action==='stop'){
    s.stopped=true;await api(`/contacts/${c.id}/tags`,'POST',{tags:['lux-yelp-stop']});j.phase='stopped';
   }else if(!approved||candidate.handoff||candidate.action==='handoff'){
    await alert(j,s,approved?candidate.handoffReason:(result.reason||'Reply could not be verified'),candidate?.reply||'');
    s.humanOwned=true;await api(`/contacts/${c.id}/tags`,'POST',{tags:['lux-yelp-human']});
    // The dashboard acknowledgement is the primary handoff receipt. GHL task
    // creation is additional visibility; failure cannot turn a hold into a reply.
    try{const task=await api(`/contacts/${c.id}/tasks`,'POST',{title:(mode==='test'?'[DUMMY TEST] ':'')+'Yelp conversation needs your reply',body:`Lead ${e.leadId}. ${candidate?.handoffReason||result.reason||'Draft needs review'}. Open the Lux Yelp inbox.`,dueDate:now(),completed:false,assignedTo:OWNER});j.taskId=task.task?.id||null;}catch{j.taskError=true;}
    j.phase=approved&&candidate.reply.trim()?'ready':'handoff';
   }else j.phase='ready';
   if(j.phase==='ready'){
    j.reply=candidate.reply;j.nonce=randomUUID();s.pending.phase='awaiting-yelp-send';s.pending.replyHash=hash(j.reply);s.pending.agentJob=key;
   }else{s.processedEventIds.push(e.eventId);delete s.pending;}
   await save(c,s);await store.set(key,j);await snapshot(j,s,j.phase==='stopped'?'Opted out':j.attentionDelivered?'Human follow-up':'Ready to reply');
   if(j.phase!=='ready')await store.release(lock,key);return response(j);
  }catch(error){
   j.phase='failed';j.error=String(error.message||error);
   // Never manufacture a customer-facing error or release an uncertain send.
   if(c&&s){try{await alert(j,s,'Automation paused: '+j.error);s.humanOwned=true;await api(`/contacts/${c.id}/tags`,'POST',{tags:['lux-yelp-human']});await save(c,s);await snapshot(j,s,'Human follow-up');}catch{j.alertFailed=true;}}
   await store.set(key,j);throw Error('Yelp turn held for internal review');
  }
 }
 async function authorize(key,{inspect=false}={}){
  const j=await store.get(key);if(!j||j.phase!=='ready'||j.fingerprint!==source)return suppressed(j?.leadId||'','Draft is not ready to send');
  if(mode==='test'&&j.leadId!==DUMMY)throw Error('Non-dummy send blocked');
  const c=await loadStoredContact(j),s=await readState(c,j.leadId),q=await store.attention(j.leadId);
  const unseen=await store.unhandledIncoming(j.leadId,j.eventId,s.processedEventIds);
  if(inspect)return {inspectionOnly:true,customerMessagesSent:0,phase:j.phase,contactId:c.id,pending:s.pending||null,stopped:!!s.stopped,humanOwned:!!s.humanOwned,attention: q||null,unhandledEvents:unseen.map(e=>e.eventId),candidate:j.result?.candidate,review:j.result?.attempts?.at(-1)?.review};
  if(unseen.length){
   for(const e of unseen)if(!s.messages.some(m=>m.eventId===e.eventId))s.messages.push({role:'user',content:e.text,eventId:e.eventId,at:e.receivedAt});
   await alert(j,s,'Another customer message arrived while this reply was being prepared. Review the latest messages before responding.',j.reply);
   s.humanOwned=true;await api(`/contacts/${c.id}/tags`,'POST',{tags:['lux-yelp-human']});await save(c,s);await snapshot(j,s,'Human follow-up');
   j.phase='held';await store.set(key,j);return suppressed(j.leadId,'New customer message needs review');
  }
  const lastQueueAction=q?.history?.at(-1);
  const ownUnclaimedAlert=j.attentionDelivered&&q?.automationEventId===j.eventId&&q.status==='open'&&!q.owner&&lastQueueAction?.account==='automation'&&['flagged','automation-alert'].includes(lastQueueAction.action);
  if(s.stopped||s.processedEventIds.includes(j.eventId)||s.pending?.agentJob!==key||s.pending?.replyHash!==hash(j.reply)||(s.humanOwned&&!j.attentionDelivered)||(attentionBlocksAutomation(q)&&!ownUnclaimedAlert)){
   j.phase='held';await store.set(key,j);return suppressed(j.leadId,'Human ownership or stop state changed');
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
  j.phase='sent';j.sentAt=now();await store.set(key,j);await snapshot(j,s,s.humanOwned?'Human follow-up':'Replied');
  if(!s.humanOwned&&store.resolvePassiveNotice)await store.resolvePassiveNotice(j.leadId,j.eventId);
  await store.release('agent-lock:'+j.leadId,key);return {recorded:true,version:VERSION};
 }
 return {prepare,authorize,finish};
}
