import test from 'node:test';
import assert from 'node:assert/strict';
import {conversationStatus} from '../lib/conversation-status.mjs';

const now=Date.parse('2026-12-03T18:00:00Z');
const customer=(at,extra)=>({role:'user',content:'How much for tint?',eventId:'cust-'+at,at,...extra});
const auto=(at)=>({role:'assistant',content:'Full car is $250.',eventId:'reply:evt-'+at,sentAt:at});
const manual=(at)=>({role:'assistant',content:'Sending the quote now.',eventId:'manual:job-'+at,sentAt:at});
const failedJob=(created,detail)=>({phase:'ready',created,failure:{detail,retrying:false,at:created}});

test('a confirmed automatic reply is the label until something newer happens',()=>{
 const first=conversationStatus({messages:[customer('2026-12-03T17:00:00Z'),auto('2026-12-03T17:01:00Z')],jobs:[{phase:'sent',created:'2026-12-03T17:00:30Z',sentAt:'2026-12-03T17:01:00Z'}],now});
 assert.equal(first.label,'Automatic reply sent');
 assert.equal(first.needsReview,false);
 const waiting=conversationStatus({messages:[customer('2026-12-03T17:00:00Z'),auto('2026-12-03T17:01:00Z'),customer('2026-12-03T17:40:00Z')],jobs:[{phase:'sent',created:'2026-12-03T17:00:30Z',sentAt:'2026-12-03T17:01:00Z'}],now});
 assert.equal(waiting.label,'Needs review');
 assert.match(waiting.description,/no reply yet/);
 const again=conversationStatus({messages:[customer('2026-12-03T17:00:00Z'),auto('2026-12-03T17:01:00Z'),customer('2026-12-03T17:40:00Z'),auto('2026-12-03T17:41:00Z')],jobs:[{phase:'sent',created:'2026-12-03T17:40:20Z',sentAt:'2026-12-03T17:41:00Z'}],now});
 assert.equal(again.label,'Automatic reply sent');
 assert.equal(again.needsReview,false);
});

test('a failed automatic send stays open until a person sends, then a later automatic reply replaces that',()=>{
 const failed=conversationStatus({messages:[customer('2026-12-03T17:00:00Z')],jobs:[failedJob('2026-12-03T17:00:20Z','Lead contact identity mismatch')],now});
 assert.equal(failed.label,'Delivery failed, manual reply required');
 assert.match(failed.description,/identity mismatch/);
 assert.equal(failed.needsReview,true);
 const fixed=conversationStatus({messages:[customer('2026-12-03T17:00:00Z'),manual('2026-12-03T17:10:00Z')],jobs:[failedJob('2026-12-03T17:00:20Z','Lead contact identity mismatch')],manual:[{status:'sent',sentAt:'2026-12-03T17:10:00Z'}],now});
 assert.equal(fixed.label,'Manually fixed');
 assert.equal(fixed.needsReview,false);
 const next=conversationStatus({
  messages:[customer('2026-12-03T17:00:00Z'),manual('2026-12-03T17:10:00Z'),customer('2026-12-03T17:30:00Z'),auto('2026-12-03T17:31:00Z')],
  jobs:[failedJob('2026-12-03T17:00:20Z','old'),{phase:'sent',created:'2026-12-03T17:30:20Z',sentAt:'2026-12-03T17:31:00Z'}],
  manual:[{status:'sent',sentAt:'2026-12-03T17:10:00Z'}],now});
 assert.equal(next.label,'Automatic reply sent');
 const failedAgain=conversationStatus({
  messages:[customer('2026-12-03T17:00:00Z'),manual('2026-12-03T17:10:00Z'),customer('2026-12-03T17:30:00Z')],
  jobs:[failedJob('2026-12-03T17:00:20Z','old'),failedJob('2026-12-03T17:30:20Z','Yelp did not accept the reply')],
  manual:[{status:'sent',sentAt:'2026-12-03T17:10:00Z'}],now});
 assert.equal(failedAgain.label,'Delivery failed, manual reply required');
 assert.match(failedAgain.description,/did not accept/);
});

