import {env} from 'cloudflare:workers';
import {draftReply,hfCompletion,VERSION,MODEL,AUDIT_MODEL,fingerprint} from './yelp-agent/agent.mjs';
import {prepareDraft,threadRevision} from './agent-draft-policy.mjs';
import pricing from './yelp-agent/pricing.json';
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});

// Session + same-origin checks happen in the route. This module has no Yelp,
// GHL, queue or delivery client. Its only write is the inference rate counter.
export async function agentDraft(req:Request,user:{userId:string},readThreads:()=>Promise<any[]>) {
 if(req.method!=='POST')return json({error:'Method not allowed'},405);
 if(!req.headers.get('content-type')?.startsWith('application/json'))return json({error:'JSON required'},415);
 const raw=await req.text();if(raw.length>16000)return json({error:'Draft instructions are too long.'},413);
 let input:any;try{input=JSON.parse(raw);if(!input||typeof input.id!=='string')throw Error()}catch{return json({error:'Invalid draft request.'},400)}
 const c=(await readThreads()).find(c=>c.id===input.id);
 if(!c)return json({error:'Yelp conversation not found.'},404);
 let prepared;try{prepared=prepareDraft(c,input)}catch(e){return json({error:(e as Error).message},409)}
 const token=(env as unknown as {HF_TOKEN?:string}).HF_TOKEN;if(!token)return json({error:'The AI model is not connected.'},503);
 const bucket=Math.floor(Date.now()/3600000),key='agent-draft-limit:'+user.userId+':'+bucket;
 const count=await env.DB!.prepare("INSERT INTO cache(key,value) VALUES(?,'1') ON CONFLICT(key) DO UPDATE SET value=CAST(CAST(value AS INTEGER)+1 AS TEXT) RETURNING value").bind(key).first<{value:string}>();
 if(Number(count?.value)>60)return json({error:'The shared account has generated 60 drafts this hour. Please try again next hour.'},429);
 const started=Date.now(),calls:any[]=[];
 const transport:typeof fetch=async(url,options)=>{const remaining=170000-(Date.now()-started);if(remaining<=0)throw Error('Draft generation timed out');return fetch(url,{...options,signal:AbortSignal.any([...(options?.signal?[options.signal]:[]),AbortSignal.timeout(remaining)])});};
 const complete=hfCompletion(token,{model:MODEL,transport,onResponse:(r:any={})=>{calls.push(r)}}),reviewComplete=hfCompletion(token,{model:AUDIT_MODEL,transport,onResponse:(r:any={})=>{calls.push(r)}});
 const result=await draftReply({...prepared,pricing,complete,reviewComplete});
 const latest=(await readThreads()).find(c=>c.id===input.id);
 if(threadRevision(latest)!==prepared.revision)return json({error:'A new message or update arrived while drafting. Refresh the conversation and generate again.'},409);
 return json({result,conversationId:c.id,expectedUpdated:c.updated,messageCount:prepared.messages.length,version:VERSION,fingerprint:fingerprint(pricing),model:MODEL,auditModel:AUDIT_MODEL,calls,elapsedMs:Date.now()-started,customerMessagesSent:0,crmWrites:0});
}
