import {env} from 'cloudflare:workers';
import {draftReply,hfCompletion,VERSION,MODEL,AUDIT_MODEL,fingerprint} from './yelp-agent/agent.mjs';
import pricing from './yelp-agent/pricing.json';
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
// Called only after dashboard session and same-origin checks. No workflow,
// GHL or Yelp client is imported: this endpoint can generate drafts only.
export async function agentPreview(req:Request,user:{userId:string}){
 if(req.method!=='POST')return json({error:'Method not allowed'},405);
 if(!req.headers.get('content-type')?.startsWith('application/json'))return json({error:'JSON required'},415);
 const raw=await req.text();if(raw.length>50000)return json({error:'Test conversation is too long. Start a new conversation.'},413);
 let messages:any;try{messages=JSON.parse(raw).messages}catch{return json({error:'Invalid request'},400)}
 if(!Array.isArray(messages)||!messages.length||messages.length>30||messages.at(-1)?.role!=='user'||messages.some(m=>!['user','assistant'].includes(m.role)||typeof m.content!=='string'||!m.content.trim()||m.content.length>8000)||messages.reduce((n,m)=>n+m.content.length,0)>30000)return json({error:'Enter a customer message, up to 8,000 characters. Start a new conversation after 15 replies.'},400);
 const token=(env as unknown as {HF_TOKEN?:string}).HF_TOKEN;if(!token)return json({error:'The test model is not connected.'},503);
 const bucket=Math.floor(Date.now()/3600000),key='agent-preview-limit:'+user.userId+':'+bucket;
 const count=await env.DB!.prepare("INSERT INTO cache(key,value) VALUES(?,'1') ON CONFLICT(key) DO UPDATE SET value=CAST(CAST(value AS INTEGER)+1 AS TEXT) RETURNING value").bind(key).first<{value:string}>();
 if(Number(count?.value)>60)return json({error:'The shared test account has reached 60 replies this hour. Try again next hour.'},429);
 const started=Date.now(),calls:any[]=[];
 const transport:typeof fetch=async(url,options)=>{const remaining=170000-(Date.now()-started);if(remaining<=0)throw Error('Test model timed out');return fetch(url,{...options,signal:AbortSignal.any([...(options?.signal?[options.signal]:[]),AbortSignal.timeout(remaining)])});};
 const complete=hfCompletion(token,{model:MODEL,transport,onResponse:(r:any={})=>{calls.push(r)}}),reviewComplete=hfCompletion(token,{model:AUDIT_MODEL,transport,onResponse:(r:any={})=>{calls.push(r)}});
 const result=await draftReply({messages:messages.map(({role,content}:any)=>({role,content})),pricing,complete,reviewComplete});
 return json({result,version:VERSION,fingerprint:fingerprint(pricing),model:MODEL,auditModel:AUDIT_MODEL,calls,elapsedMs:Date.now()-started,at:new Date().toISOString(),customerMessagesSent:0,crmWrites:0,testsOnly:'Reply generation; no Yelp delivery, CRM changes or human-alert execution'});
}
