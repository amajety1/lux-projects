import {test} from 'node:test';
import assert from 'node:assert/strict';
import {groundedAnswer,parseAudit,LUX_REFERENCE} from '../lib/marketing-grounding.mjs';
test('withholds the observed hallucinated campaign when evidence audit rejects it',async()=>{
 let calls=0;const bad='Target ZIP 20139 with $5 CPC, $10 CPM, a $30 tracking fee and luxgarage.com/roofwrap-test.';
 const r=await groundedAnswer({question:'Plan a $300 roof-wrap test',generate:async m=>{calls++;if(calls===1)return bad;assert.ok(m[1].content.includes(bad));return '{"pass":false,"reason":"Unsupported targeting, costs and URL"}'}});
 assert.equal(calls,1);assert.equal(r.grounding.status,'needs_information');assert.ok(!r.answer.includes('20139'));assert.ok(!r.answer.includes('$5'));assert.match(r.answer,/Which towns/);
});
test('audit errors and malformed or truthy-string decisions fail closed',async()=>{
 for(const result of ['not json','{"pass":"true","reason":"ok"}','{"pass":true}'])assert.equal(parseAudit(result),false);
 let n=0;const r=await groundedAnswer({question:'Invent a guaranteed CPL',generate:async()=>{if(++n===1)return 'Guaranteed $3 CPL';throw Error('provider unavailable')}});assert.equal(r.grounding.status,'needs_information');assert.ok(!r.answer.includes('$3'));
});
test('passes a grounded clarification and includes dated owner facts',async()=>{
 let n=0;const candidate='Which towns should Lux target, and what test duration do you approve?';
 const r=await groundedAnswer({question:'Plan a roof-wrap campaign',generate:async m=>{assert.match(m[0].content,/Historical approximate roof estimate/);return ++n===1?candidate:'{"pass":true,"reason":"Asks for missing inputs"}'}});
 assert.equal(r.answer,candidate);assert.equal(r.grounding.status,'checked');assert.match(JSON.stringify(LUX_REFERENCE),/November 20/);
});
test('ad-copy drafts go through the same evidence gate',async()=>{
 let n=0;const r=await groundedAnswer({copy:true,question:'Write a discount ad',generate:async m=>{if(++n===1){assert.match(m[0].content,/Return ONLY JSON/);return '{"headline":"50% off today"}'}return '{"pass":false,"reason":"Unapproved promotion"}'}});assert.equal(n,1);assert.equal(r.grounding.status,'needs_information');
});
test('code guard catches invented duration and placeholder URL even if reviewer would pass',async()=>{
 const r=await groundedAnswer({question:'Plan a hypothetical $300 campaign',generate:async()=> 'Proposed: $300 over 2 weeks. Book at [verified URL].'});
 assert.equal(r.grounding.status,'needs_information');
});
test('explicit hypothetical arithmetic passes the numeric guard',async()=>{
 let n=0;const r=await groundedAnswer({question:'Hypothetical gross profit $200 and close rate 25%. Calculate CPL.',generate:async()=>++n===1?'Hypothetical: $200 × 25% = $50.':'{"pass":true,"reason":"Explicit inputs and correct arithmetic"}'});
 assert.equal(r.grounding.status,'checked');
});
test('historical roof estimate cannot leak into price-free ad brief',async()=>{
 const r=await groundedAnswer({copy:true,question:'Roof wrap quote campaign; no approved offer',generate:async()=>'{"body":"Approx. $400, request a free quote"}'});assert.equal(r.grounding.status,'needs_information');
});
