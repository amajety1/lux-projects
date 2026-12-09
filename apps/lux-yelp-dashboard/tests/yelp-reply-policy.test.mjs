import test from 'node:test';import assert from 'node:assert/strict';
import {validateReply,validReceipt,publicJob,queuedReplyCurrent,BUSINESS,DUMMY} from '../lib/yelp-reply-policy.mjs';
import {threadRevision} from '../lib/agent-draft-policy.mjs';
const c={id:'yelp:'+DUMMY,leadId:DUMMY,source:'test',updated:'now',messages:[]};
const input={requestId:'00000000-0000-4000-a000-000000000000',expectedUpdated:'now',text:'  Your requested roof wrap is about $400.  '};
const live={id:'yelp:real',leadId:'real',source:'live',updated:'2026-12-08T20:00:00.000Z',messages:[{role:'user',content:'all windows',at:'2026-12-08T15:00:00.000Z'}]};
test('test mode can address only the owned dummy lead',()=>{assert.match(validateReply(c,input,'test'),/^Your/);assert.throws(()=>validateReply({...c,leadId:'real',id:'yelp:real',source:'live'},input,'test'));});
test('stale, closed, simulation and invalid sends are rejected',()=>{for(const [conversation,body] of [[{...c,updated:'new'},input],[{...c,status:'Opted out'},input],[{...c,source:'simulation'},input],[c,{...input,text:''}],[c,{...input,requestId:'oops'}]])assert.throws(()=>validateReply(conversation,body,'live'));});
test('a newer snapshot does not block the message the inbox is showing',()=>{
 assert.match(validateReply(live,{...input,expectedUpdated:'2026-12-08T15:00:00.000Z'},'live'),/^Your/);
 assert.throws(()=>validateReply(live,{...input,expectedUpdated:live.updated},'live'),/changed/);
 const arrived={...live,messages:[...live.messages,{role:'user',content:'tomorrow at 2',at:'2026-12-08T16:00:00.000Z'}]};
 assert.throws(()=>validateReply(arrived,{...input,expectedUpdated:'2026-12-08T15:00:00.000Z'},'live'),/changed/);
});
test('delivery still waits when a message changes after the reply is queued',()=>{
 const job={expectedUpdated:'2026-12-08T15:00:00.000Z',messageRevision:threadRevision(live)};
 assert.equal(queuedReplyCurrent(live,job,threadRevision(live)),true);
 assert.equal(queuedReplyCurrent({...live,updated:'2026-12-08T21:00:00.000Z',status:'Human follow-up'},job,threadRevision(live)),true);
 const edited={...live,messages:[{role:'user',content:'front only',at:'2026-12-08T15:00:00.000Z'}]};
 assert.equal(queuedReplyCurrent(edited,job,threadRevision(edited)),false);
});
test('hook acceptance and mismatched receipts do not prove Yelp delivery',()=>{const j={status:'sending',leadId:DUMMY,replyHash:'expected'};const r={businessId:BUSINESS,leadId:DUMMY,replyHash:'expected',yelpSuccess:true};assert.equal(validReceipt(j,r),true);for(const bad of [{...r,yelpSuccess:'accepted'},{...r,leadId:'other'},{...r,replyHash:'other'},{...r,businessId:'other'}])assert.equal(validReceipt(j,bad),false);assert.equal(validReceipt({...j,status:'queued'},r),false);});
test('browser receives no relay or receipt tokens',()=>{const publicValue=publicJob({id:'job',claimHash:'secret',receiptHash:'secret2',author:'admin',status:'queued'});assert.equal('claimHash' in publicValue,false);assert.equal('receiptHash' in publicValue,false);});
test('missing delivery confirmation becomes visibly uncertain and never sent',()=>{const j={status:'sending',updated:new Date(Date.now()-360000).toISOString()};assert.equal(publicJob(j).status,'uncertain');assert.equal(j.status,'sending');});
