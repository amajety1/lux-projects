import {createHash,randomUUID} from 'node:crypto';
import {draftReply,VERSION,fingerprint} from './agent.mjs';
import {LOCATION,OWNER} from './ghl-client.mjs';
import {isExplicitPause,releaseAccidentalHold} from './attention-gate.mjs';
import {blocksAuthorization,foldOlderEvents,isNewerThan} from './turn-order.mjs';
import {obligationFor} from '../yelp-follow-up.mjs';
import {asksPrice, contactPatch, createContactBody, extractVerifiedContact, formatEmail, formatPhone, isPlaceholderContact, relayEmail} from '../customer-contact.mjs';
import {commitBooking, loadBookingSchedule} from '../ghl-booking.mjs';
import {readAvailability} from '../availability.mjs';
import {linkDecision} from '../contact-link.mjs';
import {migrateVerified} from '../conversation-understanding.mjs';
import {handleCustomerTurn} from './customer-turn.mjs';
import {createWebsiteReply} from './website-reply.mjs';
import {attachmentsOf, customerPhotoMessage} from '../chat-messages.mjs';
import {createActivity, recordGhlCall} from '../agent-activity.mjs';
import {cleanStaffQuestion} from '../staff-question.mjs';
export const BUSINESS='0-r19KGUxshc2l7Z2_8alw',DUMMY='B52nzYD7y32zFGBgrN5S2g';
const hash=s=>createHash('sha256').update(s).digest('hex');
const tag=lead=>'lux-yelp-'+hash(lead).slice(0,24);
const statePrefix='LUX_YELP_STATE_V1:';
const suppressed=(lead,reason)=>({action:'stop',reply:'',lead_id:lead,reason});
function validEvent(e,mode){
 const text=typeof e.text==='string'?e.text:'';
 if(!['test','production'].includes(mode)||e.businessId!==BUSINESS||e.userType!=='CONSUMER'||!/^[-_A-Za-z0-9]{1,100}$/.test(e.leadId||'')||typeof e.eventId!=='string'||!e.eventId.trim()||e.eventId.length>200||(typeof e.text!=='string'&&!attachmentsOf(e).length)||(!text.trim()&&!attachmentsOf(e).length)||text.length>8000||typeof (e.original||'')!=='string'||(e.original||'').length>8000)throw Error('Invalid Yelp event');
 if(mode==='test'&&e.leadId!==DUMMY)throw Error('Only the owned dummy lead is enabled');
}
function rememberedMessage(event, at){
 const content=typeof event.text==='string'?event.text:'';
 const {attachments, photoMissing}=customerPhotoMessage({...event, content, text: content});
 const message={role:'user', content, eventId:event.eventId, at, attachments};
 if(photoMissing)message.photoMissing=true;
 return message;
}
function modelView(messages){
 return (messages||[]).map(message=>({role:message.role, content:message.content||'', ...(message.attachments?.length?{attachments:message.attachments}:{}), ...(message.photoMissing?{photoMissing:true}:{})}));
}
export function createWorkflow({api:rawApi,store,pricing,complete,reviewComplete,draft=draftReply,mode='test',now=()=>new Date().toISOString(),pause=ms=>new Promise(r=>setTimeout(r,ms)),onActivity,onStaffCheck,lookupWebsite,callSource,activityScope,activityDeployment,holdBooking=false,beforeCommit,afterCommit}={}){
 const source=fingerprint(pricing);
 let activity=null;
 const api=(path,method,body)=>recordGhlCall(rawApi,activity,path,method,body,callSource);
 async function publishActivity(){
  const record=activity?.export();
  activity=null;
  if(!record||typeof onActivity!=='function')return;
  try{await onActivity(record);}catch(error){console.error('activity', error instanceof Error?error.message:'failed');}
 }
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
 async function searchContacts(filters,pageLimit=5){
  const data=await api('/contacts/search','POST',{locationId:LOCATION,page:1,pageLimit,filters});
  return data.contacts||[];
 }
 function leadTags(lead){return [tag(lead),'lux-yelp-ai',...(String(lead).length<=80?['lux-yelp-id-'+lead]:[]),...(lead===DUMMY?['lux-yelp-dummy-test']:[])];}
 async function ensureLeadTag(c,lead){
  const missing=leadTags(lead).filter(item=>!(c.tags||[]).includes(item));
  if(!missing.length)return c;
  await api(`/contacts/${encodeURIComponent(c.id)}/tags`,'POST',{tags:missing});
  c.tags=[...(c.tags||[]),...missing];
  return c;
 }
 function duplicateContact(error){
  const message=`${error?.ghlMessage||''} ${error?.message||''}`;
  return (error?.status===400||error?.status===422)&&/duplicat|already exists/i.test(message);
 }
 function rememberedConflict(decision,extra){
  const noted=decision?.noted;
  const rows=[];
  if(noted?.reason)rows.push({field:'contact',reason:noted.reason,phoneContactId:noted.phoneContactId||'',emailContactId:noted.emailContactId||'',otherContactId:noted.otherId||''});
  if(extra)rows.push(extra);
  return rows;
 }
 async function insertContact(lead,displayName,profile){
  const bodyFor=next=>createContactBody({leadId:lead,locationId:LOCATION,tags:leadTags(lead),profile:{displayName,phone:next.phone||'',email:next.email||'',conflicts:next.conflicts||[]}});
  try{return (await api('/contacts/','POST',bodyFor(profile))).contact;}
  catch(error){
   if(!duplicateContact(error)||(!profile.phone&&!profile.email))throw error;
   const created=(await api('/contacts/','POST',bodyFor({phone:'',email:'',conflicts:[{field:'phone'},{field:'email'}]}))).contact;
   created.duplicateRestriction=true;
   return created;
  }
 }
 async function createShell(lead,displayName){
  const created=await insertContact(lead,displayName?.display?displayName:{display:'',firstName:'',lastName:''},{phone:'',email:'',conflicts:[]});
  return validateContact(created,lead);
 }
 async function linkConversationContact(lead,request){
  const phone=request.verified?.phone||'',email=request.verified?.email||'';
  const owner='contact-link:'+randomUUID(),keys=['contact-link:'+lead,phone&&'contact-link:phone:'+phone,email&&'contact-link:email:'+email].filter(Boolean),held=[];
  for(const key of keys){if(!await store.acquire(key,owner)){for(const item of held)await store.release(item,owner);const error=Error('Contact linking is already in progress.');error.retryable=true;throw error;}held.push(key);}
  try{
   const found=await searchContacts([{field:'tags',operator:'eq',value:tag(lead)}]);
   if(found.length>1)throw Error('Ambiguous lead contact');
   const phoneHits=phone?await searchContacts([{field:'phone',operator:'eq',value:phone}]):[];
   const emailHits=email?await searchContacts([{field:'email',operator:'eq',value:email}]):[];
   const current=found[0]||null;
   const placeholder=!!(current&&!formatPhone(current.phone)&&!formatEmail(current.email)&&!relayEmail(current.email));
   const decision=linkDecision({tagged:current?[current]:[],phoneHits,emailHits,placeholder});
   if(decision.action==='conflict')throw Error('Ambiguous lead contact');
   const displayName=request.displayName?.display?request.displayName:{display:'',firstName:'',lastName:''};
   const skipPhone=!!decision.withheld?.phone,skipEmail=!!decision.withheld?.email;
   const usablePhone=skipPhone?'':phone,usableEmail=skipEmail?'':email;
   if(decision.action==='create'||decision.action==='conflict-create'){
    const created=await insertContact(lead,displayName,{phone:usablePhone,email:usableEmail,conflicts:[...(skipPhone?[{field:'phone'}]:[]),...(skipEmail?[{field:'email'}]:[])]});
    created.identityConflicts=rememberedConflict(decision,created.duplicateRestriction?{field:'contact',reason:'GoHighLevel rejected the phone or email as a duplicate. Nothing was merged.'}:null);
    return {contact:validateContact(created,lead),conflict:null,noted:decision.noted||null};
   }
   const chosen=[...found,...phoneHits,...emailHits].find(item=>item.id===decision.contactId)||current;
   if(!chosen?.id)throw Error('Lead contact not found yet');
   const contact=await ensureLeadTag(chosen,lead);
   if(decision.action==='adopt'&&decision.previousId&&decision.previousId!==contact.id){try{await api(`/contacts/${encodeURIComponent(decision.previousId)}/tags`,'DELETE',{tags:[tag(lead)]});}catch{/* a remaining second tag is reported on the next turn */}}
   const patch=contactPatch(contact,{displayName,phone:usablePhone,email:usableEmail},lead,{replacePhone:!!(request.replacePhone&&formatPhone(contact.phone)&&formatPhone(contact.phone)===request.previousPhone),replaceEmail:!!(request.replaceEmail&&(formatEmail(contact.email)||relayEmail(contact.email))===request.previousEmail)});
   if(Object.keys(patch.patch).length){
    try{const updated=await api('/contacts/'+encodeURIComponent(contact.id),'PUT',patch.patch);Object.assign(contact,updated?.contact||patch.patch);}
    catch(error){if(!duplicateContact(error))throw error;contact.duplicateRestriction=true;}
   }
   contact.identityConflicts=[...rememberedConflict(decision,contact.duplicateRestriction?{field:'contact',reason:'GoHighLevel rejected a phone or email change as a duplicate. The saved contact was left unchanged.'}:null),...patch.conflicts.map(item=>({field:item.field}))];
   return {contact:validateContact(contact,lead),conflict:null,noted:decision.noted||null};
  }finally{for(const key of held)await store.release(key,owner);}
 }
 function rememberIdentity(s,c){
  if(!c){
   s.yelpLeadId=s.leadId;
   s.identity=s.identity||{display:s.verified?.name?.display||'',firstName:s.verified?.name?.firstName||'',lastName:s.verified?.name?.lastName||'',phone:s.verified?.phone||'',email:s.verified?.email||''};
   s.identityConflicts=s.identityConflicts||[];
   return;
  }
  const placeholder=isPlaceholderContact(c,s.leadId||'');
  s.yelpLeadId=s.leadId;
  s.identity={display:(!placeholder&&textName(c))||s.verified?.name?.display||s.identity?.display||'',firstName:(!placeholder&&textOf(c.firstName))||s.verified?.name?.firstName||s.identity?.firstName||'',lastName:placeholder?(s.verified?.name?.lastName||''):textOf(c.lastName),phone:formatPhone(c.phone)||s.verified?.phone||s.identity?.phone||'',email:formatEmail(c.email)||relayEmail(c.email)||s.verified?.email||s.identity?.email||''};
  s.identityConflicts=c.identityConflicts||[];
 }
 function textName(c){return [c.firstName,c.lastName].filter(Boolean).join(' ');}
 function textOf(value){return typeof value==='string'?value.trim():'';}
 async function readState(c,lead){
  const notes=(await api(`/contacts/${c.id}/notes`)).notes||[];
  const states=notes.map(n=>{const m=(n.bodyText||n.body||'').match(/LUX_YELP_STATE_V1:([A-Za-z0-9+/=]+)/);return m?JSON.parse(Buffer.from(m[1],'base64').toString()):null;}).filter(item=>item&&item.leadId===lead).sort((a,b)=>b.revision-a.revision);
  const s=states[0]||{revision:0,leadId:lead,messages:[],processedEventIds:[]};
  if(!Array.isArray(s.messages)||!Array.isArray(s.processedEventIds))throw Error('Lead state mismatch');
  s.verified=migrateVerified(s);
  if(c.tags.includes('lux-yelp-stop'))s.stopped=true;
  // The pause tag is the durable explicit stop. A stored humanOwned flag or
  // lux-yelp-human tag is an old manual-reply hold and does not survive this read.
  s.paused=c.tags.includes('lux-yelp-paused');s.humanOwned=false;return s;
 }
 async function readCached(lead){
  const cached=await store.get('lead-state:'+lead);
  if(!cached||cached.leadId!==lead||!Array.isArray(cached.messages)||!Array.isArray(cached.processedEventIds))return null;
  cached.verified=migrateVerified(cached);
  return cached;
 }
 async function openLead(lead,c){
  const cached=await readCached(lead);
  const noted=c?await readState(c,lead):null;
  const chosen=cached&&(!noted||(cached.revision||0)>=(noted.revision||0))?cached:(noted||{revision:0,leadId:lead,messages:[],processedEventIds:[],verified:migrateVerified(null)});
  if(c?.tags?.includes('lux-yelp-stop'))chosen.stopped=true;
  chosen.paused=!!c?.tags?.includes('lux-yelp-paused');
  chosen.humanOwned=false;
  return chosen;
 }
 async function loadJob(j){
  if(!j.contactId){
   const s=await readCached(j.leadId);
   if(!s)throw Error('Lead state mismatch');
   return {c:null,s};
  }
  const c=await loadStoredContact(j);
  return {c,s:await openLead(j.leadId,c)};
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
 async function save(c,s,options={}){s.revision++;await store.set('lead-state:'+s.leadId,structuredClone(s));if(options.contact!==false&&c?.id)await api(`/contacts/${c.id}/notes`,'POST',{title:'Yelp responder — processing state',body:statePrefix+Buffer.from(JSON.stringify(s)).toString('base64')});}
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
  activity=createActivity({scope:activityScope||('lead:'+e.leadId),eventId:'reply:'+e.eventId,agentVersion:VERSION,at:now(),deployment:activityDeployment||''});
  try{
  const existing=await store.get(key);if(existing){activity.early('prepare','This event already had a job. The turn was not run again.');return response(existing);}
  const eventAt=Number.isFinite(Date.parse(e.at||''))?new Date(e.at).toISOString():'';
  const receivedAt=now();
  const current={...e,receivedAt,...(eventAt?{at:eventAt}:{})};
  await store.acceptIncoming(current);
  const lock='agent-lock:'+e.leadId;
  if(!await acquireLead(lock,key,e.eventId))throw Error('Another reply is already being delivered. Retry this customer message.');
  const j={key,leadId:e.leadId,eventId:e.eventId,phase:'preparing',created:receivedAt,eventAt:eventAt||null,receivedAt,version:VERSION,fingerprint:source};let c,s;
  try{
   const opened=extractVerifiedContact({event:e,messages:[]});
   const eventFacts={displayName:opened.displayName,phone:opened.phoneSource==='yelp-relay'?'':opened.phone,email:opened.emailSource==='yelp-relay'?'':opened.email};
   const tagged=await searchContacts([{field:'tags',operator:'eq',value:tag(e.leadId)}]);
   if(tagged.length>1)throw Error('Ambiguous lead contact');
   c=tagged[0]||null;s=await openLead(e.leadId,c);if(c)j.contactId=c.id;
   if(s.processedEventIds.includes(e.eventId)){
    activity.early('prepare','This event was already handled. No new appointment request was attempted.');
    j.phase='suppressed';await store.set(key,j);await store.release(lock,key);return response(j);
   }
   if(!s.messages.length&&e.original&&e.original!==e.text)s.messages.push({role:'user',content:e.original});
   const remembered=rememberedMessage(e, eventAt||receivedAt);
   const existing=s.messages.find(m=>m.eventId===e.eventId);
   if(!existing)s.messages.push(remembered);
   else if(!existing.attachments?.length&&remembered.attachments.length){existing.attachments=remembered.attachments;delete existing.photoMissing;}
   const incoming=await listIncoming(e.leadId);
   if(incoming.some(ev=>isNewerThan(ev,current,s.messages))){
    if(!c){c=await createShell(e.leadId,eventFacts.displayName);j.contactId=c.id;}
    rememberIdentity(s,c);
    if(!s.processedEventIds.includes(e.eventId))s.processedEventIds.push(e.eventId);
    activity.early('prepare','A newer customer message arrived. This turn stopped before an appointment request.');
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
    if(!c){c=await createShell(e.leadId,eventFacts.displayName);j.contactId=c.id;}
    rememberIdentity(s,c);
    if(!s.processedEventIds.includes(e.eventId))s.processedEventIds.push(e.eventId);
    activity.early('prepare',s.stopped?'The conversation is stopped. No appointment request was attempted.':'The bot is paused. No appointment request was attempted.');
    await save(c,s);j.phase='suppressed';await store.set(key,j);await snapshot(j,s,s.stopped?'Opted out':'Bot paused');await store.release(lock,key);return response(j);
   }
   const resolveWebsite=createWebsiteReply({lookupWebsite,complete,activity,pendingQuoteCheck:s.verified.pendingQuoteCheck});
   const turn=await handleCustomerTurn({complete,draft,pricing,reviewComplete,resolveWebsite,messages:modelView(s.messages),verified:s.verified,now:new Date(now()),eventFacts,wantsPrice:asksPrice(e.text||''),activity,resolveContact:async request=>{const linked=await linkConversationContact(e.leadId,request);c=linked.contact;j.contactId=c.id;return linked;},loadSchedule:request=>loadBookingSchedule(api,{...(request||{}),now:new Date(now())}),loadAvailability:request=>readAvailability({api,query:request.query,now:request.now,saved:request.saved,savedService:request.savedService}),commit:async request=>{if(beforeCommit)await beforeCommit(request);const result=await commitBooking({api,store,request:{...request,leadId:e.leadId,contactId:c.id,holdUntilApproved:holdBooking===true},now:new Date(now())});return afterCommit?afterCommit(result,api):result;}});
   c=turn.contact||c;j.availabilityOnly=!!turn.availabilityOnly;if(!c&&!j.availabilityOnly)throw Error('Lead contact not found yet');j.contactId=c?.id||'';s.verified=turn.verified||s.verified;
   s.contact={phoneDeclined:!!s.verified.phoneRefused,emailDeclined:!!s.verified.emailRefused,askedPhone:!!(s.verified.phone||s.verified.phoneRefused),askedEmail:!!(s.verified.email||s.verified.emailRefused)};
   s.scheduling={service:s.verified.service||'',preference:s.verified.preference||null,offers:s.verified.offers||[],specialConfirmed:!!s.verified.specialConfirmed};
   if(turn.schedule&&!(s.schedule?.booked&&s.schedule.appointment?.id&&!turn.schedule.booked))s.schedule={...turn.schedule,at:now()};
   rememberIdentity(s,c);
   if(c?.identityConflicts?.some(item=>item.field==='phone'||item.field==='email')&&s.schedule&&!/was not replaced|Nothing was merged/.test(s.schedule.detail||''))s.schedule.detail+=' A different phone or email was not replaced on this customer.';
   s.pending={eventId:e.eventId,startedAt:now(),phase:'drafting',agentJob:key};
   await save(c,s,{contact:!j.availabilityOnly});await store.set(key,j);await snapshot(j,s,'Preparing reply');
   const pendingQuoteCheck=turn.quoteFirst?s.verified.pendingQuoteCheck:'';
   const result=turn.useDraft?await draft({messages:modelView(s.messages),pricing,complete,reviewComplete,quoteFirst:turn.quoteFirst,pendingQuoteCheck,resolveWebsite}):turn.result;j.result=result;
   const candidate=result.candidate,approved=result.status==='awaiting_human_review'&&result.attempts.at(-1)?.review?.pass===true;
   if(approved&&candidate.action==='stop'){
    s.stopped=true;await api(`/contacts/${c.id}/tags`,'POST',{tags:['lux-yelp-stop']});j.phase='stopped';
   }else if(!approved||candidate.handoff||candidate.action==='handoff'){
    await alert(j,s,approved?candidate.handoffReason:(result.reason||'Reply could not be verified'),candidate?.reply||'');
    // A handoff answers this turn only. It does not pause the next customer message.
    // The dashboard acknowledgement is the primary handoff receipt. GHL task
    // creation is additional visibility; failure cannot turn a hold into a reply.
    if(c?.id&&!j.availabilityOnly){try{const task=await api(`/contacts/${c.id}/tasks`,'POST',{title:(mode==='test'?'[DUMMY TEST] ':'')+'Yelp conversation needs your reply',body:`Lead ${e.leadId}. ${candidate?.handoffReason||result.reason||'Draft needs review'}. Open the Lux Yelp inbox.`,dueDate:now(),completed:false,assignedTo:OWNER});j.taskId=task.task?.id||null;}catch{j.taskError=true;}}
    j.phase=approved&&candidate.reply.trim()?'ready':'handoff';
   }else j.phase='ready';
   if(j.phase==='ready'){
    j.reply=candidate.reply;
    j.staffQuestion=cleanStaffQuestion(candidate.staffQuestion);
    if(pendingQuoteCheck&&j.staffQuestion.toLowerCase()===pendingQuoteCheck.toLowerCase())j.staffQuestion='';
    j.staffQuoteCheck=!!(turn.quoteFirst&&turn.asksPrice&&!pendingQuoteCheck&&j.staffQuestion);
    j.obligation=obligationFor({nextActor:j.staffQuestion||pendingQuoteCheck?'lux':candidate.nextActor,handoff:!!candidate.handoff,text:candidate.reply}).obligation;
    j.nonce=randomUUID();s.pending.phase='awaiting-yelp-send';s.pending.replyHash=hash(j.reply);s.pending.agentJob=key;
   }else{s.processedEventIds.push(e.eventId);delete s.pending;}
   await save(c,s,{contact:!j.availabilityOnly});
   // A manual reply may have cancelled this draft while it was being written.
   if(!await store.completeDraft(key,j)){activity.early('prepare','The draft was cancelled before delivery. No further appointment request was attempted.');delete s.pending;await save(c,s,{contact:!j.availabilityOnly});await store.release(lock,key);return suppressed(e.leadId,'Stale draft cancelled');}
   await snapshot(j,s,j.phase==='stopped'?'Opted out':j.attentionDelivered?'Human follow-up':'Ready to reply');
   if(j.phase!=='ready')await store.release(lock,key);return response(j);
  }catch(error){
   const message=String(error?.message||error);
   // A send already in flight must be retried later, not recorded as a failed turn.
   if(/already being delivered/i.test(message)){activity?.caught('prepare', error);await store.release(lock,key);throw error;}
   const currentJob=await store.get(key);
   if(currentJob?.phase==='cancelled'){activity?.early('prepare','The draft was cancelled before delivery. No further appointment request was attempted.');await store.release(lock,key);return suppressed(e.leadId,'Stale draft cancelled');}
   activity?.caught('prepare', error);
   j.phase='failed';j.error=message;
   // A failure answers this turn only. It does not pause the next customer message.
   if(c&&s){try{await alert(j,s,'Automatic reply failed: '+j.error);delete s.pending;await save(c,s);await snapshot(j,s,'Human follow-up');}catch{j.alertFailed=true;}}
   await store.set(key,j);await store.release(lock,key);throw Error('Yelp turn held for internal review');
  }
  }catch(error){activity?.caught('prepare', error);throw error;}
  finally{await publishActivity();}
 }
 async function authorize(key,{inspect=false}={}){
  const j=await store.get(key);if(!j||j.phase!=='ready'||j.fingerprint!==source)return suppressed(j?.leadId||'','Draft is not ready to send');
  if(mode==='test'&&j.leadId!==DUMMY)throw Error('Non-dummy send blocked');
  const {c,s}=await loadJob(j),q=await store.attention(j.leadId);
  const incoming=await listIncoming(j.leadId);
  const currentEvent=incoming.find(ev=>ev.eventId===j.eventId)||{eventId:j.eventId,at:j.eventAt,receivedAt:j.receivedAt||j.created};
  const unseen=[];
  for(const ev of incoming){
   if(ev.eventId===j.eventId)continue;
   const other=await store.get('agent-job:'+hash(JSON.stringify([BUSINESS,j.leadId,ev.eventId])));
   if(blocksAuthorization(ev,currentEvent,{messages:s.messages,jobs:other?[other]:[]}))unseen.push(ev);
  }
  if(inspect)return {inspectionOnly:true,customerMessagesSent:0,phase:j.phase,contactId:c?.id||'',pending:s.pending||null,stopped:!!s.stopped,humanOwned:!!s.humanOwned,attention: q||null,unhandledEvents:unseen.map(e=>e.eventId),candidate:j.result?.candidate,review:j.result?.attempts?.at(-1)?.review};
  if(unseen.length){
   for(const e of unseen)if(!s.messages.some(m=>m.eventId===e.eventId))s.messages.push(rememberedMessage(e, e.receivedAt));
   await alert(j,s,'Another customer message arrived while this reply was being prepared. This draft was cancelled. The newer message can still get its own automatic reply.',j.reply);
   await save(c,s,{contact:!j.availabilityOnly});await snapshot(j,s,'Human follow-up');
   j.phase='held';await store.set(key,j);await store.release('agent-lock:'+j.leadId,key);return suppressed(j.leadId,'Stale draft cancelled');
  }
  const olderLate=incoming.filter(ev=>ev.eventId!==j.eventId&&!s.messages.some(m=>m.eventId===ev.eventId)&&!isNewerThan(ev,currentEvent,s.messages));
  if(olderLate.length){
   for(const ev of olderLate){s.messages.push(rememberedMessage(ev, ev.at||ev.receivedAt||''));if(!s.processedEventIds.includes(ev.eventId))s.processedEventIds.push(ev.eventId);}
   await save(c,s,{contact:!j.availabilityOnly});
  }
  const claimedThisDraft=q?.status==='claimed'&&q.owner&&q.automationEventId===j.eventId;
  if(s.stopped||s.paused||isExplicitPause(q)||s.processedEventIds.includes(j.eventId)||s.pending?.agentJob!==key||s.pending?.replyHash!==hash(j.reply)||claimedThisDraft){
   j.phase='held';await store.set(key,j);return suppressed(j.leadId,'Send stopped for this turn');
  }
  if(!await store.transition(key,'ready','sending'))return suppressed(j.leadId,'Send already started');
  return {action:'reply',reply:j.reply,lead_id:j.leadId,event_id:j.eventId,job_key:key,agent_version:VERSION};
 }
 function notifyStaff(j){
  if(mode!=='production'||j.leadId===DUMMY||!j.staffQuestion||!onStaffCheck)return;
  try{onStaffCheck(j);}catch{console.error('Could not start the staff SMS alert.');}
 }
 async function finish(input){
  const key='agent-job:'+hash(JSON.stringify([BUSINESS,input.leadId,input.eventId])),j=await store.get(key);
  if(!j||String(j.contactId||'')!==String(input.contactId||'')||input.reply!==j.reply||!(input.yelpSuccess===true||input.yelpMessageId))throw Error('Yelp send receipt does not match the staged reply');
  if(j.phase==='sent'){notifyStaff(j);return {recorded:true,duplicate:true};}if(j.phase!=='sending')throw Error('Send was not authorized');
  const {c,s}=await loadJob(j);
  if(!s.processedEventIds.includes(j.eventId)){
   if(s.pending?.agentJob!==key)throw Error('Pending receipt mismatch');
   s.messages.push({role:'assistant',content:j.reply,at:now(),eventId:'reply:'+j.eventId});s.processedEventIds.push(j.eventId);delete s.pending;
   if(j.staffQuoteCheck)s.verified.pendingQuoteCheck=j.staffQuestion;
   s.lastYelpReceipt={success:true,eventId:j.eventId,...(input.yelpMessageId?{messageId:input.yelpMessageId}:{}),agentVersion:VERSION};await save(c,s,{contact:!j.availabilityOnly});
  }
  j.phase='sent';j.sentAt=now();await store.set(key,j);await snapshot(j,s,'Replied');
  if(!s.humanOwned&&store.resolvePassiveNotice)await store.resolvePassiveNotice(j.leadId,j.eventId);
  await store.release('agent-lock:'+j.leadId,key);
  notifyStaff(j);
  return {recorded:true,version:VERSION};
 }
 return {prepare,authorize,finish};
}
