import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {createWorkflow,BUSINESS,DUMMY} from '../lib/yelp-agent/workflow.mjs';
import {ASK_BOTH} from '../lib/customer-contact.mjs';
import {LOCATION} from '../lib/yelp-agent/ghl-client.mjs';
import {ASK_SERVICE,SERVICES} from '../lib/scheduling.mjs';
const pricing='Approved retail source. '.repeat(8)+'Roof panel wrap is $400.';
const candidate={action:'reply',reply:'A gloss-black roof wrap is typically about $400.',handoff:false,handoffReason:'',understood:{vehicle:'Civic',request:'roof wrap',scope:'roof',missing:[]},evidence:[{quote:'Roof panel wrap is $400.',application:'roof wrap'}]};
const event={businessId:BUSINESS,leadId:DUMMY,eventId:'event1',userType:'CONSUMER',text:'Gloss black roof wrap for a Civic?'};
 function setup({draft=candidate,audit=true,mode='test',complete,produce,now}={}){
 const values=new Map(),queue=new Map(),notes=[],contacts=[],snapshots=[],apiLog=[];let calls=0;
 const control={misses:0,replace:null};
 const api=async(path,method='GET',body)=>{
  apiLog.push({path,method});
  if(path==='/contacts/search'){let list=contacts.filter(c=>!c.hiddenFromSearch);for(const filter of body?.filters||[]){if(filter.field==='tags')list=list.filter(c=>(c.tags||[]).includes(filter.value));if(filter.field==='phone')list=list.filter(c=>String(c.phone||'')===String(filter.value||''));if(filter.field==='email')list=list.filter(c=>String(c.email||'').toLowerCase()===String(filter.value||'').toLowerCase());}return {contacts:list};}
  if(path==='/contacts/'){const c={...body,id:'contact'+(contacts.length+1)};contacts.push(c);return {contact:c};}
  if(method==='PUT'&&/^\/contacts\/[^/]+$/.test(path)){const id=decodeURIComponent(path.split('/')[2]);const contact=contacts.find(c=>c.id===id);if(!contact)throw Error('Missing contact');Object.assign(contact,body);return {contact};}
  if(method==='GET'&&/^\/contacts\/[^/]+$/.test(path)){
   const id=decodeURIComponent(path.slice('/contacts/'.length));
   if(control.misses>0){control.misses--;throw Error('GHL GET '+path+' returned 404');}
   const found=contacts.find(c=>c.id===id);
   if(!found)throw Error('GHL GET '+path+' returned 404');
   return {contact:control.replace?{...found,...control.replace,tags:control.replace.tags||found.tags}:found};
  }
  if(path.endsWith('/notes')){if(method==='POST'){notes.push({body:body.body});return {note:{id:String(notes.length)}};}return {notes};}
  if(path.endsWith('/tags')){const id=decodeURIComponent(path.split('/')[2]);const contact=contacts.find(c=>c.id===id)||contacts[0];contact.tags||=[];if(method==='DELETE')contact.tags=contact.tags.filter(t=>!(body.tags||[]).includes(t));else contact.tags.push(...body.tags);return {};}
  if(path.endsWith('/tasks'))return {task:{id:'task1',assignedTo:body.assignedTo}};
  if(path.startsWith('/calendars/events/appointments')&&method==='POST'){
   control.posts=(control.posts||0)+1;
   if(control.appointmentMode==='timeout-created'&&control.posts===1){control.events=[{id:'appt-reconciled',calendarId:body.calendarId,contactId:body.contactId,startTime:body.startTime,endTime:body.endTime,appointmentStatus:'confirmed',description:body.description}];const error=Error('The operation was aborted due to timeout');error.name='TimeoutError';throw error;}
   if(control.appointmentMode==='timeout'){const error=Error('The operation was aborted due to timeout');error.name='TimeoutError';throw error;}
   if(control.appointmentMode==='denied')throw Error('GHL POST /calendars/events/appointments returned 403');
   const row={id:'appt-'+control.posts,...body,appointmentStatus:'confirmed'};(control.appointments||=[]).push(row);control.events=[...(control.events||[]),{id:row.id,calendarId:body.calendarId,contactId:body.contactId,startTime:body.startTime,endTime:body.endTime,appointmentStatus:'confirmed',description:body.description}];return row;
  }
  if(path.startsWith('/calendars/events'))return {events:control.events||[]};
  if(path.includes('/free-slots'))return {};
  if(path.includes('/schedule'))return {rules:control.scheduleRules||[]};
  if(method==='GET'&&/^\/calendars\/[^/?]+$/.test(path.split('?')[0])){const id=decodeURIComponent(path.split('?')[0].split('/')[2]);const shared=id===SERVICES.tint.calendarId||id===SERVICES.tintSpecial.calendarId?'tint-staff':'staff-'+id;return {calendar:{id,teamMembers:[{userId:shared}]}};}
  throw Error('Unexpected API call '+path);
 };
 const store={async acceptIncoming(e){values.set('incoming:'+e.eventId,structuredClone(e));},async listIncoming(lead){return [...values.entries()].filter(([k,v])=>String(k).startsWith('incoming:')&&v?.leadId===lead).map(([,v])=>structuredClone(v));},async get(k){return values.get(k)&&structuredClone(values.get(k));},async set(k,v){values.set(k,structuredClone(v));},async acquire(k,owner){if(values.has(k))return false;values.set(k,{owner});return true;},async release(k,owner){if(values.get(k)?.owner===owner)values.delete(k);},async transition(k,from,to){if(values.get(k)?.phase!==from)return false;values.get(k).phase=to;return true;},async completeDraft(k,v){const current=values.get(k);if(!current||current.phase!=='preparing')return false;values.set(k,structuredClone(v));return true;},async attention(lead){return queue.get(lead);},async saveAttention(lead,item){queue.set(lead,structuredClone(item));},async insertAttention(lead,item){if(!queue.has(lead))queue.set(lead,structuredClone(item));},async snapshot(v){snapshots.push(structuredClone(v));},async alert(v){queue.set(v.leadId,{...v,status:'open',automationEventId:v.eventId,owner:'',history:[{action:'flagged',account:'automation'}]});return {acknowledged:true,conversationId:'yelp:'+v.leadId,customerMessagesSent:0};}};
 store.unhandledIncoming=async(lead,id,processed)=>[...values.entries()].filter(([key,e])=>key.startsWith('incoming:')&&e.leadId===lead&&e.eventId!==id&&!processed.includes(e.eventId)).map(([,e])=>e);
 const w=createWorkflow({api,store,pricing,mode,pause:async()=>{},complete:complete||(async()=>{calls++;return JSON.stringify(draft);}),reviewComplete:async()=>JSON.stringify({pass:audit,failures:audit?[]:['Incorrect scope'],evidence:'test'}),...(produce?{draft:produce}:{}),...(now?{now}:{})});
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
 let n=0;
 const x=setup({produce:async()=>{n++;return n===1?{status:'needs_review',reason:'Reply could not be verified',candidate,attempts:[{review:{pass:false,failures:['Incorrect scope'],evidence:'test'}}]}:{status:'awaiting_human_review',candidate,attempts:[{review:{pass:true,failures:[],evidence:'test'}}]};}});
 assert.equal((await x.w.prepare(event)).action,'stop');assert.ok(x.queue.get(DUMMY));assert.equal(x.contacts[0].tags.includes('lux-yelp-human'),false);assert.equal(x.snapshots.at(-1).messages.length,1);
 assert.equal((await x.w.prepare({...event,eventId:'after-review-failure',text:'What about the doors?'})).action,'reply');
});
test('a useful price plus handoff can send once, and the next customer message is automatic',async()=>{
 const x=setup({draft:{...candidate,handoff:true,handoffReason:'Customer requests same-day availability'}}),p=await x.w.prepare(event);assert.equal(p.action,'reply');const key=JSON.parse(p.plan_json).job_key;
 assert.equal((await x.w.authorize(key)).action,'reply');
 await x.w.finish({leadId:DUMMY,eventId:event.eventId,contactId:p.contact_id,reply:candidate.reply,yelpSuccess:true});
 assert.equal((await x.w.prepare({...event,eventId:'later'})).action,'reply');
 assert.equal(x.contacts[0].tags.includes('lux-yelp-human'),false);
});
test('a person claiming the queued draft before dispatch prevents the send',async()=>{
 const x=setup({draft:{...candidate,handoff:true,handoffReason:'Confirm availability'}}),p=await x.w.prepare(event);x.queue.get(DUMMY).status='claimed';x.queue.get(DUMMY).owner='Serkan';
 assert.equal((await x.w.authorize(JSON.parse(p.plan_json).job_key)).action,'stop');
});
test('a review flag does not block inference, and an explicit pause does',async()=>{
 const x=setup();x.queue.set(DUMMY,{status:'open',automationEligible:false,reason:'Needs review',history:[{action:'flagged',account:'automation'}],revision:2});
 assert.equal((await x.w.prepare(event)).action,'reply');assert.equal(x.calls(),1);
 const paused=setup();paused.queue.set(DUMMY,{status:'open',botPaused:true,history:[{action:'pause-bot',account:'Serkan'}],revision:1});
 assert.equal((await paused.w.prepare(event)).action,'stop');assert.equal(paused.calls(),0);
 assert.equal(paused.snapshots.at(-1).messages.at(-1).content,event.text);
});
test('passive inbox notification permits automatic reply; a later note does not pause it',async()=>{
 const x=setup();x.queue.set(DUMMY,{status:'open',automationEligible:true,owner:'',draft:'',history:[{action:'flagged',account:'yelp-sync'}]});
 const p=await x.w.prepare(event);assert.equal(p.action,'reply');assert.equal(x.calls(),1);
 x.queue.get(DUMMY).history.push({action:'note',account:'Serkan'});
 const key=JSON.parse(p.plan_json).job_key;
 assert.equal((await x.w.authorize(key)).action,'reply');
 await x.w.finish({leadId:DUMMY,eventId:event.eventId,contactId:p.contact_id,reply:candidate.reply,yelpSuccess:true});
 x.queue.get(DUMMY).botPaused=true;x.queue.get(DUMMY).history.push({action:'pause-bot',account:'Serkan'});
 assert.equal((await x.w.prepare({...event,eventId:'while-paused'})).action,'stop');assert.equal(x.calls(),1);
});
test('only an explicit pause blocks automation; manual holds and review flags do not',async()=>{
 const {attentionBlocksAutomation,isExplicitPause,releaseAccidentalHold}=await import('../lib/yelp-agent/attention-gate.mjs');
 const q={status:'resolved',automationEligible:true,history:[{action:'flagged',account:'yelp-sync'},{action:'auto-replied',account:'yelp-sync'}]};
 assert.equal(attentionBlocksAutomation(q),false);
 assert.equal(attentionBlocksAutomation({...q,draft:'Human draft'}),false);
 assert.equal(attentionBlocksAutomation({...q,history:[...q.history,{action:'resolve',account:'Serkan'}]}),false);
 assert.equal(attentionBlocksAutomation({...q,automationEligible:false}),false);
 const paused={botPaused:true,history:[{action:'pause-bot',account:'Serkan'}]};
 assert.equal(isExplicitPause(paused),true);
 assert.equal(isExplicitPause({botPaused:true,history:[{action:'pause-bot'},{action:'resume-bot'}]}),false);
 const held={id:'yelp:G0VjcalVINKMtwAPoNHicQ',revision:4,automationEligible:false,history:[{action:'human-replied-in-yelp',account:'yelp-human'}]};
 const released=releaseAccidentalHold(held,'2026-12-03T18:00:00Z');
 assert.equal(released.automationEligible,true);assert.equal(released.history.at(-1).action,'release-accidental-hold');
 assert.equal(releaseAccidentalHold({...held,history:[...held.history,{action:'pause-bot'}],botPaused:true},'now'),null);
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
test('new incoming message while a draft is ready cancels that draft and answers the new message',async()=>{
 const x=setup(),p=await x.w.prepare(event);const next={...event,eventId:'newer',text:'Actually, I only need the two front door windows.'};
 const second=await x.w.prepare(next);assert.equal(second.action,'reply');assert.equal(JSON.parse(second.plan_json).reply,candidate.reply);
 assert.equal((await x.w.authorize(JSON.parse(p.plan_json).job_key)).action,'stop');
 assert.equal((await x.store.get(JSON.parse(p.plan_json).job_key)).phase,'cancelled');
 assert.equal(x.contacts[0].tags.includes('lux-yelp-human'),false);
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
test('a manual hold does not block the next customer message or replay the old event',async()=>{
 const x=setup(),first=await x.w.prepare(event),key=JSON.parse(first.plan_json).job_key;
 await x.w.authorize(key);
 await x.w.finish({leadId:DUMMY,eventId:event.eventId,contactId:first.contact_id,reply:candidate.reply,yelpSuccess:true});
 x.contacts[0].tags.push('lux-yelp-human');
 x.queue.set(DUMMY,{id:'yelp:'+DUMMY,revision:4,automationEligible:false,status:'open',history:[{action:'human-replied-in-yelp',account:'yelp-human'}]});
 const calls=x.calls();
 assert.equal((await x.w.prepare(event)).action,'stop');
 assert.equal(x.calls(),calls);
 const next=await x.w.prepare({...event,eventId:'qsK8RLu_MHeXnI8asucXNA',text:'How much is ceramic coating?'});
 assert.equal(next.action,'reply');
 assert.equal(x.contacts[0].tags.includes('lux-yelp-human'),false);
 assert.equal(x.queue.get(DUMMY).automationEligible,true);
 assert.equal(x.queue.get(DUMMY).history.at(-1).action,'release-accidental-hold');
 assert.equal((await x.w.prepare({...event,eventId:'qsK8RLu_MHeXnI8asucXNA',text:'How much is ceramic coating?'})).plan_json,next.plan_json);
});
test('explicit pause stops the next message and resume allows the one after it',async()=>{
 const x=setup(),first=await x.w.prepare(event);
 await x.w.authorize(JSON.parse(first.plan_json).job_key);
 await x.w.finish({leadId:DUMMY,eventId:event.eventId,contactId:first.contact_id,reply:candidate.reply,yelpSuccess:true});
 x.contacts[0].tags.push('lux-yelp-paused');
 x.queue.set(DUMMY,{botPaused:true,history:[{action:'pause-bot',account:'Serkan'}],revision:1});
 const calls=x.calls();
 assert.equal((await x.w.prepare({...event,eventId:'during-pause',text:'Hello?'})).action,'stop');
 assert.equal(x.calls(),calls);
 assert.ok(x.contacts[0].tags.includes('lux-yelp-paused'));
 assert.equal((await x.w.prepare({...event,eventId:'during-pause',text:'Hello?'})).action,'stop');
 x.contacts[0].tags=x.contacts[0].tags.filter(t=>t!=='lux-yelp-paused');
 x.queue.set(DUMMY,{botPaused:false,history:[{action:'pause-bot'},{action:'resume-bot'}],revision:2});
 assert.equal((await x.w.prepare({...event,eventId:'after-resume',text:'Still there?'})).action,'reply');
});
test('an opt-out stays stopped while an accidental human tag is removed',async()=>{
 const x=setup();await x.w.prepare(event);
 x.contacts[0].tags.push('lux-yelp-stop','lux-yelp-human');
 const calls=x.calls();
 assert.equal((await x.w.prepare({...event,eventId:'after-stop',text:'Never mind'})).action,'stop');
 assert.equal(x.calls(),calls);
 assert.ok(x.contacts[0].tags.includes('lux-yelp-stop'));
 assert.equal(x.contacts[0].tags.includes('lux-yelp-human'),false);
});
test('cancelling a draft while it is being written does not block the next customer message',async()=>{
 let started,release;const startedP=new Promise(r=>{started=r;}),gate=new Promise(r=>{release=r;});
 const x=setup({produce:async()=>{started();await gate;return {status:'awaiting_human_review',candidate,attempts:[{review:{pass:true,failures:[]}}]};}});
 const pending=x.w.prepare(event);await startedP;
 const job=[...x.values.values()].find(v=>v.phase==='preparing');assert.ok(job);job.phase='cancelled';release();
 assert.equal((await pending).action,'stop');
 assert.equal((await x.w.prepare({...event,eventId:'next-after-manual',text:'What about ceramic?'})).action,'reply');
});
test('a send already in flight is not cancelled, and a duplicate receipt is not a second send',async()=>{
 const x=setup(),p=await x.w.prepare(event),key=JSON.parse(p.plan_json).job_key;
 assert.equal((await x.w.authorize(key)).action,'reply');
 await assert.rejects(x.w.prepare({...event,eventId:'during-send',text:'One more thing'}),/already being delivered/);
 const receipt={leadId:DUMMY,eventId:event.eventId,contactId:p.contact_id,reply:candidate.reply,yelpSuccess:true};
 assert.equal((await x.w.finish(receipt)).recorded,true);
 assert.equal((await x.w.finish(receipt)).duplicate,true);
 assert.equal((await x.w.prepare(event)).action,'stop');
 assert.equal((await x.store.get(key)).phase,'sent');
});
test('older failed events do not cancel the latest turn, and a newer one still does',async()=>{
 const lead='G0VjcalVINKMtwAPoNHicQ';
 const hello={businessId:BUSINESS,leadId:lead,eventId:'Uz-nCSt_ncKncQfXhYvLrg',userType:'CONSUMER',text:'Hello?',at:'2026-12-03T19:49:00.000Z'};
 const older=[{eventId:'9nyUnQ5psnUZiEgWpfs-oQ',text:'Can you tint the front doors?',at:'2026-12-03T16:19:00.000Z',receivedAt:'2026-12-03T20:05:00.000Z',phase:'failed'},{eventId:'4JGjcb-Yo6D58cqrb3xTaA',text:'What about the rear?',at:'2026-12-03T18:10:00.000Z',receivedAt:'2026-12-03T20:06:00.000Z',phase:'cancelled'}];
 assert.equal('agent-job:'+createHash('sha256').update(JSON.stringify([BUSINESS,lead,hello.eventId])).digest('hex'),'agent-job:5810b065952479a655f3bd5b51a45237de509f5e34bd87fc0a010b4d45eb0d2e');
 let seen=[],drafts=0;
 const x=setup({mode:'production',produce:async({messages})=>{drafts++;seen=messages.map(m=>m.content);return {status:'awaiting_human_review',candidate,attempts:[{review:{pass:true,failures:[]}}]};}});
 for(const ev of older){
  await x.store.acceptIncoming({...hello,...ev});
  const key='agent-job:'+createHash('sha256').update(JSON.stringify([BUSINESS,lead,ev.eventId])).digest('hex');
  x.values.set(key,{key,leadId:lead,eventId:ev.eventId,phase:ev.phase,reply:'Sunday at 3 p.m. works.',fingerprint:'stale'});
 }
 const heldKey='agent-job:'+createHash('sha256').update(JSON.stringify([BUSINESS,lead,hello.eventId])).digest('hex');
 x.values.set(heldKey,{key:heldKey,leadId:lead,eventId:hello.eventId,phase:'held',reply:'Sunday at 3 p.m. works.',fingerprint:'stale'});
 assert.equal((await x.w.prepare(hello)).action,'stop');
 assert.equal(x.calls(),0);
 x.values.delete(heldKey);
 const prepared=await x.w.prepare(hello);
 assert.equal(prepared.action,'reply');
 assert.equal(JSON.parse(prepared.plan_json).reply,candidate.reply);
 assert.notEqual(JSON.parse(prepared.plan_json).reply,'Sunday at 3 p.m. works.');
 assert.deepEqual(seen,['Can you tint the front doors?','What about the rear?','Hello?']);
 const key=JSON.parse(prepared.plan_json).job_key;
 assert.equal((await x.w.authorize(key)).action,'reply');
 await x.w.finish({leadId:lead,eventId:hello.eventId,contactId:prepared.contact_id,reply:candidate.reply,yelpSuccess:true});
 x.values.delete('agent-job:'+createHash('sha256').update(JSON.stringify([BUSINESS,lead,older[0].eventId])).digest('hex'));
 const late=await x.w.prepare({...hello,eventId:older[0].eventId,text:older[0].text,at:older[0].at});
 assert.equal(late.action,'stop');
 assert.equal(drafts,1);
 const second=setup({mode:'production'});
 const first=await second.w.prepare(hello);
 await second.store.acceptIncoming({...hello,eventId:'9nyUnQ5psnUZiEgWpfs-oQ',text:'Late copy of the morning message',at:'2026-12-03T16:19:00.000Z',receivedAt:new Date(Date.now()+60000).toISOString()});
 assert.equal((await second.w.authorize(JSON.parse(first.plan_json).job_key)).reply,candidate.reply);
 const third=setup({mode:'production'});
 const current=await third.w.prepare(hello);
 await third.store.acceptIncoming({...hello,eventId:'after-hello',text:'Actually I need tomorrow morning',at:'2026-12-03T20:20:00.000Z',receivedAt:'2026-12-03T20:20:00.000Z'});
 assert.equal((await third.w.authorize(JSON.parse(current.plan_json).job_key)).action,'stop');
 assert.equal((await third.store.get(JSON.parse(current.plan_json).job_key)).phase,'held');
});
test('a new Yelp lead stores the display name, and a later message fills only blank contact fields',async()=>{
 const x=setup();
 const created=await x.w.prepare({...event,customerName:'Jeff D.',text:'How much is a roof wrap?'});
 assert.equal(created.action,'reply');
 assert.equal(x.contacts.length,1);
 assert.equal(x.contacts[0].firstName,'Jeff');
 assert.equal(x.contacts[0].lastName,'D.');
 assert.notEqual(x.contacts[0].lastName,DUMMY);
 assert.equal(x.contacts[0].yelpLeadId,undefined);
 assert.ok(x.contacts[0].tags.some(tag=>tag.startsWith('lux-yelp-id-')));
 await x.w.prepare({...event,eventId:'phone-later',text:'My number is 703-555-0100.'});
 assert.equal(x.contacts.length,1);
 assert.equal(x.contacts[0].phone,'+17035550100');
 assert.equal(x.contacts[0].firstName,'Jeff');
});
test('the same event and a second inquiry do not create another contact',async()=>{
 const x=setup();
 await x.w.prepare({...event,customerName:'Jeff D.'});
 await x.w.prepare({...event,customerName:'Jeff D.'});
 await x.w.prepare({...event,eventId:'second-inquiry',customerName:'Jeff D.',text:'Another question about the roof.'});
 assert.equal(x.contacts.length,1);
});
test('a manually corrected name is preserved and a conflicting phone is not merged',async()=>{
 const {createHash}=await import('node:crypto');
 const leadTag='lux-yelp-'+createHash('sha256').update(DUMMY).digest('hex').slice(0,24);
 const manual=setup();
 manual.contacts.push({id:'kept',firstName:'Jeffrey',lastName:'Dale',phone:'+17035550111',email:'jeff@example.com',dnd:true,locationId:LOCATION,tags:[leadTag,'lux-yelp-ai']});
 await manual.w.prepare({...event,customerName:'Jeff D.',customerPhone:'703-555-0100'});
 assert.equal(manual.contacts.length,1);
 assert.equal(manual.contacts[0].firstName,'Jeffrey');
 assert.equal(manual.contacts[0].lastName,'Dale');
 assert.equal(manual.contacts[0].phone,'+17035550111');
 const conflict=setup();
 conflict.contacts.push({id:'other',firstName:'Pat',lastName:'Lee',phone:'+17035550100',email:'',locationId:LOCATION,tags:['lux-yelp-someone-else']});
 await conflict.w.prepare({...event,customerPhone:'703-555-0100'});
 assert.equal(conflict.contacts.length,2);
 assert.equal(conflict.contacts[1].phone,undefined);
 assert.equal(conflict.contacts[0].phone,'+17035550100');
});
test('appointment collection asks for the service before contact details and never confirms a booking',async()=>{
 const ask=setup();
 const both=await ask.w.prepare({...event,eventId:'appt-both',text:'Can I come in Saturday at 10am?'});
 assert.equal(both.action,'reply');
 assert.equal(JSON.parse(both.plan_json).reply,ASK_SERVICE);
 assert.equal(ask.calls(),0);
 assert.equal(ask.snapshots.at(-1).status,'Needs to schedule');
 assert.equal(ask.snapshots.at(-1).schedule.booked,false);
 assert.equal(ask.control.posts||0,0);
 const job=await ask.store.get(JSON.parse(both.plan_json).job_key);
 assert.equal(job.obligation,'customer');
 const one=setup();
 const emailOnly=await one.w.prepare({...event,eventId:'appt-email',text:'I want an appointment. Call me at 703-555-0100.'});
 assert.equal(JSON.parse(emailOnly.plan_json).reply,ASK_SERVICE);
 assert.equal(one.contacts[0].phone,'+17035550100');
 assert.equal(one.control.posts||0,0);
 const ready=setup();
 const checked=await ready.w.prepare({...event,eventId:'appt-ready',text:'Please schedule Saturday. My number is 703-555-0100 and my email is jeff@example.com.'});
 assert.equal(JSON.parse(checked.plan_json).reply,ASK_SERVICE);
 assert.equal((await ready.store.get(JSON.parse(checked.plan_json).job_key)).obligation,'customer');
 assert.equal(ready.snapshots.at(-1).schedule.booked,false);
 assert.equal(ready.calls(),0);
 const refused=setup();
 await refused.w.prepare({...event,eventId:'appt-ask',text:'Can I book Saturday?'});
 const declined=await refused.w.prepare({...event,eventId:'appt-no',text:"I'd rather not share my phone or email."});
 assert.equal(JSON.parse(declined.plan_json).reply,ASK_SERVICE);
 assert.equal(refused.contacts[0].phone,undefined);
 assert.equal(refused.contacts[0].email,undefined);
 assert.match(refused.snapshots.at(-1).schedule.detail,/declined/);
});
test('a ceramic intake form is priced instead of a scheduling acknowledgment',async()=>{
 const form=['What is your location postcode?|22192','What is your availability status?|FLEXIBLE','What kind of service are you looking for?|Protection','What kind of car do you have?|Hyundai','What model and year is your vehicle?|2026 palisade calligraphy','What type of protective material would you like to use?|Ceramic coating','Do you want clay bar cleaning prior to paint protection being applied?|Yes'].map(row=>{const [q,a]=row.split('|');return `Question: ${q}\nAnswer: ${a}`;}).join('\n\n');
 const x=setup();
 const p=await x.w.prepare({...event,eventId:'leslie-form',text:form});
 assert.equal(p.action,'reply');
 assert.equal(JSON.parse(p.plan_json).reply,candidate.reply);
 assert.equal(x.calls(),1);
 assert.doesNotMatch(JSON.parse(p.plan_json).reply,/Let me check that for you/);
 const visit=await x.w.prepare({...event,eventId:'visit-question',text:'Can I come in tomorrow afternoon?'});
 assert.equal(JSON.parse(visit.plan_json).reply,ASK_BOTH);
 assert.equal(x.calls(),1);
 assert.equal(visit.action,'reply');
 assert.equal(JSON.parse(visit.plan_json).reply.includes('booked'),false);
});
test('a chosen tint time is booked once, and a duplicate event does not create another appointment',async()=>{
 const clock='2026-12-09T15:00:00.000Z';
 const x=setup({now:()=>clock});
 const offer=await x.w.prepare({...event,eventId:'tint-ask',text:'I need window tint on Saturday at 10am. My number is 703-555-0100 and my email is jeff@example.com.'});
 assert.match(JSON.parse(offer.plan_json).reply,/Should I book that/);
 assert.equal(x.calls(),0);
 assert.equal(x.control.posts||0,0);
 const booked=await x.w.prepare({...event,eventId:'tint-yes',text:'Yes, book that.'});
 const reply=JSON.parse(booked.plan_json).reply;
 assert.match(reply,/You're booked/);
 assert.match(reply,/not a promise the work will be finished/);
 assert.doesNotMatch(reply,/email or text|text message|confirmation email/i);
 assert.equal(x.control.posts,1);
 assert.equal(x.control.appointments[0].toNotify,false);
 assert.equal(x.control.appointments[0].description,'luxPurpose=drop_off');
 assert.equal(x.control.appointments[0].calendarId,SERVICES.tint.calendarId);
 assert.equal(x.snapshots.at(-1).status,'Appointment booked');
 assert.equal(x.snapshots.at(-1).schedule.booked,true);
 assert.equal(x.snapshots.at(-1).schedule.appointment.id,'appt-1');
 assert.equal((await x.store.get(JSON.parse(booked.plan_json).job_key)).obligation,'lux');
 await x.w.prepare({...event,eventId:'tint-yes',text:'Yes, book that.'});
 assert.equal(x.control.posts,1);
});
test('an unavailable time offers alternatives and a failed or uncertain write is not a confirmation',async()=>{
 const clock='2026-12-09T15:00:00.000Z';
 const closed=setup({now:()=>clock});
 const alternative=await closed.w.prepare({...event,eventId:'tint-late',text:'Window tint Saturday at 4:30pm. My number is 703-555-0100 and my email is jeff@example.com.'});
 assert.match(JSON.parse(alternative.plan_json).reply,/isn't open/);
 assert.equal(closed.control.posts||0,0);
 const missed=setup({now:()=>clock});
 await missed.w.prepare({...event,eventId:'tint-ask',text:'Window tint Saturday at 10am. My number is 703-555-0100 and my email is jeff@example.com.'});
 missed.control.appointmentMode='timeout';
 const uncertain=await missed.w.prepare({...event,eventId:'tint-yes',text:'Yes.'});
 assert.match(JSON.parse(uncertain.plan_json).reply,/couldn't confirm/);
 assert.equal(missed.snapshots.at(-1).status,'Booking unconfirmed');
 assert.equal(missed.snapshots.at(-1).schedule.booked,false);
 assert.equal(missed.control.posts,2);
 const denied=setup({now:()=>clock});
 await denied.w.prepare({...event,eventId:'tint-ask',text:'Window tint Saturday at 10am. My number is 703-555-0100 and my email is jeff@example.com.'});
 denied.control.appointmentMode='denied';
 const failed=await denied.w.prepare({...event,eventId:'tint-yes',text:'Yes.'});
 assert.match(JSON.parse(failed.plan_json).reply,/couldn't book/);
 assert.match(denied.snapshots.at(-1).schedule.detail,/calendars\/events.write/);
 assert.equal(denied.snapshots.at(-1).schedule.booked,false);
 const recovered=setup({now:()=>clock});
 await recovered.w.prepare({...event,eventId:'tint-ask',text:'Window tint Saturday at 10am. My number is 703-555-0100 and my email is jeff@example.com.'});
 recovered.control.appointmentMode='timeout-created';
 const found=await recovered.w.prepare({...event,eventId:'tint-yes',text:'Yes.'});
 assert.match(JSON.parse(found.plan_json).reply,/You're booked/);
 assert.equal(recovered.snapshots.at(-1).schedule.appointment.id,'appt-reconciled');
 assert.equal(recovered.control.posts,1);
});
test('a wrap visit is a vinyl consultation and a price question is still priced',async()=>{
 const clock='2026-12-09T15:00:00.000Z';
 const priced=setup({now:()=>clock});
 await priced.w.prepare({...event,eventId:'price-only',text:'How much is a roof wrap?'});
 assert.equal(priced.calls(),1);
 assert.equal(priced.control.posts||0,0);
 const visit=setup({now:()=>clock});
 const offer=await visit.w.prepare({...event,eventId:'wrap-visit',text:'How much is a roof wrap, and can I come in Saturday at 10am? My number is 703-555-0100 and my email is jeff@example.com.'});
 const reply=JSON.parse(offer.plan_json).reply;
 assert.equal(visit.calls(),1);
 assert.match(reply,/\$400/);
 assert.match(reply,/consultation/);
 assert.equal(visit.control.posts||0,0);
 assert.equal(visit.control.appointments,undefined);
});
