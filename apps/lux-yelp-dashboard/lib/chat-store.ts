import {env} from 'cloudflare:workers';
import {hash} from './yelp-reply-policy.mjs';
import {cleanMessage} from './chat-messages.mjs';
import {reconcileChats} from './chat-records.mjs';
export {reconcileChats};
export function messageWrites(leadId:string,messages:any[]){
 const occurrences=new Map<string,number>();return messages.flatMap(raw=>{const m:any=cleanMessage(raw);if(!m)return [];const text=JSON.stringify([m.role,m.content,m.attachments]);const n=occurrences.get(text)||0;occurrences.set(text,n+1);const key='yelp-message:'+leadId+':'+hash(m.eventId||text+':'+n);
 return [env.DB!.prepare(`INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=json_set(json_patch(cache.value,excluded.value),'$.message.attachments',json(CASE WHEN json_array_length(json_extract(excluded.value,'$.message.attachments'))>0 THEN json_extract(excluded.value,'$.message.attachments') ELSE COALESCE(json_extract(cache.value,'$.message.attachments'),'[]') END))`).bind(key,JSON.stringify({leadId,message:m}))];});
}
export async function saveMessages(lead:string,messages:any[]){const statements=messageWrites(lead,messages);for(let i=0;i<statements.length;i+=75)await env.DB!.batch(statements.slice(i,i+75));}
export async function chatRecords(){const r=await env.DB!.prepare("SELECT key,value FROM cache WHERE key LIKE 'yelp-thread:%' OR key LIKE 'yelp-message:%' OR key LIKE 'agent-incoming:%' OR key LIKE 'manual-reply:%' OR key LIKE 'agent-job:%' OR key LIKE 'follow-up:%'").all<{key:string,value:string}>();return r.results.map(r=>({key:r.key,value:JSON.parse(r.value)}));}
export async function readChat(lead:string,fallback?:any){
 try{
  const {loadLeadConversation}=await import('./inbox-feed.mjs');
  return await loadLeadConversation(env.DB,lead)||fallback;
 }catch(error){if(!/no such table/i.test(String((error as Error)?.message||error)))throw error;}
 const r=await env.DB!.prepare("SELECT value FROM cache WHERE key='conversations'").first<{value:string}>();
 const base=r?JSON.parse(r.value).conversations:[];
 return reconcileChats(base,await chatRecords()).find(c=>c.leadId===lead)||fallback;
}
