import {env} from 'cloudflare:workers';
import {fingerprint} from './yelp-agent/agent.mjs';
import {draftWithNotes} from '../chatbot/draft.mjs';
import {pricingNotes} from './pricing-notes';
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
 const settings=env as unknown as {OPENAI_API_KEY?:string;OPENAI_MODEL?:string};
 const key=settings.OPENAI_API_KEY?.trim();if(!key)return json({error:'The AI model is not connected.'},503);
 const model=settings.OPENAI_MODEL||'gpt-4.1-mini';
 const bucket=Math.floor(Date.now()/3600000),limitKey='agent-draft-limit:'+user.userId+':'+bucket;
 const count=await env.DB!.prepare("INSERT INTO cache(key,value) VALUES(?,'1') ON CONFLICT(key) DO UPDATE SET value=CAST(CAST(value AS INTEGER)+1 AS TEXT) RETURNING value").bind(limitKey).first<{value:string}>();
 if(Number(count?.value)>60)return json({error:'The shared account has generated 60 drafts this hour. Please try again next hour.'},429);
 const started=Date.now();
 const complete=async(messages:unknown)=>{
  const remaining=170000-(Date.now()-started);if(remaining<=0)throw Error('Draft generation timed out');
  const response=await fetch('https://api.openai.com/v1/chat/completions',{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify({model,temperature:0.2,response_format:{type:'json_object'},messages}),signal:AbortSignal.timeout(remaining)});
  const payload=await response.json() as {error?:{message?:string};choices?:{message?:{content?:string}}[]};
  if(!response.ok)throw Error(payload.error?.message||`OpenAI request failed (${response.status}).`);
  const content=payload.choices?.[0]?.message?.content;if(!content)throw Error('OpenAI returned an empty response.');return content;
 };
 const result=await draftWithNotes({messages:prepared.messages,notes:pricingNotes,complete,fingerprint:fingerprint(pricing),model,manualDraft:prepared.manualDraft});
 const latest=(await readThreads()).find(c=>c.id===input.id);
 if(threadRevision(latest)!==prepared.revision)return json({error:'A new message or update arrived while drafting. Refresh the conversation and generate again.'},409);
 return json({result,conversationId:c.id,expectedUpdated:c.updated,messageCount:prepared.messages.length,version:result.version,fingerprint:fingerprint(pricing),model,elapsedMs:Date.now()-started,customerMessagesSent:0,crmWrites:0});
}
