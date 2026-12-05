import {env} from 'cloudflare:workers';
import {hash} from './yelp-reply-policy.mjs';
import {cleanMessage,mergeMessages,mergeThreads,messageTime} from './chat-messages.mjs';
export function messageWrites(leadId:string,messages:any[]){
 const occurrences=new Map<string,number>();return messages.flatMap(raw=>{const m:any=cleanMessage(raw);if(!m)return [];const text=JSON.stringify([m.role,m.content,m.attachments]);const n=occurrences.get(text)||0;occurrences.set(text,n+1);const key='yelp-message:'+leadId+':'+hash(m.eventId||text+':'+n);
 return [env.DB!.prepare(`INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=json_set(json_patch(cache.value,excluded.value),'$.message.attachments',json(CASE WHEN json_array_length(json_extract(excluded.value,'$.message.attachments'))>0 THEN json_extract(excluded.value,'$.message.attachments') ELSE COALESCE(json_extract(cache.value,'$.message.attachments'),'[]') END))`).bind(key,JSON.stringify({leadId,message:m}))];});
}
export async function saveMessages(lead:string,messages:any[]){const statements=messageWrites(lead,messages);for(let i=0;i<statements.length;i+=75)await env.DB!.batch(statements.slice(i,i+75));}
export async function chatRecords(){const r=await env.DB!.prepare("SELECT key,value FROM cache WHERE key LIKE 'yelp-thread:%' OR key LIKE 'yelp-message:%' OR key LIKE 'agent-incoming:%' OR key LIKE 'manual-reply:%' OR key LIKE 'agent-job:%' OR key LIKE 'follow-up:%'").all<{key:string,value:string}>();return r.results.map(r=>({key:r.key,value:JSON.parse(r.value)}));}
export function reconcileChats(base:any[],records:any[]){
 const map=new Map<string,any>(base.map(c=>[c.leadId,c]));
 for(const {key,value:v} of records)if(key.startsWith('yelp-thread:'))map.set(v.leadId,mergeThreads(map.get(v.leadId),v));
 const additions=new Map<string,any[]>();
 for(const {key,value:v} of records){let m;if(key.startsWith('yelp-message:'))m=v.message;else if(key.startsWith('agent-incoming:'))m={role:'user',content:v.text,eventId:v.eventId,receivedAt:v.receivedAt,at:v.at,attachments:v.attachments};else if(key.startsWith('manual-reply:')&&v.status==='sent')m={role:'assistant',content:v.text,eventId:'manual:'+v.id,sentAt:v.sentAt||v.updated,author:v.author};else if(key.startsWith('agent-job:')&&v.phase==='sent')m={role:'assistant',content:v.reply,eventId:'reply:'+v.eventId,sentAt:v.sentAt};else if(key.startsWith('follow-up:')&&v.status==='sent'&&v.text)m={role:'assistant',content:v.text,eventId:'follow-up:'+v.id,sentAt:v.sentAt||v.updated,origin:'follow-up'};if(m){if(!additions.has(v.leadId))additions.set(v.leadId,[]);additions.get(v.leadId)!.push(m);}}
 for(const [lead,c] of map){c.messages=mergeMessages(c.messages,additions.get(lead)||[]);c.updated=[c.updated,...c.messages.map(messageTime)].filter(Boolean).sort().at(-1)||c.updated;}
 return [...map.values()];
}
export async function readChat(lead:string,fallback?:any){const r=await env.DB!.prepare("SELECT value FROM cache WHERE key='conversations'").first<{value:string}>();const base=r?JSON.parse(r.value).conversations:[];return reconcileChats(base,await chatRecords()).find(c=>c.leadId===lead)||fallback;}
