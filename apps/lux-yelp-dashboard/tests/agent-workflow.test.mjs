import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {createWorkflow,BUSINESS,DUMMY} from '../lib/yelp-agent/workflow.mjs';
import {LOCATION} from '../lib/yelp-agent/ghl-client.mjs';
const pricing='Approved retail source. '.repeat(8)+'Roof panel wrap is $400.';
const candidate={action:'reply',reply:'A gloss-black roof wrap is typically about $400.',handoff:false,handoffReason:'',understood:{vehicle:'Civic',request:'roof wrap',scope:'roof',missing:[]},evidence:[{quote:'Roof panel wrap is $400.',application:'roof wrap'}]};
const event={businessId:BUSINESS,leadId:DUMMY,eventId:'event1',userType:'CONSUMER',text:'Gloss black roof wrap for a Civic?'};
 function setup({draft=candidate,audit=true,mode='test',complete,produce}={}){
 const values=new Map(),queue=new Map(),notes=[],contacts=[],snapshots=[],apiLog=[];let calls=0;
 const control={misses:0,replace:null};
 const api=async(path,method='GET',body)=>{
  apiLog.push({path,method});
  if(path==='/contacts/search')return {contacts:contacts.filter(c=>!c.hiddenFromSearch)};
  if(path==='/contacts/'){const c={...body,id:'contact1'};contacts.push(c);return {contact:c};}
  if(method==='GET'&&/^\/contacts\/[^/]+$/.test(path)){
   const id=decodeURIComponent(path.slice('/contacts/'.length));
   if(control.misses>0){control.misses--;throw Error('GHL GET '+path+' returned 404');}
   const found=contacts.find(c=>c.id===id);
   if(!found)throw Error('GHL GET '+path+' returned 404');
   return {contact:control.replace?{...found,...control.replace,tags:control.replace.tags||found.tags}:found};
  }
  if(path.endsWith('/notes')){if(method==='POST'){notes.push({body:body.body});return {note:{id:String(notes.length)}};}return {notes};}
  if(path.endsWith('/tags')){contacts[0].tags.push(...body.tags);return {};}
  if(path.endsWith('/tasks'))return {task:{id:'task1',assignedTo:body.assignedTo}};
  throw Error('Unexpected API call '+path);
 };
 const store={async acceptIncoming(e){values.set('incoming:'+e.eventId,structuredClone(e));},async get(k){return values.get(k)&&structuredClone(values.get(k));},async set(k,v){values.set(k,structuredClone(v));},async acquire(k,owner){if(values.has(k))return false;values.set(k,{owner});return true;},async release(k,owner){if(values.get(k)?.owner===owner)values.delete(k);},async transition(k,from,to){if(values.get(k)?.phase!==from)return false;values.get(k).phase=to;return true;},async attention(lead){return queue.get(lead);},async snapshot(v){snapshots.push(structuredClone(v));},async alert(v){queue.set(v.leadId,{...v,status:'open',automationEventId:v.eventId,owner:'',history:[{action:'flagged',account:'automation'}]});return {acknowledged:true,conversationId:'yelp:'+v.leadId,customerMessagesSent:0};}};
 store.unhandledIncoming=async(lead,id,processed)=>[...values.entries()].filter(([key,e])=>key.startsWith('incoming:')&&e.leadId===lead&&e.eventId!==id&&!processed.includes(e.eventId)).map(([,e])=>e);
 const w=createWorkflow({api,store,pricing,mode,pause:async()=>{},complete:complete||(async()=>{calls++;return JSON.stringify(draft);}),reviewComplete:async()=>JSON.stringify({pass:audit,failures:audit?[]:['Incorrect scope'],evidence:'test'}),...(produce?{draft:produce}:{})});
 return {w,store,values,queue,notes,contacts,snapshots,calls:()=>calls,apiLog,control};
}
test('exact candidate -> single authorization -> confirmed receipt; retries never send twice',async()=>{
 const x=setup(),p=await x.w.prepare(event);assert.equal(p.action,'reply');const key=JSON.parse(p.plan_json).job_key;
 assert.equal((await x.w.prepare(event)).plan_json,p.plan_json);assert.equal(x.calls(),1);
 const auths=await Promise.all([x.w.authorize(key),x.w.authorize(key)]);assert.equal(auths.filter(a=>a.action==='reply').length,1);
 await assert.rejects(x.w.finish({leadId:DUMMY,eventId:event.eventId,contactId:p.contact_id,reply:'changed',yelpSuccess:true}));
 const receipt={leadId:DUMMY,eventId:event.eventId,contactId:p.contact_id,reply:candidate.reply,yelpSuccess:true};
 assert.equal((await x.w.finish(receipt)).recorded,true);assert.equal((await x.w.finish(receipt)).duplicate,true);assert.equal((await x.w.prepare(event)).action,'stop');
 assert.equal(x.snapshots.at(-1).messages.at(-1).content,candidate.reply);
});
test('semantic reviewer failure delivers internal draft and suppresses customer send',async()=>{
 const x=setup({audit:false});assert.equal((await x.w.prepare(event)).action,'stop');assert.ok(x.queue.get(DUMMY));assert.ok(x.contacts[0].tags.includes('lux-yelp-human'));assert.equal(x.snapshots.at(-1).messages.length,1);
});
test('a useful price plus handoff can send once, subsequent turns are held',async()=>{
 const x=setup({draft:{...candidate,handoff:true,handoffReason:'Customer requests same-day availability'}}),p=await x.w.prepare(event);assert.equal(p.action,'reply');const key=JSON.parse(p.plan_json).job_key;
 assert.equal((await x.w.authorize(key)).action,'reply');assert.equal((await x.w.prepare({...event,eventId:'later'})).action,'stop');
});
test('a person claiming the queued draft before dispatch prevents the send',async()=>{
 const x=setup({draft:{...candidate,handoff:true,handoffReason:'Confirm availability'}}),p=await x.w.prepare(event);x.queue.get(DUMMY).status='claimed';x.queue.get(DUMMY).owner='Serkan';
 assert.equal((await x.w.authorize(JSON.parse(p.plan_json).job_key)).action,'stop');
});
test('human attention pre-existing before model execution blocks inference',async()=>{
 const x=setup();x.queue.set(DUMMY,{status:'open'});assert.equal((await x.w.prepare(event)).action,'stop');assert.equal(x.calls(),0);
 assert.equal(x.snapshots.at(-1).messages.at(-1).content,event.text);assert.equal(x.snapshots.at(-1).messages.at(-1).eventId,event.eventId);
});
test('passive inbox notification permits automatic reply; human edits still block it',async()=>{
 const x=setup();x.queue.set(DUMMY,{status:'open',automationEligible:true,owner:'',draft:'',history:[{action:'flagged',account:'yelp-sync'}]});
 const p=await x.w.prepare(event);assert.equal(p.action,'reply');assert.equal(x.calls(),1);
 x.queue.get(DUMMY).history.push({action:'note',account:'Serkan'});
 assert.equal((await x.w.authorize(JSON.parse(p.plan_json).job_key)).action,'stop');
});
test('resolved passive notice allows later turns, but resolved human work stays held',async()=>{
 const {attentionBlocksAutomation}=await import('../lib/yelp-agent/attention-gate.mjs');
 const q={status:'resolved',automationEligible:true,history:[{action:'flagged',account:'yelp-sync'},{action:'auto-replied',account:'yelp-sync'}]};
 assert.equal(attentionBlocksAutomation(q),false);
 assert.equal(attentionBlocksAutomation({...q,draft:'Human draft'}),true);
 assert.equal(attentionBlocksAutomation({...q,history:[...q.history,{action:'resolve',account:'Serkan'}]}),true);
 assert.equal(attentionBlocksAutomation({...q,automationEligible:false}),true);
});
test('business echoes recognize Yelp punctuation changes but an actual human reply stays distinct',async()=>{
 const {isAuthorizedReplyEcho}=await import('../lib/yelp-agent/attention-gate.mjs');
 const at='2026-12-01T04:00:00Z';const jobs=[{phase:'sending',reply:'Yes—your roof wrap is around $400. It’s vinyl.',created:at}];
 assert.equal(isAuthorizedReplyEcho("Yes--your roof wrap is around $400. It's vinyl.",jobs,at),true);
 assert.equal(isAuthorizedReplyEcho('Serkan here. Come by tomorrow.',jobs,at),false);
 assert.equal(isAuthorizedReplyEcho(jobs[0].reply,[{...jobs[0],phase:'ready'}],at),false);
 assert.equal(isAuthorizedReplyEcho(jobs[0].reply,jobs,'2026-12-01T05:00:00Z'),false);
});
test('stop state changed after drafting prevents sending',async()=>{
 const x=setup(),p=await x.w.prepare(event);x.contacts[0].tags.push('lux-yelp-stop');assert.equal((await x.w.authorize(JSON.parse(p.plan_json).job_key)).action,'stop');
});
test('closed-job candidate sends nothing and records stop',async()=>{
 const x=setup({draft:{...candidate,action:'stop',reply:'',evidence:[]}});assert.equal((await x.w.prepare(event)).action,'stop');assert.ok(x.contacts[0].tags.includes('lux-yelp-stop'));
});
test('model outage creates attention without customer-facing fallback',async()=>{
 const x=setup({complete:async()=>{throw Error('Provider outage');}});assert.equal((await x.w.prepare(event)).action,'stop');assert.ok(x.queue.get(DUMMY));assert.equal(x.snapshots.at(-1).messages.length,1);
});
test('failed attention delivery leaves the event held and cannot authorize',async()=>{
 const x=setup({audit:false});x.store.alert=async()=>{throw Error('Unavailable');};await assert.rejects(x.w.prepare(event));const job=[...x.values.values()].find(v=>v.phase==='failed');assert.ok(job);assert.equal((await x.w.authorize(job.key)).action,'stop');
});
test('test boundary, business identity and event payload validation reject before mutation',async()=>{
 const x=setup();await assert.rejects(x.w.prepare({...event,leadId:'real-lead'}));await assert.rejects(x.w.prepare({...event,businessId:'other'}));await assert.rejects(x.w.prepare({...event,userType:'BUSINESS'}));assert.equal(x.contacts.length,0);
});
test('new incoming message while a draft is ready prevents the stale send and reaches attention',async()=>{
 const x=setup(),p=await x.w.prepare(event);const next={...event,eventId:'newer',text:'Actually, I only need the two front door windows.'};
 assert.equal((await x.w.prepare(next)).action,'stop');assert.equal(x.queue.get(DUMMY).messages.at(-1).content,next.text);
 assert.equal((await x.w.authorize(JSON.parse(p.plan_json).job_key)).action,'stop');
});
test('snapshot preserves incoming messages received during a pending send without duplicates',async()=>{
 const {mergeIncoming}=await import('../lib/yelp-agent/snapshot.mjs');
 const thread={leadId:DUMMY,messages:[{role:'user',content:'first',eventId:'first',at:'2026-11-30T10:00:00Z'},{role:'assistant',content:'reply',eventId:'reply:first',at:'2026-11-30T10:00:02Z'}]};
 const incoming=[{leadId:DUMMY,eventId:'first',text:'first',receivedAt:'2026-11-30T10:00:00Z'},{leadId:DUMMY,eventId:'second',text:'second',receivedAt:'2026-11-30T10:00:01Z'},{leadId:'other',eventId:'bad',text:'private',receivedAt:'2026-11-30T10:00:01Z'}];
 assert.deepEqual(mergeIncoming(thread,incoming).messages.map(m=>m.content),['first','second','reply']);
});
test('durably accepted newer message blocks send even if its contact lookup or queue delivery failed',async()=>{
 const x=setup(),p=await x.w.prepare(event);
 await x.store.acceptIncoming({...event,eventId:'interrupted-newer',text:'Actually cancel this inquiry.',receivedAt:new Date().toISOString()});
 assert.equal(x.queue.size,0);
 assert.equal((await x.w.authorize(JSON.parse(p.plan_json).job_key)).action,'stop');
 assert.equal(x.queue.get(DUMMY).messages.at(-1).content,'Actually cancel this inquiry.');
});
test('the notes answer is the reply that can be authorized',async()=>{
 const reply='Full car PUREMAX Carbon tint is $250.';
 const x=setup({produce:async()=>({status:'awaiting_human_review',candidate:{action:'reply',reply,handoff:false,handoffReason:'',understood:{},evidence:[]},attempts:[{review:{pass:true,failures:[]}}]})});
 const p=await x.w.prepare(event);assert.equal(JSON.parse(p.plan_json).reply,reply);assert.equal(x.calls(),0);
 assert.equal((await x.w.authorize(JSON.parse(p.plan_json).job_key)).reply,reply);
});
test('stored contact authorizes and finishes when tag search cannot see it yet',async()=>{
 const lead='indexed-later-lead',live={...event,leadId:lead,eventId:'evt-live'};
 const x=setup({mode:'production'});
 const p=await x.w.prepare(live);assert.equal(p.action,'reply');assert.equal(x.contacts.length,1);
 x.contacts[0].hiddenFromSearch=true;
 const searches=x.apiLog.filter(call=>call.path==='/contacts/search').length;
 const key=JSON.parse(p.plan_json).job_key;
 assert.equal((await x.w.authorize(key)).action,'reply');
 assert.equal(x.apiLog.filter(call=>call.path==='/contacts/search').length,searches);
 assert.equal(x.contacts.length,1);
 const receipt={leadId:lead,eventId:live.eventId,contactId:p.contact_id,reply:candidate.reply,yelpSuccess:true};
 assert.equal((await x.w.finish(receipt)).recorded,true);
 assert.equal((await x.w.finish(receipt)).duplicate,true);
 assert.equal((await x.w.authorize(key)).action,'stop');
 const job=await x.store.get(key);assert.equal(job.phase,'sent');
});
test('a direct contact read that is briefly missing retries without creating another contact',async()=>{
 const x=setup(),p=await x.w.prepare(event);x.control.misses=2;
 const key=JSON.parse(p.plan_json).job_key;
 assert.equal((await x.w.authorize(key)).reply,candidate.reply);
 assert.equal(x.contacts.length,1);
 assert.equal(x.apiLog.filter(call=>call.method==='GET'&&/^\/contacts\/[^/]+$/.test(call.path)).length,3);
});
test('wrong contact id, location, or tag blocks authorization and does not create a replacement',async()=>{
 for(const [replace,check] of [[{id:'other-contact'},'id'],[{locationId:'other-location'},'location'],[{tags:['lux-yelp-ai']},'tag']]){
  const x=setup(),p=await x.w.prepare(event);x.control.replace=replace;
  const key=JSON.parse(p.plan_json).job_key,posts=x.apiLog.filter(call=>call.path==='/contacts/').length;
  await assert.rejects(x.w.authorize(key),new RegExp('identity mismatch: '+check));
  assert.equal((await x.store.get(key)).phase,'ready');
  assert.equal(x.contacts.length,1);
  assert.equal(x.apiLog.filter(call=>call.path==='/contacts/').length,posts);
  assert.equal(x.apiLog.filter(call=>call.method==='GET'&&/^\/contacts\/[^/]+$/.test(call.path)).length,1);
 }
});
test('send inspection reads the same state without advancing a job or writing contacts',async()=>{
 const x=setup(),p=await x.w.prepare(event),key=JSON.parse(p.plan_json).job_key;
 const before=JSON.stringify({values:[...x.values],notes:x.notes,queue:[...x.queue],contacts:x.contacts,snapshots:x.snapshots});
 const result=await x.w.authorize(key,{inspect:true});assert.equal(result.inspectionOnly,true);assert.equal(result.phase,'ready');assert.equal(result.customerMessagesSent,0);
 assert.equal(JSON.stringify({values:[...x.values],notes:x.notes,queue:[...x.queue],contacts:x.contacts,snapshots:x.snapshots}),before);
});
