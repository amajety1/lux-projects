import {messageWrites,saveMessages} from './chat-store';
import {attachmentsOf,cleanMessage,customerPhotoMessage} from './chat-messages.mjs';
import {env} from 'cloudflare:workers';
import {BUSINESS,DUMMY,hash} from './yelp-reply-policy.mjs';
import {newAttention} from './attention-policy.mjs';
import {isAuthorizedReplyEcho} from './yelp-agent/attention-gate.mjs';
import {saveCustomerIdentity} from './customer-identity';
import {formatEmail, formatPhone, relayEmail} from './customer-contact.mjs';
import {cancelLeadFollowUps, reconcileFollowUpEcho, scheduleYelpHuman} from './follow-up-runtime';
const json=(v:unknown,status=200)=>Response.json(v,{status,headers:{'Cache-Control':'no-store'}});
export async function yelpInbound(req:Request){
 if(req.method!=='POST'||!req.headers.get('content-type')?.startsWith('application/json'))return json({error:'JSON POST required'},405);
 const secret=(env as unknown as {YELP_AGENT_SECRET?:string}).YELP_AGENT_SECRET;
 if(!secret||secret.length<32||hash(req.headers.get('authorization')||'')!==hash('Bearer '+secret))return json({error:'Unauthorized'},401);
 try{
  const raw=await req.text();if(raw.length>200000)return json({error:'Too large'},413);const v=JSON.parse(raw),valid=(s:any,n:number)=>typeof s==='string'&&s.trim()&&s.length<=n;
  if(v.businessId!==BUSINESS||!valid(v.leadId,100)||!/^[-_A-Za-z0-9]+$/.test(v.leadId))return json({error:'Invalid Yelp lead'},400);
  // Authenticated history repair adds saved records only; it never triggers replies or changes ownership.
  if(v.kind==='history'){if(!Array.isArray(v.messages)||v.messages.length>500||v.messages.some((m:any)=>!cleanMessage(m)))return json({error:'Invalid history'},400);await saveMessages(v.leadId,v.messages);return json({recorded:true,customerMessagesSent:0});}
  // Identity updates never add messages, trigger the agent, or change review ownership.
  if(v.kind==='identity'){const phone=formatPhone(v.customerPhone||v.phone||v.temporaryPhoneNumber||v.temporary_phone_number),email=formatEmail(v.customerEmail||v.email)||relayEmail(v.temporaryEmailAddress||v.temporary_email_address);return await saveCustomerIdentity({...v,phone,email})?json({recorded:true,customerMessagesSent:0}):json({error:'Customer name required'},400);}
  if(v.businessId!==BUSINESS||!valid(v.leadId,100)||!/^[-_A-Za-z0-9]+$/.test(v.leadId)||!valid(v.eventId,200)||!['user','assistant'].includes(v.role)||(!valid(v.text,8000)&&!attachmentsOf(v).length)||(v.at!=null&&(!valid(v.at,40)||!Number.isFinite(Date.parse(v.at)))))return json({error:'Invalid Yelp event'},400);
  const phone=formatPhone(v.customerPhone||v.phone||v.phoneNumber||v.temporaryPhoneNumber||v.temporary_phone_number),email=formatEmail(v.customerEmail||v.email)||relayEmail(v.temporaryEmailAddress||v.temporary_email_address);if(v.customerName||phone||email||v.customerProfileUrl)await saveCustomerIdentity({...v,phone,email});
  const db=env.DB!,key='yelp-inbound:'+hash(JSON.stringify([v.leadId,v.eventId]));
  if(await db.prepare('SELECT key FROM cache WHERE key=?').bind(key).first())return json({recorded:true,duplicate:true});
  const cacheKey='yelp-thread:'+v.leadId,row=await db.prepare('SELECT value FROM cache WHERE key=?').bind(cacheKey).first<{value:string}>();
  let c=row?JSON.parse(row.value):null;
  if(!c){try{const {loadLeadConversation}=await import('./inbox-feed.mjs');c=await loadLeadConversation(db,v.leadId);}catch(error){if(!/no such table/i.test(String((error as Error)?.message||error)))throw error;}}
  const now=new Date().toISOString(),photo=customerPhotoMessage({...v,content:typeof v.text==='string'?v.text:''}),message={role:v.role,content:typeof v.text==='string'?v.text:'',attachments:photo.attachments,eventId:v.eventId,receivedAt:now,...(v.at?{at:new Date(v.at).toISOString()}:{}),...(photo.photoMissing?{photoMissing:true}:{})};
  c=c||{id:'yelp:'+v.leadId,leadId:v.leadId,source:v.leadId===DUMMY?'test':'live',contactId:'',name:typeof v.customerName==='string'?v.customerName.slice(0,150):'Yelp customer',messages:[],updated:now,events:0,pending:false,status:'Human follow-up'};
  const known=c.messages.some((m:any)=>m.eventId===v.eventId);
  const echo=v.role==='assistant'&&c.messages.some((m:any)=>m.content===v.text&&m.eventId?.startsWith('manual:')&&Math.abs(Date.parse(m.sentAt)-Date.parse(v.at||now))<600000);
  let deliveryJobs:any[]=[];
  const statements=[...messageWrites(v.leadId,[message]),db.prepare('INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING').bind(cacheKey,JSON.stringify(c))];
  if(!echo&&!known)statements.push(db.prepare("UPDATE cache SET value=json_set(value,'$.messages',json_insert(json_extract(value,'$.messages'),'$[#]',json(?)),'$.updated',?,'$.status',?) WHERE key=? AND NOT EXISTS(SELECT 1 FROM json_each(json_extract(cache.value,'$.messages')) m WHERE json_extract(m.value,'$.eventId')=? OR (?='assistant' AND json_extract(m.value,'$.content')=? AND json_extract(m.value,'$.eventId') LIKE 'manual:%' AND abs(julianday(json_extract(m.value,'$.sentAt'))-julianday(?))<10.0/1440))").bind(JSON.stringify(message),now,v.role==='user'?'Human follow-up':c.status,cacheKey,v.eventId,v.role,v.text,v.at||now));
  if(v.role==='user'&&!known){
   const mode=(env as unknown as {YELP_AGENT_MODE?:string}).YELP_AGENT_MODE;
   const item={...newAttention(c,{reason:'New customer message — reply needed.'},'yelp-sync',now),automationEligible:mode==='production'||mode==='test'&&v.leadId===DUMMY,inboundEventId:v.eventId};
   statements.push(db.prepare("INSERT INTO attention_queue(id,value,revision) VALUES(?,?,1) ON CONFLICT(id) DO UPDATE SET value=json_set(attention_queue.value,'$.status',CASE WHEN json_extract(attention_queue.value,'$.status')='claimed' THEN 'claimed' ELSE 'open' END,'$.reason','New customer message — reply needed.','$.updated',?,'$.inboundEventId',?,'$.revision',CAST(attention_queue.revision AS INTEGER)+1),revision=CAST(attention_queue.revision AS INTEGER)+1").bind(c.id,JSON.stringify(item),now,v.eventId));
   statements.push(db.prepare('INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING').bind('agent-incoming:'+v.leadId+':'+v.eventId,JSON.stringify({businessId:BUSINESS,leadId:v.leadId,eventId:v.eventId,text:typeof v.text==='string'&&v.text?v.text:'[Customer sent a photo]',attachments:photo.attachments,...(photo.photoMissing?{photoMissing:true}:{}),at:v.at,receivedAt:now})));
  }
  if(v.role==='assistant'&&!known){
   const rows=await db.prepare("SELECT key,value FROM cache WHERE (key LIKE 'agent-job:%' OR key LIKE 'manual-reply:%' OR key LIKE 'follow-up:%') AND json_extract(value,'$.leadId')=?").bind(v.leadId).all<{key:string,value:string}>();
   const jobs=deliveryJobs=rows.results.map(r=>({key:r.key,...JSON.parse(r.value)}));
   if(!isAuthorizedReplyEcho(v.text,jobs,v.at||now)){
    for(const job of jobs)if(job.key.startsWith('agent-job:')&&(job.phase==='ready'||job.phase==='preparing'))statements.push(db.prepare("UPDATE cache SET value=json_set(value,'$.phase','cancelled','$.supersededBy','yelp-human','$.updated',?) WHERE key=? AND json_extract(value,'$.phase')=?").bind(now,job.key,job.phase));
    const item=newAttention(c,{reason:'A person replied directly in Yelp. This turn is answered. The next customer message still gets an automatic reply.'},'yelp-human',now);
    statements.push(db.prepare("INSERT INTO attention_queue(id,value,revision) VALUES(?,?,1) ON CONFLICT(id) DO UPDATE SET value=json_set(attention_queue.value,'$.status',CASE WHEN json_extract(attention_queue.value,'$.status')='claimed' THEN 'claimed' ELSE 'open' END,'$.updated',?,'$.revision',CAST(attention_queue.revision AS INTEGER)+1,'$.history',json_insert(COALESCE(json_extract(attention_queue.value,'$.history'),json('[]')),'$[#]',json(?))),revision=CAST(attention_queue.revision AS INTEGER)+1").bind(c.id,JSON.stringify(item),now,JSON.stringify({at:now,action:'human-replied-in-yelp',account:'yelp-human'})));
   }
  }
  // A duplicate marker inserted in the same transaction makes concurrent
  // deliveries roll back rather than append the same event twice.
  statements.push(db.prepare('INSERT INTO cache(key,value) VALUES(?,?)').bind(key,JSON.stringify({at:now,leadId:v.leadId,eventId:v.eventId})),db.prepare("INSERT INTO cache(key,value) VALUES('yelp-inbound:last',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify({at:now,eventAt:v.at||null,role:v.role})));
  await db.batch(statements);
  if(v.role==='user'&&!known){try{await cancelLeadFollowUps(db,v.leadId,now,/^Automatic message:\s*[\s\S]*is no longer pursuing this job\.?\s*$/.test(String(v.text||''))?'closed':'customer-replied');}catch(error){console.error('follow-up cancel', error instanceof Error?error.message:'failed');}}
  if(v.role==='assistant'&&!known){
   const echoed=isAuthorizedReplyEcho(typeof v.text==='string'?v.text:'', deliveryJobs, v.at||now);
   if(echoed){try{await reconcileFollowUpEcho(db,v.leadId,typeof v.text==='string'?v.text:'',v.at||now);}catch(error){console.error('follow-up reconcile', error instanceof Error?error.message:'failed');}}
   else {try{await scheduleYelpHuman(db,{leadId:v.leadId,eventId:v.eventId,at:v.at,text:typeof v.text==='string'?v.text:'',receivedAt:now,contactId:c.contactId||''});}catch(error){console.error('follow-up schedule', error instanceof Error?error.message:'failed');}}
  }
  return json({recorded:true,customerMessagesSent:0});
 }catch{return json({error:'Event not recorded; retry the same event ID.'},409)}
}
