import {chatRecords,reconcileChats,saveMessages} from '../../../lib/chat-store';
import {yelpReplies,yelpRelay} from '../../../lib/yelp-replies';
import {yelpInbound} from '../../../lib/yelp-inbound';
import {ingestAgentAlert} from '../../../lib/agent-alerts';
import {agentRuntime} from '../../../lib/agent-runtime';
import {agentDraft} from '../../../lib/agent-draft';
import {agentPreview} from '../../../lib/agent-preview';
import { reviews } from '../../../lib/reviews';
import { attention } from '../../../lib/attention';
import { env } from 'cloudflare:workers';
import { getUser,login,logout,sameOrigin,sessionCookie } from '../../../lib/password-auth';
import { conversation } from '../../../lib/conversations';
import {automationStatus} from '../../../lib/automation-status.mjs';
import {conversationStatus} from '../../../lib/conversation-status.mjs';
import {isExplicitPause} from '../../../lib/yelp-agent/attention-gate.mjs';
import {closeInboxSession,listInbox,markImported,pendingReplies,publishInbox,readChanges,readThread} from '../../../lib/inbox-feed.mjs';
import {publicJob} from '../../../lib/yelp-reply-policy.mjs';
import {sessionTokenHash} from '../../../lib/password-auth';
import {cancelFollowUpRequest, latestFollowUps} from '../../../lib/follow-up-runtime';
import {publicFollowUp} from '../../../lib/yelp-follow-up.mjs';
import {withCustomerIdentity} from '../../../lib/customer-identity.mjs';
import evaluations from '../../../lib/evaluations.json';
const LOCATION='xVSH9dYFfXymQxgBaJLJ';
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
const db=()=>env.DB!;
async function cached(){const row=await db().prepare('SELECT value FROM cache WHERE key = ?').bind('conversations').first<{value:string}>();const data=row?JSON.parse(row.value):{updated:null,conversations:[]};const merged=reconcileChats(data.conversations,await chatRecords());const identities=await db().prepare("SELECT value FROM cache WHERE key LIKE 'yelp-customer:%'").all<{value:string}>();const people=new Map(identities.results.map(r=>{const p=JSON.parse(r.value);return [p.leadId,p];}));const jobs=await db().prepare("SELECT value FROM cache WHERE key LIKE 'agent-job:%'").all<{value:string}>();const manuals=await db().prepare("SELECT value FROM cache WHERE key LIKE 'manual-reply:%'").all<{value:string}>();const failures=await db().prepare("SELECT value FROM cache WHERE key LIKE 'agent-failure:%'").all<{value:string}>();const failByJob=new Map(failures.results.map(r=>{const f=JSON.parse(r.value);return [f.jobKey,f]}));const jobsByLead=new Map(),manualByLead=new Map(),latestJob=new Map();for(const r of jobs.results){const j=JSON.parse(r.value);const list=jobsByLead.get(j.leadId)||[];list.push({...j,failure:failByJob.get(j.key)||null});jobsByLead.set(j.leadId,list);const prev=latestJob.get(j.leadId);if(!prev||j.created>prev.created)latestJob.set(j.leadId,j)}for(const r of manuals.results){const j=JSON.parse(r.value);const list=manualByLead.get(j.leadId)||[];list.push(j);manualByLead.set(j.leadId,list)}const followByLead=await latestFollowUps(db());const attentionRows=await db().prepare('SELECT value FROM attention_queue').all<{value:string}>();const paused=new Set<string>();for(const r of attentionRows.results){const item=JSON.parse(r.value);if(isExplicitPause(item))paused.add(item.id);}return {...data,conversations:merged.map((c:any)=>{const j=latestJob.get(c.leadId);return {...withCustomerIdentity(c,people.get(c.leadId)),automation:automationStatus(j,j?failByJob.get(j.key):null),activity:conversationStatus({messages:c.messages,jobs:jobsByLead.get(c.leadId)||[],manual:manualByLead.get(c.leadId)||[],paused:paused.has(c.id)}),followUp:publicFollowUp(followByLead.get(c.leadId))}})};}
async function sync(){
 const token=(env as unknown as {GHL_TOKEN:string}).GHL_TOKEN;if(!token)throw Error('GHL connection is not configured');
 const api=async(path:string,body?:unknown)=>{const r=await fetch('https://services.leadconnectorhq.com'+path,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${token}`,Version:'v3','Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('GHL read failed ('+r.status+')');return r.json() as Promise<any>;};
 const contacts=[];for(let page=1;page<=100;page++){const d=await api('/contacts/search',{locationId:LOCATION,page,pageLimit:100,filters:[{field:'tags',operator:'eq',value:'lux-yelp-ai'}]});contacts.push(...d.contacts||[]);if((d.contacts||[]).length<100)break;if(page===100)throw Error('Contact limit reached');}
 const conversations=[];for(const c of contacts){const d=await api('/contacts/'+encodeURIComponent(c.id)+'/notes');const item=conversation(c,d.notes||[]);if(item)conversations.push(item);}
 const before=await cached();for(const c of before.conversations)await saveMessages(c.leadId,c.messages);for(const c of conversations)await saveMessages(c.leadId,c.messages);
 const value={updated:new Date().toISOString(),conversations};await db().prepare('INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind('conversations',JSON.stringify(value)).run();await markImported(db(),value.updated);for(const c of conversations)if(c?.leadId)await db().prepare("INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind('yelp-thread:'+c.leadId,JSON.stringify(c)).run();return value;
}
async function serveStoredPhoto(req:Request){
 const url=new URL(req.url);
 const id=url.searchParams.get('id')||'',token=url.searchParams.get('t')||'';
 if(!/^[-_A-Za-z0-9]{1,80}$/.test(id)||!/^[a-f0-9]{64}$/.test(token))return new Response('Not found',{status:404});
 const row=await db().prepare('SELECT value FROM cache WHERE key=?').bind('customer-photo:'+id).first<{value:string}>();
 if(!row)return new Response('Not found',{status:404});
 let saved:any;try{saved=JSON.parse(row.value)}catch{return new Response('Not found',{status:404})}
 const expected=typeof saved.token==='string'?saved.token:'';
 if(expected.length!==token.length)return new Response('Not found',{status:404});
 let mismatch=0;for(let i=0;i<token.length;i++)mismatch|=token.charCodeAt(i)^expected.charCodeAt(i);
 let data=typeof saved.data==='string'?saved.data:'';
 const parts=Number(saved.parts)||0;
 if(!data&&parts>0&&parts<=40){
  const chunks=[];
  for(let i=0;i<parts;i++){
   const part=await db().prepare('SELECT value FROM cache WHERE key=?').bind('customer-photo:'+id+':'+i).first<{value:string}>();
   let piece:any;try{piece=JSON.parse(part?.value||'')}catch{return new Response('Not found',{status:404})}
   if(typeof piece.data!=='string')return new Response('Not found',{status:404});
   chunks.push(piece.data);
  }
  data=chunks.join('');
 }
 if(mismatch||!data||data.length>2000000)return new Response('Not found',{status:404});
 const type=saved.type==='image/png'?'image/png':saved.type==='image/webp'?'image/webp':'image/jpeg';
 const binary=atob(data),bytes=new Uint8Array(binary.length);
 for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
 return new Response(bytes,{headers:{'Content-Type':type,'Cache-Control':'private, max-age=86400','X-Content-Type-Options':'nosniff'}});
}
async function dispatch(req:Request){try{
 const route=new URL(req.url).pathname.split('/').at(-1);
 if(req.method==='GET'&&route==='customer-photo')return serveStoredPhoto(req);
 if(route==='yelp-relay')return yelpRelay(req);
 if(route==='yelp-inbound')return yelpInbound(req);
 if(route==='agent-alert')return ingestAgentAlert(req);
 if(route==='agent-run')return agentRuntime(req);
 if(req.method==='POST'&&route==='login')return await login(req);
 if(req.method==='POST'&&!sameOrigin(req))return json({error:'Request not allowed'},403);
 const user=await getUser(req);if(!user)return json({error:'Sign in to view the dashboard'},401);
 const url=new URL(req.url),origin=req.headers.get('origin');if(req.method==='POST'&&origin&&origin!==url.origin)return json({error:'Cross-origin request denied'},403);
 const action=url.pathname.split('/').at(-1);
 if(action==='yelp-reply')return yelpReplies(req,user,[]);
 if(action==='agent-draft')return agentDraft(req,user);
 if(action==='agent-preview')return agentPreview(req,user);
 if(req.method==='POST'&&action==='logout'){const hash=await sessionTokenHash(req);await logout(req);await closeInboxSession(env,hash);return Response.json({ok:true},{headers:{'Set-Cookie':sessionCookie('',0,req),'Cache-Control':'no-store'}});}
 if(req.method==='GET'&&action==='connection'){const {connectionView}=await import('../../../lib/inbox-feed.mjs');const view=await connectionView(env);const jobs=(await pendingReplies(db())).map(job=>publicJob(job));return json({...view,jobs});}
 if(req.method==='GET'&&action==='changes')return json(await readChanges(db(),Number(url.searchParams.get('after')||0)));
 if(req.method==='GET'&&action==='thread'){const thread=await readThread(db(),url.searchParams.get('id')||'',Number(url.searchParams.get('before')||0));if(!thread)return json({error:'Conversation not found'},404);return json({...thread,jobs:thread.jobs.map((job:any)=>publicJob(job))});}
 if(req.method==='GET'&&action==='agent-activity'){const lead=url.searchParams.get('lead')||'',eventId=url.searchParams.get('event')||'';if(!/^[-_A-Za-z0-9]{1,100}$/.test(lead)||!/^[-_A-Za-z0-9:]{1,220}$/.test(eventId))return json({error:'Missing turn'},400);const {loadActivityByEvent}=await import('../../../lib/agent-activity.mjs');const detail=await loadActivityByEvent(db(),'lead:'+lead,eventId);if(!detail)return json({recorded:false,error:'No activity was recorded for this reply. Earlier conversations were not traced.'},404);return json(detail);}
 if(req.method==='GET'&&action==='ads-report'){const {googleAdsSpend}=await import('../../../lib/google-ads.mjs');return json({google:await googleAdsSpend(env)});}
 if(req.method==='GET'&&action==='inbox')return json(await listInbox(db(),{limit:Number(url.searchParams.get('limit')||40),cursor:url.searchParams.get('cursor')||'',scope:url.searchParams.get('scope')||'',q:url.searchParams.get('q')||''}));
 if(req.method==='GET'&&action==='conversations'){let data=await cached();return json({...data,conversations:[...data.conversations,...evaluations]});}
 if(action==='reviews')return reviews(req,user,evaluations);
 if(action==='attention')return attention(req,user,[]);
 if(action==='follow-up'){if(req.method!=='POST'||!req.headers.get('content-type')?.startsWith('application/json'))return json({error:'JSON required'},415);const raw=await req.text();if(raw.length>4000)return json({error:'Request is too large'},413);let input:any;try{input=JSON.parse(raw)}catch{return json({error:'Invalid JSON'},400)}if(input.action!=='cancel')return json({error:'Unknown follow-up action'},400);const result=await cancelFollowUpRequest(db(),input.id,new Date().toISOString());if(result.error)return json({error:result.error},result.status||409);return json(result);}
 if(req.method==='POST'&&action==='sync'){await sync();return json({ok:true});}
 if(req.method==='POST'&&action==='feedback'){
  if(!req.headers.get('content-type')?.startsWith('application/json'))return json({error:'JSON required'},415);
  const raw=await req.text();if(raw.length>15000)return json({error:'Feedback is too long'},413);let value;try{value=JSON.parse(raw)}catch{return json({error:'Invalid JSON'},400)}
  const {id,text,rating}=value;if(typeof text!=='string'||!text.trim()||text.length>6000||!['approved','needs-work','note'].includes(rating))return json({error:'Enter feedback and choose a review status'},400);
  const known=evaluations.some(c=>c.id===id)||(typeof id==='string'&&id.startsWith('yelp:')&&await (await import('../../../lib/inbox-feed.mjs')).loadLeadConversation(db(),id.slice(5)));if(!known)return json({error:'Conversation not found'},404);
  await db().prepare('INSERT INTO feedback(id,conversation_id,text,rating,created,reviewer) VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(),id,text.trim(),rating,new Date().toISOString(),user.userId).run();
  const rows=await db().prepare('SELECT id,text,rating,created,reviewer FROM feedback WHERE conversation_id=? ORDER BY created ASC').bind(id).all();return json({feedback:rows.results});
 }
 return json({error:'Not found'},404);
 }catch(e){console.error(e);return json({error:'Unable to load or save data. Please try again.'},502);}}
async function handle(req:Request){const response=await dispatch(req);if(req.method!=='GET')await publishInbox(env);return response;}
export const GET=handle;export const POST=handle;
