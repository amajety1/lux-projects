import {readChat,messageWrites} from './chat-store';
import {pendingReplies} from './inbox-feed.mjs';
import {env} from 'cloudflare:workers';
import {BUSINESS,DUMMY,hash,validateReply,publicJob,validReceipt,replyToken,queuedReplyCurrent} from './yelp-reply-policy.mjs';
import {threadRevision} from './agent-draft-policy.mjs';
import {newAttention} from './attention-policy.mjs';
import {ghlClient} from './yelp-agent/ghl-client.mjs';
import {followUpRelay, scheduleManualDelivery} from './follow-up-runtime';
import {obligationFor} from './yelp-follow-up.mjs';
const json=(v:unknown,status=200)=>Response.json(v,{status,headers:{'Cache-Control':'no-store'}});
const config=()=>env as unknown as {YELP_REPLY_HOOK?:string;YELP_REPLY_MODE?:string;YELP_INBOUND_CONNECTED?:string;YELP_AGENT_SECRET?:string;GHL_TOKEN?:string};
async function get(key:string){const r=await env.DB!.prepare('SELECT value FROM cache WHERE key=?').bind(key).first<{value:string}>();return r?JSON.parse(r.value):null;}
async function set(key:string,value:any){await env.DB!.prepare('INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(key,JSON.stringify(value)).run();}
async function thread(lead:string,fallback?:any){return readChat(lead,fallback);}
async function release(j:any){await env.DB!.prepare("DELETE FROM cache WHERE key=? AND json_extract(value,'$.owner')=?").bind('agent-lock:'+j.leadId,j.id).run();}
async function acquireForHuman(leadId:string,id:string,now:string){
 const key='agent-lock:'+leadId;
 const acquire=()=>env.DB!.prepare('INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING').bind(key,JSON.stringify({owner:id,created:now})).run();
 let locked=await acquire();if(locked.meta.changes)return true;
 const lock=await get(key);
 if(typeof lock?.owner!=='string'||!lock.owner.startsWith('agent-job:'))return false;
 // Compete atomically with AI authorization. Never reclaim a sending/uncertain job.
 const cancelled=await env.DB!.prepare("UPDATE cache SET value=json_set(value,'$.phase','cancelled','$.supersededBy',?,'$.updated',?) WHERE key=? AND json_extract(value,'$.leadId')=? AND json_extract(value,'$.phase') IN ('ready','preparing')").bind(id,now,lock.owner,leadId).run();
 if(!cancelled.meta.changes)return false;
 await env.DB!.prepare("DELETE FROM cache WHERE key=? AND json_extract(value,'$.owner')=?").bind(key,lock.owner).run();
 locked=await acquire();return Boolean(locked.meta.changes);
}
const safeHook=(url?:string)=>{try{const u=new URL(url||'');return u.protocol==='https:'&&u.hostname==='hooks.zapier.com'&&u.pathname.startsWith('/hooks/catch/')&&!u.username&&!u.password}catch{return false}};
export async function yelpReplies(req:Request,user:{userId:string},conversations:any[]){
 const settings=config();
 if(req.method==='GET'){
  const jobs=await pendingReplies(env.DB);
  return json({connected:safeHook(settings.YELP_REPLY_HOOK)&&settings.YELP_REPLY_MODE==='live'&&settings.YELP_INBOUND_CONNECTED==='true',inboundConnected:settings.YELP_INBOUND_CONNECTED==='true',mode:settings.YELP_REPLY_MODE||'disconnected',jobs:jobs.map(job=>publicJob(job)).sort((a:any,b:any)=>String(b.updated||'').localeCompare(String(a.updated||'')))});
 }
 if(!safeHook(settings.YELP_REPLY_HOOK))return json({error:'The Yelp sending connection is not configured yet.'},503);
 if(settings.YELP_REPLY_MODE==='live'&&settings.YELP_INBOUND_CONNECTED!=='true')return json({error:'Incoming Yelp message sync must be connected before sending to customers.'},503);
 try{
  const raw=await req.text();if(raw.length>10000)return json({error:'Reply is too long.'},413);const input=JSON.parse(raw);const listed=conversations.find(c=>c.id===input.id);const c=listed||(typeof input.id==='string'&&input.id.startsWith('yelp:')?await readChat(input.id.slice(5)):null);
  const current=c?await thread(c.leadId,c):null,text=validateReply(current,input,settings.YELP_REPLY_MODE||'test');
  const id='manual-reply:'+input.requestId,old=await get(id);if(old){if(old.conversationId!==c.id||old.text!==text)return json({error:'Send request conflicts with an earlier reply.'},409);return json({job:publicJob(old)})}
  const now=new Date().toISOString(),claimToken=crypto.randomUUID()+crypto.randomUUID();
  const decided=obligationFor({nextActor:input.nextActor==='lux'?'lux':input.nextActor==='customer'?'customer':'',text});
  const job:any={id,conversationId:c.id,leadId:c.leadId,contactId:c.contactId||'',text,replyHash:hash(text),status:'queued',created:now,updated:now,author:user.userId,expectedUpdated:replyToken(current),messageRevision:threadRevision(current),claimHash:hash(claimToken),obligation:decided.obligation,obligationReason:decided.reason};
  if(!await acquireForHuman(c.leadId,id,now))return json({error:'Another reply is pending for this conversation. Check its delivery before sending again.'},409);
  // The queue note records who replied. It does not pause the next customer message.
  const q={...newAttention(c,{reason:'A person is replying from the inbox.'},user.userId,now),history:[{at:now,action:'manual-reply',account:user.userId}]};
  try{await env.DB!.batch([env.DB!.prepare('INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING').bind('yelp-thread:'+c.leadId,JSON.stringify(current)),env.DB!.prepare("INSERT INTO attention_queue(id,value,revision) VALUES(?,?,1) ON CONFLICT(id) DO UPDATE SET value=json_set(attention_queue.value,'$.updated',?,'$.revision',CAST(attention_queue.revision AS INTEGER)+1,'$.history',json_insert(COALESCE(json_extract(attention_queue.value,'$.history'),json('[]')),'$[#]',json(?))),revision=CAST(attention_queue.revision AS INTEGER)+1").bind(c.id,JSON.stringify(q),now,JSON.stringify({at:now,action:'manual-reply',account:user.userId})),env.DB!.prepare('INSERT INTO cache(key,value) VALUES(?,?)').bind(id,JSON.stringify(job))]);}
  catch(e){await release(job);throw e}
  if(c.contactId&&settings.GHL_TOKEN){try{await ghlClient(settings.GHL_TOKEN)('/contacts/'+encodeURIComponent(c.contactId)+'/tags','DELETE',{tags:['lux-yelp-human']});}catch{/* an old human tag is not a pause */}}
  try{const r=await fetch(settings.YELP_REPLY_HOOK!,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jobId:id,claimToken,claimUrl:new URL('/api/yelp-relay',req.url).href}),signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error('Hook not accepted');}
  catch{const latest=await get(id);if(latest?.status==='queued'){latest.status='uncertain';latest.error='Sending connection did not acknowledge. Do not resend until checked.';latest.updated=new Date().toISOString();await set(id,latest)}}
  return json({job:publicJob(await get(id))});
 }catch(e){return json({error:e instanceof Error?e.message:'Unable to queue this reply.'},409)}
}
export async function yelpRelay(req:Request){
 if(req.method!=='POST'||!req.headers.get('content-type')?.startsWith('application/json'))return json({error:'JSON POST required'},405);
 try{
  const raw=await req.text();if(raw.length>12000)return json({error:'Too large'},413);const input=JSON.parse(raw);
  if(typeof input.jobId==='string'&&input.jobId.startsWith('follow-up:'))return followUpRelay(env.DB!, new Request(req.url,{method:'POST',headers:req.headers,body:raw}));
  if(typeof input.jobId!=='string'||!input.jobId.startsWith('manual-reply:'))return json({error:'Unknown job'},400);
  const j=await get(input.jobId);if(!j)return json({error:'Unknown job'},404);
  const token=req.headers.get('authorization')?.replace(/^Bearer /,'')||'';
  if(input.op==='claim'){
   if(hash(token)!==j.claimHash)return json({error:'Unauthorized'},401);
   if(j.status!=='queued'||Date.now()-Date.parse(j.created)>300000)return json({error:'Reply already claimed, expired, or needs inspection.'},409);
   const c=await thread(j.leadId);if(!queuedReplyCurrent(c,j,c?threadRevision(c):'')){j.status='cancelled';j.error='The conversation changed before sending.';j.updated=new Date().toISOString();await set(j.id,j);await release(j);return json({error:j.error},409)}
   validateReply(c,{text:j.text,requestId:j.id.slice('manual-reply:'.length),expectedUpdated:j.expectedUpdated},config().YELP_REPLY_MODE||'test');
   const receiptToken=crypto.randomUUID()+crypto.randomUUID();j.status='sending';j.receiptHash=hash(receiptToken);j.updated=new Date().toISOString();
   const result=await env.DB!.prepare("UPDATE cache SET value=? WHERE key=? AND json_extract(value,'$.status')='queued'").bind(JSON.stringify(j),j.id).run();if(!result.meta.changes)return json({error:'Already claimed'},409);
   return json({jobId:j.id,businessId:BUSINESS,leadId:j.leadId,reply:j.text,replyHash:j.replyHash,receiptToken,receiptUrl:new URL('/api/yelp-relay',req.url).href});
  }
  if(input.op==='receipt'){
   if(!j.receiptHash||hash(token)!==j.receiptHash)return json({error:'Unauthorized'},401);
   if(j.status==='sent')return json({recorded:true,duplicate:true});
   if(!validReceipt(j,input))return json({error:'Delivery receipt does not match the authorized reply.'},409);
   const now=new Date().toISOString(),c=await thread(j.leadId);if(!c)return json({error:'Conversation missing; keep receipt for reconciliation.'},409);
   const message={role:'assistant',content:j.text,sentAt:now,eventId:'manual:'+j.id,author:j.author};
   j.status='sent';j.updated=now;j.sentAt=now;j.receipt={yelpSuccess:true,leadId:j.leadId,replyHash:j.replyHash};
   await env.DB!.batch([...messageWrites(j.leadId,[message]),env.DB!.prepare('UPDATE cache SET value=? WHERE key=?').bind(JSON.stringify(j),j.id),env.DB!.prepare("UPDATE cache SET value=json_set(value,'$.messages',CASE WHEN EXISTS(SELECT 1 FROM json_each(json_extract(cache.value,'$.messages')) m WHERE json_extract(m.value,'$.role')='assistant' AND json_extract(m.value,'$.content')=? AND json_extract(m.value,'$.receivedAt')>=?) THEN json_extract(value,'$.messages') ELSE json_insert(json_extract(value,'$.messages'),'$[#]',json(?)) END,'$.updated',?,'$.status','Human follow-up','$.pending',json('false')) WHERE key=?").bind(j.text,j.created,JSON.stringify(message),now,'yelp-thread:'+j.leadId),env.DB!.prepare("UPDATE attention_queue SET value=json_set(value,'$.draft',CASE WHEN json_extract(value,'$.draft')=? THEN '' ELSE json_extract(value,'$.draft') END,'$.updated',?,'$.revision',CAST(revision AS INTEGER)+1,'$.customerMessagesSent',COALESCE(json_extract(value,'$.customerMessagesSent'),0)+1),revision=CAST(revision AS INTEGER)+1 WHERE id=?").bind(j.text,now,j.conversationId),env.DB!.prepare('INSERT INTO cache(key,value) VALUES(?,?)').bind('manual-receipt:'+j.id,JSON.stringify({at:now}))]);
   await release(j);
   if(j.contactId&&config().GHL_TOKEN){try{await ghlClient(config().GHL_TOKEN)('/contacts/'+encodeURIComponent(j.contactId)+'/notes','POST',{body:'Lux Yelp human reply — delivery confirmed '+now+'\n'+j.text+'\nReference: '+j.id})}catch{j.crmNotePending=true;await set(j.id,j)}}
   try{await scheduleManualDelivery(env.DB!, j);}catch(error){console.error('follow-up schedule', error instanceof Error?error.message:'failed');}
   return json({recorded:true});
  }
  return json({error:'Unknown operation'},400);
 }catch{return json({error:'Could not process relay request'},409)}
}
