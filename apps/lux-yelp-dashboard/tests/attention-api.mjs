// Isolated local database only; no Yelp/CRM/customer messages.
import fs from 'node:fs/promises';import assert from 'node:assert/strict';
const base='http://127.0.0.1:4323';
const credentials=JSON.parse(await fs.readFile('.sites-runtime/auth-test.json','utf8'));
const auth=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify(credentials)});assert.equal(auth.status,200);
const cookie=auth.headers.get('set-cookie').split(';')[0];
const headers={'Content-Type':'application/json',Origin:base,Cookie:cookie};
async function post(body,extra={}){const r=await fetch(base+'/api/attention',{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)});const raw=await r.text();let data;try{data=JSON.parse(raw)}catch{data={error:raw}}return {status:r.status,...data};}
assert.equal((await fetch(base+'/api/attention')).status,401);
assert.equal((await post({action:'flag'},{Origin:'https://other.invalid'})).status,403);
assert.equal((await post({action:'flag',id:'missing',reason:'test'})).status,404);
const id='yelp:attention-local-qa';let r=await post({action:'flag',id,reason:'LOCAL QA only: confirm scheduling; no outbound actions'});assert.equal(r.status,200);let q=r.item;
assert.equal((await post({action:'flag',id,reason:'duplicate'})).status,409);
r=await post({id,revision:q.revision,action:'claim',owner:'Local QA'});assert.equal(r.status,200);q=r.item;
assert.equal((await post({id,revision:1,action:'save-draft',draft:'stale'})).status,409);
r=await post({id,revision:q.revision,action:'save-draft',draft:'LOCAL QA draft. Nothing is sent.'});assert.equal(r.status,200);q=r.item;
assert.equal((await post({id,revision:q.revision,action:'send'})).status,400);
const data=await (await fetch(base+'/api/attention',{headers})).json();assert.equal(data.items.find(x=>x.id===id).draft,q.draft);assert.equal(data.automaticAlertsConnected,false);assert.equal(data.yelpSendingConnected,false);
r=await post({id,revision:q.revision,action:'resolve',note:'Local test only. No customer contacted.'});assert.equal(r.status,200);q=r.item;
r=await post({id,revision:q.revision,action:'reopen'});assert.equal(r.status,200);q=r.item;
r=await post({id,revision:q.revision,action:'save-draft',draft:''});assert.equal(r.status,200);assert.equal(r.item.customerMessagesSent,0);
console.log('Passed local queue API checks: auth, origin protection, unknown conversation, duplicate prevention, claim, saved draft, stale edits, unsupported sending, persistence, resolve and reopen.');
