import {createHash,randomUUID} from 'node:crypto';
import {BUSINESS,DUMMY} from './workflow.mjs';
import {LOCATION} from './ghl-client.mjs';

export function assertOwnedTestReset(mode,leadId,jobs){
 if(mode!=='test'||leadId!==DUMMY)throw Error('Reset is restricted to the owned dummy lead in test mode');
 for(const j of jobs){
  const allowed=String(j.key||j.id||'').startsWith('agent-job:')
   ?['ready','cancelled','sent','held','handoff','suppressed','stopped','failed'].includes(j.phase)
   :['sent','cancelled'].includes(j.status);
  if(j.leadId!==DUMMY||!allowed)throw Error('An active or unconfirmed delivery must be resolved before resetting the test');
 }
}

// Deployment-only rehearsal control. It cannot reset a customer or run in
// production. Preserve the old queue/state in an audit record before changing it.
export async function resetOwnedTest({mode,leadId,api,db,store}){
 assertOwnedTestReset(mode,leadId,[]);
 const owner='owned-test-reset:'+randomUUID(),lock='agent-lock:'+DUMMY;
 if(!await store.acquire(lock,owner))throw Error('Owned test has an active lock');
 try{
  const rows=await db.prepare("SELECT key,value FROM cache WHERE (key LIKE 'agent-job:%' OR key LIKE 'manual-reply:%') AND json_extract(value,'$.leadId')=?").bind(DUMMY).all();
  const jobs=rows.results.map(r=>({...JSON.parse(r.value),key:r.key}));assertOwnedTestReset(mode,leadId,jobs);
  const tag='lux-yelp-'+createHash('sha256').update(DUMMY).digest('hex').slice(0,24);
  const contacts=(await api('/contacts/search','POST',{locationId:LOCATION,page:1,pageLimit:2,filters:[{field:'tags',operator:'eq',value:tag}]})).contacts||[];
  if(contacts.length!==1||contacts[0].locationId!==LOCATION||!contacts[0].tags?.includes('lux-yelp-dummy-test'))throw Error('Owned test contact identity mismatch');
  const c=contacts[0],notes=(await api(`/contacts/${c.id}/notes`)).notes||[];
  const states=notes.flatMap(n=>{const m=(n.bodyText||n.body||'').match(/LUX_YELP_STATE_V1:([A-Za-z0-9+/=]+)/);return m?[JSON.parse(Buffer.from(m[1],'base64').toString())]:[];});
  if(states.some(s=>s.leadId!==DUMMY))throw Error('Owned test state identity mismatch');
  const oldQueue=await store.attention(DUMMY),thread=await store.get('yelp-thread:'+DUMMY);
  const incoming=(await db.prepare("SELECT value FROM cache WHERE key LIKE ?").bind('agent-incoming:'+DUMMY+':%').all()).results.map(r=>JSON.parse(r.value));
  const at=new Date().toISOString(),backup={at,businessId:BUSINESS,leadId:DUMMY,contactId:c.id,states,oldQueue,jobs,thread};
  await store.set(owner,backup);
  const processed=[...new Set([...states.flatMap(s=>s.processedEventIds||[]),...jobs.map(j=>j.eventId),...incoming.map(e=>e.eventId),...(thread?.messages||[]).filter(m=>m.role==='user').map(m=>m.eventId)].filter(Boolean))];
  const state={revision:Math.max(0,...states.map(s=>s.revision))+1,leadId:DUMMY,messages:[],processedEventIds:processed,testResetAt:at,testResetBackup:owner};
  await api(`/contacts/${c.id}/notes`,'POST',{title:'Owned Yelp test — fresh automatic rehearsal',body:'LUX_YELP_STATE_V1:'+Buffer.from(JSON.stringify(state)).toString('base64')});
  await api(`/contacts/${c.id}/tags`,'DELETE',{tags:['lux-yelp-human','lux-yelp-stop']});
  const revision=(oldQueue?.revision||0)+1;
  const queue={id:'yelp:'+DUMMY,leadId:DUMMY,source:'test',name:'Owned Yelp test',status:'resolved',reason:'Owned test prepared for a fresh automatic rehearsal.',automationEligible:true,revision,created:at,updated:at,history:[{at,action:'auto-replied',account:'yelp-sync'}],testResetBackup:owner};
  const updates=[db.prepare('INSERT INTO attention_queue(id,value,revision) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value,revision=excluded.revision').bind(queue.id,JSON.stringify(queue),revision)];
  for(const j of jobs.filter(j=>j.phase==='ready'))updates.push(db.prepare("UPDATE cache SET value=json_set(value,'$.phase','cancelled','$.cancelledReason','Owned test rehearsal reset') WHERE key=? AND json_extract(value,'$.phase')='ready'").bind(j.key));
  await db.batch(updates);
  return {reset:true,leadId:DUMMY,backupKey:owner,customerMessagesSent:0,productionEnabled:false};
 }finally{await store.release(lock,owner);}
}
