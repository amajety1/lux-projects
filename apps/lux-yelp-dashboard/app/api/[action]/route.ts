import { reviews } from '../../../lib/reviews';
import { env } from 'cloudflare:workers';
import { getUser,login,logout,sameOrigin,sessionCookie } from '../../../lib/password-auth';
import { conversation } from '../../../lib/conversations';
import evaluations from '../../../lib/evaluations.json';
const LOCATION='xVSH9dYFfXymQxgBaJLJ';
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
const db=()=>env.DB!;
async function cached(){const row=await db().prepare('SELECT value FROM cache WHERE key = ?').bind('conversations').first<{value:string}>();return row?JSON.parse(row.value):{updated:null,conversations:[]};}
async function sync(){
 const token=(env as unknown as {GHL_TOKEN:string}).GHL_TOKEN;if(!token)throw Error('GHL connection is not configured');
 const api=async(path:string,body?:unknown)=>{const r=await fetch('https://services.leadconnectorhq.com'+path,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${token}`,Version:'v3','Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('GHL read failed ('+r.status+')');return r.json() as Promise<any>;};
 const contacts=[];for(let page=1;page<=100;page++){const d=await api('/contacts/search',{locationId:LOCATION,page,pageLimit:100,filters:[{field:'tags',operator:'eq',value:'lux-yelp-ai'}]});contacts.push(...d.contacts||[]);if((d.contacts||[]).length<100)break;if(page===100)throw Error('Contact limit reached');}
 const conversations=[];for(const c of contacts){const d=await api('/contacts/'+encodeURIComponent(c.id)+'/notes');const item=conversation(c,d.notes||[]);if(item)conversations.push(item);}
 const value={updated:new Date().toISOString(),conversations};await db().prepare('INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind('conversations',JSON.stringify(value)).run();return value;
}
async function handle(req:Request){try{
 const route=new URL(req.url).pathname.split('/').at(-1);
 if(req.method==='POST'&&route==='login')return login(req);
 if(req.method==='POST'&&!sameOrigin(req))return json({error:'Request not allowed'},403);
 const user=await getUser(req);if(!user)return json({error:'Sign in to view the dashboard'},401);
 const url=new URL(req.url),origin=req.headers.get('origin');if(req.method==='POST'&&origin&&origin!==url.origin)return json({error:'Cross-origin request denied'},403);
 const action=url.pathname.split('/').at(-1);
 if(req.method==='POST'&&action==='logout'){await logout(req);return Response.json({ok:true},{headers:{'Set-Cookie':sessionCookie('',0,req),'Cache-Control':'no-store'}});}
 if(req.method==='GET'&&action==='conversations'){let data=await cached();const rows=await db().prepare('SELECT * FROM feedback ORDER BY created ASC').all<any>();const feedback:Record<string,unknown[]>={};for(const n of rows.results)(feedback[n.conversation_id]??=[]).push({id:n.id,text:n.text,rating:n.rating,created:n.created,reviewer:n.reviewer});return json({...data,conversations:[...data.conversations,...evaluations],feedback});}
 if(action==='reviews')return reviews(req,user,[...(await cached()).conversations,...evaluations]);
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
