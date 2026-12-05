import {env} from 'cloudflare:workers';
import {newAttention,updateAttention} from './attention-policy.mjs';
import {ghlClient} from './yelp-agent/ghl-client.mjs';
import {releaseAccidentalHold} from './yelp-agent/attention-gate.mjs';
import {cancelLeadFollowUps} from './follow-up-runtime';
const json=(v:unknown,status=200)=>Response.json(v,{status,headers:{'Cache-Control':'no-store'}});
async function syncPause(conversation:any,paused:boolean){
 const token=(env as unknown as {GHL_TOKEN?:string}).GHL_TOKEN,id=conversation?.contactId;
 if(!token||!id)return;
 try{await ghlClient(token)('/contacts/'+encodeURIComponent(id)+'/tags',paused?'POST':'DELETE',{tags:['lux-yelp-paused']});}
 catch(e){if(!paused&&/returned 404/.test(String((e as Error)?.message||e)))return;throw e;}
}
export async function attention(req:Request,user:{userId:string},conversations:any[]){
 try{
  const db=env.DB!;
  if(req.method==='GET'){
   const rows=await db.prepare('SELECT value,revision FROM attention_queue').all<{value:string,revision:number}>();
   const now=new Date().toISOString(),items=[];
   for(const r of rows.results){
    let item=JSON.parse(r.value);const released=releaseAccidentalHold(item,now);
    if(released){const saved=await db.prepare('UPDATE attention_queue SET value=?,revision=? WHERE id=? AND CAST(revision AS INTEGER)=?').bind(JSON.stringify(released),String(released.revision),item.id,r.revision).run();if(saved.meta.changes)item=released;}
    items.push(item);
   }
   return json({items,automaticAlertsConnected:false,yelpSendingConnected:false});
  }
  if(!req.headers.get('content-type')?.startsWith('application/json'))return json({error:'JSON required'},415);
  const raw=await req.text();if(raw.length>12000)return json({error:'Request is too large'},413);
  const input=JSON.parse(raw);if(typeof input.id!=='string'||input.id.length>250)return json({error:'Conversation required'},400);
  const conversation=conversations.find(c=>c.id===input.id);if(!conversation)return json({error:'Conversation not found'},404);
  const now=new Date().toISOString();
  if(input.action==='flag'){
   const item=newAttention(conversation,input,user.userId,now);
   const result=await db.prepare('INSERT INTO attention_queue(id,value,revision) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING').bind(item.id,JSON.stringify(item),1).run();
   if(!result.meta.changes)return json({error:'This conversation is already in the queue. Reload to view it.'},409);
   return json({item});
  }
  if(input.action==='pause-bot'){
   const row=await db.prepare('SELECT value FROM attention_queue WHERE id=?').bind(input.id).first<{value:string}>();
   if(!row){
    const item={...newAttention(conversation,{reason:'Bot paused from the inbox.'},user.userId,now),botPaused:true};
    item.history.push({at:now,action:'pause-bot',account:user.userId});
    await db.prepare('INSERT INTO attention_queue(id,value,revision) VALUES(?,?,1)').bind(item.id,JSON.stringify(item)).run();
    try{await syncPause(conversation,true);}catch{/* the queue flag still pauses the next message */}
    try{await cancelLeadFollowUps(db, conversation.leadId, now, 'paused');}catch{/* the pause still blocks a later send */}
    return json({item});
   }
  }
  const row=await db.prepare('SELECT value FROM attention_queue WHERE id=?').bind(input.id).first<{value:string}>();
  if(!row)return json({error:'Queue item not found'},404);
  const old=JSON.parse(row.value),item=updateAttention(old,input,user.userId,now);
  const saved=await db.prepare('UPDATE attention_queue SET value=?,revision=? WHERE id=? AND CAST(revision AS INTEGER)=?').bind(JSON.stringify(item),String(item.revision),item.id,old.revision).run();
  if(!saved.meta.changes)return json({error:'Someone updated this conversation. Reload before saving.'},409);
  if(input.action==='resume-bot'){
   try{await syncPause(conversation,false);}
   catch{await db.prepare('UPDATE attention_queue SET value=?,revision=? WHERE id=? AND CAST(revision AS INTEGER)=?').bind(JSON.stringify(old),String(old.revision),old.id,item.revision).run();return json({error:'Could not update the bot pause on this contact. Try again.'},409);}
  }else if(input.action==='pause-bot'){try{await syncPause(conversation,true);}catch{/* the queue flag still pauses the next message */}try{await cancelLeadFollowUps(db, conversation.leadId, now, 'paused');}catch{/* the pause still blocks a later send */}}
  return json({item});
 }catch(e){return json({error:e instanceof Error?e.message:'Unable to update queue'},(e as any)?.status||400);}
}
