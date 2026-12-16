import {saveMessages} from './chat-store';
import {attachmentsOf, mergeThreads} from './chat-messages.mjs';
import {env,waitUntil} from 'cloudflare:workers';
import {createWorkflow,BUSINESS} from './yelp-agent/workflow.mjs';
import {fingerprint} from './yelp-agent/agent.mjs';
import {draftWithNotes} from '../chatbot/draft.mjs';
import {ANSWER_MODEL,openaiComplete} from '../chatbot/openai.mjs';
import {searchLuxWebsite} from '../chatbot/website-search.mjs';
import {pricingNotes} from './pricing-notes';
import {ghlClient} from './yelp-agent/ghl-client.mjs';
import pricing from './yelp-agent/pricing.json';
import {ingestAgentAlert} from './agent-alerts';
import {mergeIncoming} from './yelp-agent/snapshot.mjs';
import {isPassiveInboxNotice} from './yelp-agent/attention-gate.mjs';
import {isNewerThan} from './yelp-agent/turn-order.mjs';
import {resetOwnedTest} from './yelp-agent/owned-test-reset.mjs';
import {authorizeWithRetry} from './yelp-agent/authorize-retry.mjs';
import {saveCustomerIdentity} from './customer-identity';
import {formatEmail, formatPhone, relayEmail} from './customer-contact.mjs';
import {scheduleAgentDelivery} from './follow-up-runtime';
import {saveActivity} from './agent-activity.mjs';
import {sendStaffSms} from './staff-sms.mjs';
import {notifyInbox,projectLead} from './inbox-feed.mjs';
const json=(value:unknown,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'no-store'}});
async function digest(s:string){return new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));}
export async function agentRuntime(req:Request){
 if(req.method!=='POST')return json({error:'Method not allowed'},405);
 const settings=env as unknown as {YELP_AGENT_SECRET:string;YELP_ALERT_SECRET:string;YELP_AGENT_MODE:string;YELP_AGENT_FINGERPRINT:string;GHL_TOKEN:string;OPENAI_API_KEY?:string;OPENAI_MODEL?:string;YELP_STAFF_SMS_TO?:string;YELP_STAFF_SMS_CONTACT_ID?:string;YELP_STAFF_SMS_FROM?:string};
 const answerModel=settings.OPENAI_MODEL||ANSWER_MODEL;
 if(!settings.YELP_AGENT_SECRET||settings.YELP_AGENT_SECRET.length<32)return json({error:'Agent connection is not configured'},503);
 const [a,b]=await Promise.all([digest(req.headers.get('authorization')||''),digest('Bearer '+settings.YELP_AGENT_SECRET)]);let mismatch=0;for(let i=0;i<a.length;i++)mismatch|=a[i]^b[i];if(mismatch)return json({error:'Unauthorized'},401);
 if(!req.headers.get('content-type')?.startsWith('application/json'))return json({error:'JSON required'},415);
 const raw=await req.text();if(raw.length>30000)return json({error:'Payload too large'},413);
 let input:any;try{input=JSON.parse(raw)}catch{return json({error:'Invalid JSON'},400)}
 if(settings.YELP_AGENT_FINGERPRINT!==fingerprint(pricing))return json({error:'Release fingerprint is not enabled'},503);
 const db=env.DB!,started=Date.now();
 const get=async(key:string)=>{const r=await db.prepare('SELECT value FROM cache WHERE key=?').bind(key).first<{value:string}>();return r?JSON.parse(r.value):null;};
 const set=async(key:string,v:any)=>{await db.prepare('INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(key,JSON.stringify(v)).run();};
 const store={get,set,
  async acceptIncoming(e:any){const phone=formatPhone(e.customerPhone||e.phone||e.phoneNumber||e.temporaryPhoneNumber||e.temporary_phone_number);const email=formatEmail(e.customerEmail||e.email)||relayEmail(e.temporaryEmailAddress||e.temporary_email_address);if(e.customerName||phone||email||e.customerProfileUrl)await saveCustomerIdentity({...e,phone,email});const key='agent-incoming:'+e.leadId+':'+e.eventId;const prior=await get(key);const found=attachmentsOf(e);if(!prior){await db.prepare('INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING').bind(key,JSON.stringify({...e,attachments:found})).run();return;}if(found.length&&!attachmentsOf(prior).length)await db.prepare('UPDATE cache SET value=? WHERE key=?').bind(JSON.stringify({...prior,attachments:found}),key).run();},
  async listIncoming(lead:string){const rows=await db.prepare("SELECT value FROM cache WHERE key LIKE ?").bind('agent-incoming:'+lead+':%').all<{value:string}>();return rows.results.map(r=>JSON.parse(r.value)).filter(e=>e.leadId===lead);},
  async unhandledIncoming(lead:string,event:string,processed:string[]){const events=await store.listIncoming(lead);const current=events.find(e=>e.eventId===event)||{eventId:event};return events.filter(e=>e.eventId!==event&&!processed.includes(e.eventId)&&isNewerThan(e,current));},
  async insertAttention(lead:string,item:any){await db.prepare('INSERT INTO attention_queue(id,value,revision) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING').bind('yelp:'+lead,JSON.stringify(item),String(item.revision||1)).run();},
  async acquire(key:string,owner:string){const r=await db.prepare('INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING').bind(key,JSON.stringify({owner,created:new Date().toISOString()})).run();return r.meta.changes>0;},
  async release(key:string,owner:string){await db.prepare("DELETE FROM cache WHERE key=? AND json_extract(value,'$.owner')=?").bind(key,owner).run();},
  // Cache rows with a lead id also update the inbox clock, so a successful conditional write reports more than one change.
  async transition(key:string,from:string,to:string){const r=await db.prepare("UPDATE cache SET value=json_set(value,'$.phase',?) WHERE key=? AND json_extract(value,'$.phase')=?").bind(to,key,from).run();return r.meta.changes>0;},
  async completeDraft(key:string,job:any){const r=await db.prepare("UPDATE cache SET value=? WHERE key=? AND json_extract(value,'$.phase')='preparing'").bind(JSON.stringify(job),key).run();return r.meta.changes>0;},
  async saveAttention(lead:string,item:any){await db.prepare('UPDATE attention_queue SET value=?,revision=? WHERE id=? AND CAST(revision AS INTEGER)=?').bind(JSON.stringify(item),String(item.revision),'yelp:'+lead,Number(item.revision)-1).run();},
  async attention(lead:string){const r=await db.prepare('SELECT value FROM attention_queue WHERE id=?').bind('yelp:'+lead).first<{value:string}>();return r?JSON.parse(r.value):null;},
  async resolvePassiveNotice(lead:string,eventId:string){
   const row=await db.prepare('SELECT value,revision FROM attention_queue WHERE id=?').bind('yelp:'+lead).first<{value:string;revision:number}>();if(!row)return;
   const q=JSON.parse(row.value);if(!isPassiveInboxNotice(q)||q.inboundEventId!==eventId)return;
   const now=new Date().toISOString();q.status='resolved';q.resolution='Automatic Yelp reply confirmed.';q.updated=now;q.revision++;q.history.push({at:now,action:'auto-replied',account:'yelp-sync',eventId});
   // Never overwrite an intervening human edit or a newer incoming message.
   await db.prepare('UPDATE attention_queue SET value=?,revision=? WHERE id=? AND CAST(revision AS INTEGER)=?').bind(JSON.stringify(q),q.revision,q.id,row.revision).run();
  },
  async snapshot(thread:any){const rows=await db.prepare("SELECT value FROM cache WHERE key LIKE ?").bind('agent-incoming:'+thread.leadId+':%').all<{value:string}>();const old=await get('yelp-thread:'+thread.leadId);const merged=mergeIncoming(mergeThreads(old,thread),rows.results.map(r=>JSON.parse(r.value)));await saveMessages(thread.leadId,merged.messages);await set('yelp-thread:'+thread.leadId,merged);},
  async alert(value:any){const r=await ingestAgentAlert(new Request(new URL('/api/agent-alert',req.url),{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+settings.YELP_ALERT_SECRET},body:JSON.stringify(value)}));if(!r.ok)throw Error('Attention delivery failed');return r.json();}
 };
 // Bound all inference calls together so a slow provider produces an internal
 // hold within the five-minute response window instead of an ungrounded reply.
 const transport:typeof fetch=async(url,options)=>{const remaining=170000-(Date.now()-started);if(remaining<=0)throw Error('Inference deadline exceeded');return fetch(url,{...options,signal:AbortSignal.any([...(options?.signal?[options.signal]:[]),AbortSignal.timeout(remaining)])});};
 const apiTransport:typeof fetch=async(url,options)=>{
  if(input.op!=='authorize')return fetch(url,options);
  const remaining=24000-(Date.now()-started);if(remaining<=0)throw Error('Pre-send check timed out');
  return fetch(url,{...options,signal:AbortSignal.any([...(options?.signal?[options.signal]:[]),AbortSignal.timeout(remaining)])});
 };
 const complete=async(messages:unknown)=>{
  const key=settings.OPENAI_API_KEY?.trim();
  const remaining=170000-(Date.now()-started);if(remaining<=0)throw Error('Inference deadline exceeded');
  return openaiComplete({key,model:answerModel,messages,signal:AbortSignal.timeout(remaining),transport});
 };
 const deployment=typeof (env as unknown as {CF_VERSION_METADATA?:{id?:string}}).CF_VERSION_METADATA?.id==='string'?(env as unknown as {CF_VERSION_METADATA?:{id?:string}}).CF_VERSION_METADATA?.id||'':'';
 const api=ghlClient(settings.GHL_TOKEN,apiTransport);
 const onStaffCheck=(job: {phase: string; leadId: string; eventId: string; sentAt?: string; staffQuestion: string})=>{
  waitUntil(sendStaffSms({db,api,job,phone:settings.YELP_STAFF_SMS_TO,contactId:settings.YELP_STAFF_SMS_CONTACT_ID,fromPhone:settings.YELP_STAFF_SMS_FROM}).then(async result=>{
   if(!['accepted','duplicate','ignored'].includes(result.status))console.warn('Staff SMS alert status',result.status,result.alertId||'',result.httpStatus||'');
   if(['accepted','failed','uncertain'].includes(result.status))await notifyInbox(env,[await projectLead(db,job.leadId,'staff-sms')]);
  }).catch(()=>console.error('Could not record the staff SMS alert.')));
 };
 const lookupWebsite=(question:string)=>searchLuxWebsite({key:settings.OPENAI_API_KEY?.trim(),question,transport});
 const draft=({messages,quoteFirst,pendingQuoteCheck,resolveWebsite}: {messages: unknown; quoteFirst?: boolean; pendingQuoteCheck?: string; resolveWebsite?: ReturnType<typeof import('./yelp-agent/website-reply.mjs').createWebsiteReply>})=>draftWithNotes({messages,notes:pricingNotes,complete,fingerprint:fingerprint(pricing),model:answerModel,manualDraft:undefined,quoteFirst,pendingQuoteCheck,resolveWebsite});
 const workflow=createWorkflow({api,store,pricing,mode:settings.YELP_AGENT_MODE||'test',complete,lookupWebsite,draft,activityDeployment:deployment,onStaffCheck,onActivity:async record=>{try{await saveActivity(db, record);}catch(error){console.error('activity', error instanceof Error?error.message:'failed');}}});
 try{
  if(input.op==='prepare'&&!settings.OPENAI_API_KEY?.trim())return json({error:'Answer model is not connected'},503);
  if(input.op==='reset-owned-test')return json(await resetOwnedTest({mode:settings.YELP_AGENT_MODE,leadId:input.leadId,api:ghlClient(settings.GHL_TOKEN),db,store}));
  if(input.op==='prepare')return json(await workflow.prepare(input.event));
  if(input.op==='inspect'&&typeof input.jobKey==='string')return json(await workflow.authorize(input.jobKey,{inspect:true}));
  if(input.op==='authorize'&&typeof input.jobKey==='string')return json(await authorizeWithRetry({workflow,store,key:input.jobKey,onFailure:async(failure:any={})=>{
   const job=await get(input.jobKey);if(job)await set('agent-failure:'+input.jobKey,{...failure,leadId:job.leadId,jobKey:input.jobKey,operation:'authorize'});
  }}));
  if(input.op==='finish'){const result=await workflow.finish(input.receipt);if(result?.recorded&&!result.duplicate){try{await scheduleAgentDelivery(db, input.receipt);}catch(error){console.error('follow-up schedule', error instanceof Error?error.message:'failed');}}return json(result);}
  if(input.op==='status')return json({businessId:BUSINESS,mode:settings.YELP_AGENT_MODE||'test',fingerprint:fingerprint(pricing),model:answerModel,answer:'pricing-notes'});
  return json({error:'Unknown operation'},400);
 }catch(error){
  const detail=error instanceof Error?error.message:'Unknown error';
  console.error('Yelp agent request held',input.op,detail);
  if(input.op==='authorize'&&typeof input.jobKey==='string'){
   const job=await get(input.jobKey);
   if(job)await set('agent-failure:'+input.jobKey,{leadId:job.leadId,jobKey:input.jobKey,operation:'authorize',at:new Date().toISOString(),detail});
  }
  return json({error:'Automatic reply stopped before delivery: '+detail,operation:input.op},409);
 }
}
