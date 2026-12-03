import test from 'node:test';import assert from 'node:assert/strict';
import {authorizeWithRetry} from '../lib/yelp-agent/authorize-retry.mjs';
import {automationStatus} from '../lib/automation-status.mjs';
test('temporary pre-send errors recover automatically; authorization is granted once',async()=>{
 let attempts=0,phase='ready',claims=0;const failures=[];
 const result=await authorizeWithRetry({workflow:{authorize:async()=>{attempts++;if(attempts<3)throw Error('Temporary CRM outage');phase='sending';claims++;return {action:'reply'}}},store:{get:async()=>({phase})},key:'test',sleep:async()=>{},onFailure:async f=>failures.push(f)});
 assert.equal(result.action,'reply');assert.equal(attempts,3);assert.equal(claims,1);assert.deepEqual(failures.map(f=>f.retrying),[true,true]);
});
test('never repeats a send claim if its response was lost',async()=>{
 let attempts=0,phase='ready';await assert.rejects(authorizeWithRetry({workflow:{authorize:async()=>{attempts++;phase='sending';throw Error('Response lost')}},store:{get:async()=>({phase})},key:'test',sleep:async()=>{}}),/Response lost/);assert.equal(attempts,1);
});
test('human takeover between retries stops sending',async()=>{
 let attempts=0,held=false;const result=await authorizeWithRetry({workflow:{authorize:async()=>{attempts++;if(attempts===1)throw Error('Unavailable');return {action:held?'stop':'reply'}}},store:{get:async()=>({phase:'ready'})},key:'test',sleep:async()=>{held=true}});assert.equal(result.action,'stop');assert.equal(attempts,2);
});
test('identity mismatch is not retried; a contact that is not found yet is',async()=>{
 let mismatch=0;
 await assert.rejects(authorizeWithRetry({workflow:{authorize:async()=>{mismatch++;throw Error('Lead contact identity mismatch: location')}},store:{get:async()=>({phase:'ready'})},key:'job',sleep:async()=>{}}),/identity mismatch: location/);
 assert.equal(mismatch,1);
 let missing=0;
 const result=await authorizeWithRetry({workflow:{authorize:async()=>{missing++;if(missing<3)throw Error('Lead contact not found yet');return {action:'reply'}}},store:{get:async()=>({phase:'ready'})},key:'job',sleep:async()=>{}});
 assert.equal(result.action,'reply');assert.equal(missing,3);
});
test('persistent errors stop after three attempts and remain visible',async()=>{
 let attempts=0;const failures=[];await assert.rejects(authorizeWithRetry({workflow:{authorize:async()=>{attempts++;throw Error('Database unavailable')}},store:{get:async()=>({phase:'ready'})},key:'test',sleep:async()=>{},onFailure:async f=>failures.push(f)}));assert.equal(attempts,3);assert.equal(failures.at(-1).retrying,false);
});
test('processing, failed delivery and actual human review are not conflated',()=>{
 const now=Date.parse('2026-12-01T17:00:00Z'),job={phase:'ready',created:'2026-12-01T16:59:00Z'};
 assert.equal(automationStatus(job,null,now).needsReview,false);
 assert.equal(automationStatus(job,{detail:'GHL request failed',retrying:false},now).label,'Automatic reply failed');
 assert.equal(automationStatus(job,null,now+300000).label,'Automatic reply delayed');
 assert.equal(automationStatus({...job,phase:'sent'}, {detail:'old error'},now).label,'Automatic reply sent');
});
