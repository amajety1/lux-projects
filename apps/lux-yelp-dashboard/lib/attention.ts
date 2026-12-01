import {env} from 'cloudflare:workers';
import {newAttention,updateAttention} from './attention-policy.mjs';
const json=(v:unknown,status=200)=>Response.json(v,{status,headers:{'Cache-Control':'no-store'}});
export async function attention(req:Request,user:{userId:string},conversations:any[]){
 try{
  const db=env.DB!;
  if(req.method==='GET'){
   const rows=await db.prepare('SELECT value FROM attention_queue').all<{value:string}>();
   return json({items:rows.results.map(r=>JSON.parse(r.value)),automaticAlertsConnected:false,yelpSendingConnected:false});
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
  const row=await db.prepare('SELECT value FROM attention_queue WHERE id=?').bind(input.id).first<{value:string}>();
  if(!row)return json({error:'Queue item not found'},404);
  const old=JSON.parse(row.value),item=updateAttention(old,input,user.userId,now);
  const saved=await db.prepare('UPDATE attention_queue SET value=?,revision=? WHERE id=? AND CAST(revision AS INTEGER)=?').bind(JSON.stringify(item),String(item.revision),item.id,old.revision).run();
  if(!saved.meta.changes)return json({error:'Someone updated this conversation. Reload before saving.'},409);
  return json({item});
 }catch(e){return json({error:e instanceof Error?e.message:'Unable to update queue'},(e as any)?.status||400);}
}
