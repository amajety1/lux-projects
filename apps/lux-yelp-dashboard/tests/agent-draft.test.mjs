import test from 'node:test';
import assert from 'node:assert/strict';
import {draftToken,prepareDraft,threadRevision} from '../lib/agent-draft-policy.mjs';
import {draftReply,fingerprint} from '../lib/yelp-agent/agent.mjs';
import {readFileSync} from 'node:fs';
const pricing=JSON.parse(readFileSync(new URL('../lib/yelp-agent/pricing.json',import.meta.url),'utf8'));
const makeThread=messages=>({id:'yelp:fixture',leadId:'fixture',source:'live',updated:'2026-12-01T12:00:00Z',messages});
const input=c=>({expectedUpdated:c.updated,instructions:'Keep it brief. Clarify chrome delete versus a full wrap.',currentDraft:'An unsent draft to improve.'});
const candidate={action:'reply',reply:'Are you looking to black out the trim or change the color of the whole car?',handoff:false,handoffReason:'',understood:{vehicle:'Audi A4',request:'chrome delete',scope:'trim',missing:[]},evidence:[]};

test('manual generation and audit receive every message, including a final assistant turn; private guidance stays separate',async()=>{
 const c=makeThread(Array.from({length:62},(_,i)=>({role:i%2?'assistant':'user',content:`message ${i}`})));
 const prepared=prepareDraft(c,input(c));let generated,audited;
 const result=await draftReply({...prepared,pricing,complete:async m=>{generated=JSON.parse(m[1].content);return JSON.stringify(candidate)},reviewComplete:async m=>{audited=JSON.parse(m[1].content);return JSON.stringify({pass:true,failures:[]})}});
 assert.equal(result.status,'awaiting_human_review');assert.equal(result.dispatchAllowed,false);
 for(const context of [generated,audited]){assert.deepEqual(context.conversation,c.messages);assert.equal(context.operatorRequest.instructions,input(c).instructions);assert.equal(context.operatorRequest.currentDraft,input(c).currentDraft);assert.equal(context.conversation.at(-1).role,'assistant');}
});
test('ordinary automated flow still requires a customer turn and does not gain manual context',async()=>{
 await assert.rejects(()=>draftReply({messages:[{role:'assistant',content:'hello'}],pricing,complete:async()=>''}),/Invalid/);
 let context;await draftReply({messages:[{role:'user',content:'wrap'}],pricing,complete:async m=>{context=JSON.parse(m[1].content);return JSON.stringify(candidate)},reviewComplete:async()=>JSON.stringify({pass:true,failures:[]})});
 assert.equal(context.operatorRequest,undefined);
 assert.equal(fingerprint(pricing),'f35e7f099ae4fe9530a18cab0009afa08c634583f76cb58d4cfa8d517fd0ac84');
});
test('closed, stale, incomplete and oversized threads are rejected rather than silently truncated',()=>{
 const c=makeThread([{role:'user',content:'hello'}]);
 assert.throws(()=>prepareDraft({...c,status:'Opted out'},input(c)),/closed/);
 assert.throws(()=>prepareDraft(makeThread([{role:'user',content:'Automatic message: A. is no longer pursuing this job.'}]),input(c)),/closed/);
 assert.throws(()=>prepareDraft(c,{...input(c),expectedUpdated:'old'}),/changed/);
 assert.throws(()=>prepareDraft({...c,messages:[{role:'system',content:'anything'}]},input(c)),/incomplete/);
 assert.throws(()=>prepareDraft({...c,messages:[{role:'user',content:'x'.repeat(100001)}]},input(c)),/Nothing was omitted/);
 assert.throws(()=>prepareDraft(c,{...input(c),instructions:'x'.repeat(2001)}),/2,000/);
});
test('revision changes if a message changes, even if the timestamp does not, and ignores status metadata',()=>{
 const c=makeThread([{role:'user',content:'first',at:'2026-12-08T15:00:00.000Z'}]);
 assert.notEqual(threadRevision(c),threadRevision({...c,messages:[{role:'user',content:'second',at:'2026-12-08T15:00:00.000Z'}]}));
 assert.equal(threadRevision(c),threadRevision({...c,status:'Opted out',updated:'2099-01-01T00:00:00.000Z'}));
 assert.equal(draftToken(c),'2026-12-08T15:00:00.000Z');
 const newerSnapshot={...c,updated:'2026-12-08T20:00:00.000Z',status:'Human follow-up'};
 assert.equal(prepareDraft(newerSnapshot,{...input(c),expectedUpdated:'2026-12-08T15:00:00.000Z'}).token,'2026-12-08T15:00:00.000Z');
 assert.throws(()=>prepareDraft(newerSnapshot,{...input(c),expectedUpdated:newerSnapshot.updated}),/changed/);
});