test('a manual reply that did not repair a failure is labeled on its own',()=>{
 const sent=conversationStatus({messages:[customer('2026-12-03T17:00:00Z'),auto('2026-12-03T17:01:00Z'),manual('2026-12-03T17:20:00Z')],jobs:[{phase:'sent',created:'2026-12-03T17:00:30Z',sentAt:'2026-12-03T17:01:00Z'}],now});
 assert.equal(sent.label,'Manual reply sent');
 assert.equal(sent.needsReview,false);
});

test('a customer message stays in generating while its automatic reply is still being written',()=>{
 const writing=conversationStatus({messages:[customer('2026-12-03T17:58:05Z',{eventId:'evt-1'})],jobs:[{phase:'preparing',created:'2026-12-03T17:58:00Z',eventId:'evt-1'}],now});
 assert.equal(writing.label,'Preparing automatic reply');
 assert.match(writing.description,/writing a reply/);
 assert.equal(writing.needsReview,false);
 const newer=conversationStatus({messages:[customer('2026-12-03T17:58:05Z',{eventId:'evt-1'}),customer('2026-12-03T17:59:00Z',{eventId:'evt-2'})],jobs:[{phase:'preparing',created:'2026-12-03T17:58:00Z',eventId:'evt-1'}],now});
 assert.equal(newer.label,'Needs review');
 const unanswered=conversationStatus({messages:[customer('2026-12-03T17:40:00Z',{eventId:'evt-9'})],now});
 assert.equal(unanswered.label,'Needs review');
});

test('an in-progress send is not treated as a failure until it stalls',()=>{
 const fresh=conversationStatus({messages:[customer('2026-12-03T17:58:00Z')],jobs:[{phase:'ready',created:'2026-12-03T17:58:10Z'}],now});
 assert.equal(fresh.label,'Waiting to send');
 assert.equal(fresh.needsReview,false);
 const stalled=conversationStatus({messages:[customer('2026-12-03T17:00:00Z')],jobs:[{phase:'ready',created:'2026-12-03T17:00:10Z'}],now});
 assert.equal(stalled.label,'Delivery failed, manual reply required');
 assert.equal(conversationStatus({messages:[customer('2026-12-03T17:58:00Z')],jobs:[{phase:'sent',created:'2026-12-03T17:58:10Z',sentAt:'2026-12-03T17:58:20Z'}],paused:true,now}).label,'Bot paused');
 const sending=conversationStatus({messages:[customer('2026-12-03T17:00:00Z')],jobs:[{phase:'sending',created:'2026-12-03T17:00:10Z'}],now});
 assert.equal(sending.label,'Delivery unconfirmed');
 assert.equal(sending.needsReview,true);
 const scheduling={status:'open',eventId:'cust-2026-12-03T17:58:00Z',acknowledgment:'sent'};
 const booked=conversationStatus({messages:[customer('2026-12-03T17:58:00Z'),auto('2026-12-03T17:59:00Z')],jobs:[{phase:'sent',eventId:'cust-2026-12-03T17:58:00Z',created:'2026-12-03T17:58:10Z',sentAt:'2026-12-03T17:59:00Z'}],scheduling,now});
 assert.equal(booked.label,'Needs to schedule');
 assert.match(booked.description,/confirm availability/);
 assert.equal(booked.needsReview,true);
 const broke=conversationStatus({messages:[customer('2026-12-03T17:58:00Z')],jobs:[failedJob('2026-12-03T17:58:10Z','Yelp did not accept the reply')],scheduling:{...scheduling,acknowledgment:'failed'},now});
 assert.equal(broke.label,'Delivery failed, manual reply required');
 assert.equal(broke.schedulingOpen,true);
 assert.match(broke.schedulingNote,/confirm availability/);
 assert.notEqual(broke.label,'Needs to schedule');
});
