import {chatRecords,reconcileChats,saveMessages} from '../../../lib/chat-store';
import {DUMMY} from '../../../lib/yelp-reply-policy.mjs';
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
import {isExplicitPause,releaseAccidentalHold} from '../../../lib/yelp-agent/attention-gate.mjs';
import {cancelFollowUpRequest, latestFollowUps} from '../../../lib/follow-up-runtime';
import {publicFollowUp} from '../../../lib/yelp-follow-up.mjs';
import {withCustomerIdentity} from '../../../lib/customer-identity.mjs';
import evaluations from '../../../lib/evaluations.json';
const LOCATION='xVSH9dYFfXymQxgBaJLJ';
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
const db=()=>env.DB!;
async function cached(){const row=await db().prepare('SELECT value FROM cache WHERE key = ?').bind('conversations').first<{value:string}>();const data=row?JSON.parse(row.value):{updated:null,conversations:[]};const merged=reconcileChats(data.conversations,await chatRecords());const identities=await db().prepare("SELECT value FROM cache WHERE key LIKE 'yelp-customer:%'").all<{value:string}>();const people=new Map(identities.results.map(r=>{const p=JSON.parse(r.value);return [p.leadId,p];}));const jobs=await db().prepare("SELECT value FROM cache WHERE key LIKE 'agent-job:%'").all<{value:string}>();const manuals=await db().prepare("SELECT value FROM cache WHERE key LIKE 'manual-reply:%'").all<{value:string}>();const failures=await db().prepare("SELECT value FROM cache WHERE key LIKE 'agent-failure:%'").all<{value:string}>();const failByJob=new Map(failures.results.map(r=>{const f=JSON.parse(r.value);return [f.jobKey,f]}));const jobsByLead=new Map(),manualByLead=new Map(),latestJob=new Map();for(const r of jobs.results){const j=JSON.parse(r.value);const list=jobsByLead.get(j.leadId)||[];list.push({...j,failure:failByJob.get(j.key)||null});jobsByLead.set(j.leadId,list);const prev=latestJob.get(j.leadId);if(!prev||j.created>prev.created)latestJob.set(j.leadId,j)}for(const r of manuals.results){const j=JSON.parse(r.value);const list=manualByLead.get(j.leadId)||[];list.push(j);manualByLead.set(j.leadId,list)}const followByLead=await latestFollowUps(db());const attentionRows=await db().prepare('SELECT value,revision FROM attention_queue').all<{value:string,revision:number}>();const paused=new Set<string>(),migratedAt=new Date().toISOString();for(const r of attentionRows.results){let item=JSON.parse(r.value);const released=releaseAccidentalHold(item,migratedAt);if(released){const saved=await db().prepare('UPDATE attention_queue SET value=?,revision=? WHERE id=? AND CAST(revision AS INTEGER)=?').bind(JSON.stringify(released),String(released.revision),item.id,r.revision).run();if(saved.meta.changes)item=released;}if(isExplicitPause(item))paused.add(item.id);}return {...data,conversations:merged.map((c:any)=>{const j=latestJob.get(c.leadId);return {...withCustomerIdentity(c,people.get(c.leadId)),automation:automationStatus(j,j?failByJob.get(j.key):null),activity:conversationStatus({messages:c.messages,jobs:jobsByLead.get(c.leadId)||[],manual:manualByLead.get(c.leadId)||[],paused:paused.has(c.id)}),followUp:publicFollowUp(followByLead.get(c.leadId))}})};}
async function sync(){
 const token=(env as unknown as {GHL_TOKEN:string}).GHL_TOKEN;if(!token)throw Error('GHL connection is not configured');
 const api=async(path:string,body?:unknown)=>{const r=await fetch('https://services.leadconnectorhq.com'+path,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${token}`,Version:'v3','Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('GHL read failed ('+r.status+')');return r.json() as Promise<any>;};
 const contacts=[];for(let page=1;page<=100;page++){const d=await api('/contacts/search',{locationId:LOCATION,page,pageLimit:100,filters:[{field:'tags',operator:'eq',value:'lux-yelp-ai'}]});contacts.push(...d.contacts||[]);if((d.contacts||[]).length<100)break;if(page===100)throw Error('Contact limit reached');}
 const conversations=[];for(const c of contacts){const d=await api('/contacts/'+encodeURIComponent(c.id)+'/notes');const item=conversation(c,d.notes||[]);if(item)conversations.push(item);}
 const before=await cached();for(const c of before.conversations)await saveMessages(c.leadId,c.messages);for(const c of conversations)await saveMessages(c.leadId,c.messages);
 const value={updated:new Date().toISOString(),conversations};await db().prepare('INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind('conversations',JSON.stringify(value)).run();return value;
}
async function handle(req:Request){try{
 const route=new URL(req.url).pathname.split('/').at(-1);
 if(route==='yelp-relay')return yelpRelay(req);
 if(route==='yelp-inbound')return yelpInbound(req);
 if(route==='agent-alert')return ingestAgentAlert(req);
 if(route==='agent-run')return agentRuntime(req);
 if(req.method==='POST'&&route==='login')return login(req);
 if(req.method==='POST'&&!sameOrigin(req))return json({error:'Request not allowed'},403);
 const user=await getUser(req);if(!user)return json({error:'Sign in to view the dashboard'},401);
 const url=new URL(req.url),origin=req.headers.get('origin');if(req.method==='POST'&&origin&&origin!==url.origin)return json({error:'Cross-origin request denied'},403);
 const action=url.pathname.split('/').at(-1);
 if(action==='yelp-reply')return yelpReplies(req,user,(await cached()).conversations);
 if(action==='agent-draft')return agentDraft(req,user,async()=>(await cached()).conversations);
 if(action==='agent-preview')return agentPreview(req,user);
 if(req.method==='POST'&&action==='logout'){await logout(req);return Response.json({ok:true},{headers:{'Set-Cookie':sessionCookie('',0,req),'Cache-Control':'no-store'}});}
 if(req.method==='GET'&&(action==='conversations'||action==='inbox')){let data=await cached();const rows=await db().prepare('SELECT * FROM feedback ORDER BY created ASC').all<any>();const feedback:Record<string,unknown[]>={};for(const n of rows.results)(feedback[n.conversation_id]??=[]).push({id:n.id,text:n.text,rating:n.rating,created:n.created,reviewer:n.reviewer});return json({...data,conversations:action==='inbox'?data.conversations.filter((c:any)=>url.searchParams.get('scope')==='owned-test'?c.leadId===DUMMY:c.source==='live'):[...data.conversations,...evaluations],feedback});}
 if(action==='reviews')return reviews(req,user,[...(await cached()).conversations,...evaluations]);
 if(action==='attention')return attention(req,user,(await cached()).conversations);
 if(action==='follow-up'){if(req.method!=='POST'||!req.headers.get('content-type')?.startsWith('application/json'))return json({error:'JSON required'},415);const raw=await req.text();if(raw.length>4000)return json({error:'Request is too large'},413);let input:any;try{input=JSON.parse(raw)}catch{return json({error:'Invalid JSON'},400)}if(input.action!=='cancel')return json({error:'Unknown follow-up action'},400);const result=await cancelFollowUpRequest(db(),input.id,new Date().toISOString());if(result.error)return json({error:result.error},result.status||409);return json(result);}
 if(req.method==='POST'&&action==='sync'){await sync();return json({ok:true});}
 if(req.method==='POST'&&action==='feedback'){
  if(!req.headers.get('content-type')?.startsWith('application/json'))return json({error:'JSON required'},415);
  const raw=await req.text();if(raw.length>15000)return json({error:'Feedback is too long'},413);let value;try{value=JSON.parse(raw)}catch{return json({error:'Invalid JSON'},400)}
  const {id,text,rating}=value;if(typeof text!=='string'||!text.trim()||text.length>6000||!['approved','needs-work','note'].includes(rating))return json({error:'Enter feedback and choose a review status'},400);
  const all=[...(await cached()).conversations,...evaluations];if(!all.some(c=>c.id===id))return json({error:'Conversation not found'},404);
  await db().prepare('INSERT INTO feedback(id,conversation_id,text,rating,created,reviewer) VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(),id,text.trim(),rating,new Date().toISOString(),user.userId).run();
  const rows=await db().prepare('SELECT id,text,rating,created,reviewer FROM feedback WHERE conversation_id=? ORDER BY created ASC').bind(id).all();return json({feedback:rows.results});
 }
 return json({error:'Not found'},404);
 }catch(e){console.error(e);return json({error:'Unable to load or save data. Please try again.'},502);}}
export const GET=handle;export const POST=handle;
