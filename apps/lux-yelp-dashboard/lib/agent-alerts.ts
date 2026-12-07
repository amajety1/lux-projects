import {saveMessages} from './chat-store';
import {mergeMessages,cleanMessage} from './chat-messages.mjs';
import {env} from 'cloudflare:workers';
import {newAttention} from './attention-policy.mjs';
const BUSINESS='0-r19KGUxshc2l7Z2_8alw',DUMMY='B52nzYD7y32zFGBgrN5S2g';
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
async function digest(value:string){return new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)));}
async function authorized(req:Request){
 const secret=(env as unknown as {YELP_ALERT_SECRET?:string}).YELP_ALERT_SECRET;
 if(!secret||secret.length<32)return false;
 const [a,b]=await Promise.all([digest(req.headers.get('authorization')||''),digest('Bearer '+secret)]);
 let n=0;for(let i=0;i<a.length;i++)n|=a[i]^b[i];return n===0;
}
// This credential permits internal alerts only. There is no customer sending action.
export async function ingestAgentAlert(req:Request){
 if(req.method!=='POST')return json({error:'Method not allowed'},405);
 if(!await authorized(req))return json({error:'Unauthorized'},401);
 if(!req.headers.get('content-type')?.startsWith('application/json'))return json({error:'JSON required'},415);
 const raw=await req.text();if(raw.length>80000)return json({error:'Alert too large'},413);
 let v:any;try{v=JSON.parse(raw)}catch{return json({error:'Invalid JSON'},400)}
 const clean=(s:any,max:number)=>typeof s==='string'&&s.trim().length>0&&s.length<=max;
 if(v.businessId!==BUSINESS||!clean(v.leadId,100)||!/^[-_A-Za-z0-9]+$/.test(v.leadId)||!clean(v.eventId,200)||!clean(v.reason,2000)||!clean(v.agentVersion,100)||!clean(v.fingerprint,100)||typeof v.draft!=='string'||v.draft.length>6000||!Array.isArray(v.messages)||v.messages.length>50||v.messages.some((m:any)=>!['user','assistant'].includes(m.role)||!clean(m.content,8000)))return json({error:'Invalid alert'},400);
 const db=env.DB!,now=new Date().toISOString(),id='yelp:'+v.leadId;
 const eventKey='agent-alert:'+Buffer.from(await digest(JSON.stringify([v.leadId,v.eventId]))).toString('hex');
 if(await db.prepare('SELECT key FROM cache WHERE key=?').bind(eventKey).first())return json({acknowledged:true,duplicate:true,conversationId:id,customerMessagesSent:0});
 const previous=await db.prepare('SELECT value FROM cache WHERE key=?').bind('yelp-thread:'+v.leadId).first<{value:string}>();
 const prior=previous?JSON.parse(previous.value):{};
 const priorName=typeof prior.customerName==='string'&&prior.customerName.trim()?prior.customerName:typeof prior.name==='string'&&!/^Yelp inquiry\b/.test(prior.name)?prior.name:'Yelp customer';
 const thread={id,leadId:v.leadId,yelpLeadId:v.leadId,contactId:typeof v.contactId==='string'?v.contactId:prior.contactId||'',name:priorName,customerName:prior.customerName||priorName,source:v.leadId===DUMMY?'test':'live',email:prior.email||'',phone:prior.phone||'',schedule:prior.schedule||null,status:prior.schedule?.booked?'Appointment booked':prior.schedule?.phase==='uncertain'?'Booking unconfirmed':prior.schedule?.phase==='failed'?'Scheduling failed':prior.schedule?.needed?'Needs to schedule':'Human follow-up',updated:now,messages:v.messages.map(cleanMessage).filter(Boolean),events:0,pending:false};
 thread.messages=mergeMessages(previous?JSON.parse(previous.value).messages:[],thread.messages);
 await saveMessages(v.leadId,thread.messages);
 const item={...newAttention(thread,{reason:v.reason},'automation',now),draft:v.draft,agentVersion:v.agentVersion,fingerprint:v.fingerprint,automationEventId:v.eventId};
 // The batch is transactional and the dedup marker is inserted last. A retry
 // cannot reopen resolved work or reset a draft/assignment, even concurrently.
 await db.batch([
  db.prepare(`INSERT INTO attention_queue(id,value,revision) SELECT ?,?,1 WHERE NOT EXISTS(SELECT 1 FROM cache WHERE key=?) ON CONFLICT(id) DO UPDATE SET value=json_set(attention_queue.value,'$.status',CASE WHEN json_extract(attention_queue.value,'$.status')='claimed' THEN 'claimed' ELSE 'open' END,'$.reason',?,'$.updated',?,'$.revision',CAST(attention_queue.revision AS INTEGER)+1,'$.automationEventId',?,'$.history',json_insert(json_extract(attention_queue.value,'$.history'),'$[#]',json(?))),revision=CAST(attention_queue.revision AS INTEGER)+1`).bind(id,JSON.stringify(item),eventKey,v.reason,now,v.eventId,JSON.stringify({at:now,action:'automation-alert',account:'automation',eventId:v.eventId})),
  db.prepare('INSERT INTO cache(key,value) SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM cache WHERE key=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind('yelp-thread:'+v.leadId,JSON.stringify(thread),eventKey),
  db.prepare('INSERT INTO cache(key,value) SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM cache WHERE key=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind('agent-alert:last',JSON.stringify({at:now,source:thread.source,agentVersion:v.agentVersion}),eventKey),
  db.prepare('INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING').bind(eventKey,JSON.stringify({at:now,conversationId:id,agentVersion:v.agentVersion,fingerprint:v.fingerprint}))
 ]);
 return json({acknowledged:true,conversationId:id,customerMessagesSent:0});
}
