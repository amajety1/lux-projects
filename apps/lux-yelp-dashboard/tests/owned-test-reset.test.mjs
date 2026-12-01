import test from 'node:test';
import assert from 'node:assert/strict';
import {assertOwnedTestReset} from '../lib/yelp-agent/owned-test-reset.mjs';
import {DUMMY} from '../lib/yelp-agent/workflow.mjs';
test('Owned reset cannot operate in production or on a customer',()=>{
 assert.throws(()=>assertOwnedTestReset('production',DUMMY,[]));
 assert.throws(()=>assertOwnedTestReset('test','real-customer',[]));
});
test('Owned reset refuses an uncertain or active send',()=>{
 for(const phase of ['preparing','sending'])assert.throws(()=>assertOwnedTestReset('test',DUMMY,[{key:'agent-job:a',leadId:DUMMY,phase}]));
 for(const status of ['queued','sending','failed'])assert.throws(()=>assertOwnedTestReset('test',DUMMY,[{key:'manual-reply:a',leadId:DUMMY,status}]));
});
test('Owned reset permits cancelled drafts and confirmed deliveries',()=>{
 assert.doesNotThrow(()=>assertOwnedTestReset('test',DUMMY,[{key:'agent-job:a',leadId:DUMMY,phase:'cancelled'},{key:'manual-reply:b',leadId:DUMMY,status:'sent'}]));
});
