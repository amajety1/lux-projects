import fs from 'node:fs/promises';import assert from 'node:assert/strict';
const base='http://127.0.0.1:4323';const secret=(await fs.readFile('.dev.vars','utf8')).match(/^YELP_ALERT_SECRET=(.+)$/m)[1];
const credentials=JSON.parse(await fs.readFile('.sites-runtime/auth-test.json','utf8'));
const a=await fetch(base+'/api/login',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify(credentials)});assert.equal(a.status,200);const cookie=a.headers.get('set-cookie').split(';')[0];
const headers={Cookie:cookie,Origin:base,'Content-Type':'application/json'};
const leadId='local-alert-'+Date.now(),id='yelp:'+leadId;
const body={businessId:'0-r19KGUxshc2l7Z2_8alw',leadId,eventId:'event-1',reason:'LOCAL TEST: Confirm availability',draft:'LOCAL TEST draft',agentVersion:'local-test',fingerprint:'local-test-fingerprint',messages:[{role:'user',content:'LOCAL TEST: Tint tomorrow?'}]};
async function alert(b=body,key=secret){const r=await fetch(base+'/api/agent-alert',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:JSON.stringify(b)});return {status:r.status,...await r.json()};}
async function queue(){return (await (await fetch(base+'/api/attention',{headers})).json()).items.find(x=>x.id===id);}
async function change(body){const r=await fetch(base+'/api/attention',{method:'POST',headers,body:JSON.stringify({id,...body})});const d=await r.json();assert.equal(r.status,200,JSON.stringify(d));return d.item;}
assert.equal((await alert(body,'wrong')).status,401);assert.equal((await alert({...body,businessId:'wrong'})).status,400);
assert.equal((await alert({...body,messages:[{role:'system',content:'bad'}]})).status,400);
const parallel=await Promise.all([alert(),alert(),alert()]);assert.ok(parallel.every(x=>x.acknowledged&&x.customerMessagesSent===0));let q=await queue();assert.equal(q.revision,1);
let inbox=await (await fetch(base+'/api/inbox',{headers})).json();assert.ok(inbox.conversations.some(c=>c.id===id&&c.source==='live'));assert.ok(inbox.conversations.every(c=>c.source==='live'));
q=await change({action:'claim',owner:'Local QA',revision:q.revision});q=await change({action:'save-draft',draft:'Keep my draft',revision:q.revision});
await alert();let after=await queue();assert.equal(after.revision,q.revision);assert.equal(after.owner,'Local QA');assert.equal(after.draft,'Keep my draft');
await alert({...body,eventId:'event-2',reason:'New detail to review'});after=await queue();assert.equal(after.status,'claimed');assert.equal(after.reason,'New detail to review');assert.equal(after.draft,'Keep my draft');
q=await change({action:'resolve',note:'Local QA complete',revision:after.revision});await alert({...body,eventId:'event-2'});assert.equal((await queue()).status,'resolved');
assert.equal((await fetch(base+'/api/inbox')).status,401);
console.log('Passed local alert checks: auth, business isolation, payload validation, concurrent retry deduplication, inbox visibility, preserved assignments/drafts, resolved replay and private inbox. No external/customer actions.');
