import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {locateEvidence} from '../lib/yelp-agent/pricing-source.mjs';
import {askWithEvidence} from '../lib/yelp-agent/local-ask.mjs';

const pricing = JSON.parse(readFileSync(new URL('../lib/yelp-agent/pricing.json', import.meta.url), 'utf8'));
const quote = 'Full car, excludes front windshield and sunroof: $250 / $400 / $500.';
const candidate = {action:'reply', reply:'Full car tint runs about $250, $400, or $500 depending on the film, and that excludes the front windshield and sunroof.', handoff:false, handoffReason:'', understood:{vehicle:'', request:'tint', scope:'full car', missing:[]}, evidence:[{quote, application:'Direct full-car tint anchors for the three films.'}]};

test('the full pricing snapshot is injected into the draft prompt', async () => {
 let context;
 const result = await askWithEvidence({
  messages:[{role:'user', content:'How much is full car ceramic tint?'}],
  pricing,
  complete: async messages => { context = JSON.parse(messages[1].content); return JSON.stringify(candidate); },
  reviewComplete: async () => JSON.stringify({pass:true, failures:[]}),
 });
 assert.equal(context.pricingDocument, pricing);
 assert.ok(pricing.length < 12000);
 assert.match(context.pricingDocument, /Full car, excludes front windshield and sunroof: \$250 \/ \$400 \/ \$500/);
 assert.match(result.answer, /\$250/);
 assert.equal(result.cited.length, 1);
 assert.equal(result.cited[0].verified, true);
 assert.equal(result.cited[0].section, 'TINT');
 assert.equal(result.cited[0].quote, quote);
 assert.equal(result.dispatchAllowed, false);
 assert.equal(locateEvidence('this sentence is not in the price list', pricing).verified, false);
});
