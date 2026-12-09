import test from 'node:test';
import assert from 'node:assert/strict';
import {answerQuestion} from '../chatbot/answer.mjs';
import {buildFollowUpRecord, classify, decideClaim, followUpDue, freshConfirmation, inSendWindow, nyParts, obligationFor, planFollowUp, pumpFollowUps, receiptAllowed} from '../lib/yelp-follow-up.mjs';

const quiet = {messages: [{role: 'assistant', content: 'Full car tint is $250.', sentAt: '2026-07-15T14:00:00.000Z'}], paused: false, stopped: false, closed: false};
const price = {confirmedAt: '2026-07-15T14:00:00.000Z', leadId: 'lead', sourceId: 'agent-job:1', sourceKind: 'agent', text: 'Full car tint is $250.', nextActor: 'customer', paused: false, stopped: false, closed: false, enabled: true, now: '2026-07-15T14:00:00.000Z'};

test('six hours inside the New York window stays on that clock time', () => {
 assert.equal(followUpDue('2026-07-15T14:00:00.000Z'), '2026-07-15T20:00:00.000Z');
 assert.equal(followUpDue('2026-07-15T17:59:00.000Z'), '2026-07-15T23:59:00.000Z');
 assert.equal(followUpDue('2026-07-15T07:00:00.000Z'), '2026-07-15T13:00:00.000Z');
 assert.equal(inSendWindow('2026-07-15T13:00:00.000Z'), true);
 assert.equal(inSendWindow('2026-07-16T00:00:00.000Z'), false);
});

test('a deadline before 9 or at 8pm waits until the next 10am', () => {
 assert.equal(followUpDue('2026-07-15T06:00:00.000Z'), '2026-07-15T14:00:00.000Z');
 assert.equal(followUpDue('2026-07-15T18:00:00.000Z'), '2026-07-16T14:00:00.000Z');
 assert.equal(followUpDue('2026-07-15T23:00:00.000Z'), '2026-07-16T14:00:00.000Z');
 for (const due of ['2026-07-15T14:00:00.000Z', '2026-07-16T14:00:00.000Z']) {
  const parts = nyParts(new Date(due));
  assert.equal(parts.hour, 10);
  assert.equal(parts.minute, 0);
 }
});

test('daylight-saving changes use America/New_York wall time', () => {
 assert.equal(followUpDue('2026-03-08T05:30:00.000Z'), '2026-03-08T14:00:00.000Z');
 assert.equal(nyParts(new Date('2026-03-08T11:30:00.000Z')).hour, 7);
 assert.equal(followUpDue('2026-03-08T11:00:00.000Z'), '2026-03-08T17:00:00.000Z');
 assert.equal(followUpDue('2026-11-01T03:30:00.000Z'), '2026-11-01T15:00:00.000Z');
 assert.equal(nyParts(new Date('2026-11-01T15:00:00.000Z')).hour, 10);
});

test('acknowledgments and internal follow-ups do not schedule, including without the exact phrase', () => {
 assert.equal(planFollowUp({...price, text: 'Let me check that for you.', nextActor: ''}).cancelReason, 'lux-owes-action');
 assert.equal(planFollowUp({...price, text: 'Full car tint is $250.', nextActor: 'lux'}).status, 'cancelled');
 assert.equal(obligationFor({handoff: true, text: 'A roof wrap is about $400.'}).reason, 'internal-follow-up');
 assert.equal(planFollowUp({...price, handoff: true, nextActor: ''}).cancelReason, 'internal-follow-up');
 assert.equal(planFollowUp(price).status, 'scheduled');
 assert.equal(planFollowUp({...price, sourceKind: 'manual'}).status, 'scheduled');
 assert.equal(planFollowUp({...price, sourceKind: 'follow-up'}).cancelReason, 'follow-up-reply');
});

test('a delayed replay of an old Yelp reply does not start a follow-up', () => {
 assert.equal(freshConfirmation('2026-07-15T14:00:00.000Z', '2026-07-15T14:20:00.000Z'), '2026-07-15T14:00:00.000Z');
 assert.equal(freshConfirmation('', '2026-07-15T14:20:00.000Z'), '2026-07-15T14:20:00.000Z');
 assert.equal(freshConfirmation('2026-07-14T14:00:00.000Z', '2026-07-15T18:00:00.000Z'), '');
});

test('paused, closed, and pre-rollout replies do not schedule', () => {
 assert.equal(planFollowUp({...price, paused: true}).cancelReason, 'paused');
 assert.equal(planFollowUp({...price, closed: true}).cancelReason, 'closed');
 assert.equal(planFollowUp({...price, stopped: true}).cancelReason, 'closed');
 assert.equal(planFollowUp({...price, enabled: false}).cancelReason, 'before-rollout');
});

test('a customer reply, a newer Lux reply, or a pause cancels before send', () => {
 const record = buildFollowUpRecord(price);
 assert.equal(classify(record, {...quiet, messages: [{role: 'user', content: 'Thanks', at: '2026-07-15T16:00:00.000Z'}]}, '2026-07-15T20:00:00.000Z').reason, 'customer-replied');
 assert.equal(classify(record, {...quiet, messages: [{role: 'assistant', content: 'Updated quote.', sentAt: '2026-07-15T18:00:00.000Z'}]}, '2026-07-15T20:00:00.000Z').reason, 'superseded');
 assert.equal(classify(record, {...quiet, paused: true}, '2026-07-15T20:00:00.000Z').reason, 'paused');
 assert.equal(classify({...record, dueAt: '2026-07-16T00:30:00.000Z'}, quiet, '2026-07-16T00:30:00.000Z').action, 'defer');
 assert.equal(decideClaim({...record, status: 'queued', updated: '2026-07-16T00:00:00.000Z', text: 'Still interested?'}, quiet, '2026-07-16T00:05:00.000Z').action, 'defer');
});

test('concurrent runs send once, and uncertain delivery is reconciled instead of resent', async () => {
 const record = {...buildFollowUpRecord(price), text: 'Still thinking about the tint?'};
 const records = [record];
 let calls = 0;
 const shared = {
  async list() {return records.map(item => ({...item}));},
  async loadContext() {return quiet;},
  async cas(previous, from, patch) {
   if (records[0].status !== from) return null;
   Object.assign(records[0], patch);
   return {...records[0]};
  },
  async deliver() {calls += 1; return true;},
  now: () => '2026-07-15T20:00:00.000Z',
  token: () => 'claim-token',
 };
 await Promise.all([pumpFollowUps(shared), pumpFollowUps(shared)]);
 assert.equal(calls, 1);
 assert.equal(records[0].status, 'queued');
 records[0] = {...buildFollowUpRecord(price), text: 'Still thinking about the tint?'};
 calls = 0;
 await pumpFollowUps({...shared, async deliver() {calls += 1; return false;}});
 assert.equal(records[0].status, 'uncertain');
 await pumpFollowUps({...shared, now: () => '2026-07-15T20:05:00.000Z'});
 assert.equal(calls, 1);
 assert.equal(records[0].status, 'uncertain');
 await pumpFollowUps({...shared, now: () => '2026-07-15T20:20:00.000Z', async loadContext() {return {...quiet, echo: true, echoAt: '2026-07-15T20:06:00.000Z'};}});
 assert.equal(records[0].status, 'sent');
 assert.equal(calls, 1);
});

test('a refused connection retries later and still obeys the send window', async () => {
 const records = [{...buildFollowUpRecord(price), text: 'Still thinking about the tint?'}];
 let calls = 0;
 const book = now => ({
  async list() {return records.map(item => ({...item}));},
  async loadContext() {return quiet;},
  async cas(previous, from, patch) {if (records[0].status !== from) return null; Object.assign(records[0], patch); return {...records[0]};},
  async deliver() {calls += 1; return calls === 1 ? 'rejected' : true;},
  now: () => now,
 });
 await pumpFollowUps(book('2026-07-15T20:00:00.000Z'));
 assert.equal(records[0].status, 'scheduled');
 assert.equal(calls, 1);
 await pumpFollowUps(book('2026-07-16T01:00:00.000Z'));
 assert.equal(calls, 1);
 assert.equal(records[0].dueAt, '2026-07-16T14:00:00.000Z');
 await pumpFollowUps(book('2026-07-16T14:00:00.000Z'));
 assert.equal(calls, 2);
 assert.equal(records[0].status, 'queued');
});

test('an older timer for the same reply turn cannot send beside a newer one', async () => {
 const older = {...buildFollowUpRecord(price), created: '2026-07-15T14:00:00.000Z', text: 'Still thinking about the tint?'};
 const newer = {...buildFollowUpRecord({...price, sourceId: 'agent-job:2', confirmedAt: '2026-07-15T16:00:00.000Z'}), created: '2026-07-15T16:00:00.000Z', text: 'Still thinking about the tint?'};
 const records = [older, newer];
 const sent = [];
 await pumpFollowUps({
  async list() {return records.map(item => ({...item}));},
  async loadContext() {return quiet;},
  async cas(previous, from, patch) {const current = records.find(item => item.id === previous.id); if (!current || current.status !== from) return null; Object.assign(current, patch); return {...current};},
  async deliver(record) {sent.push(record.id); return true;},
  now: () => '2026-07-16T14:00:00.000Z',
 });
 assert.deepEqual(sent, [newer.id]);
 assert.equal(older.status, 'cancelled');
 assert.equal(older.cancelReason, 'superseded');
 assert.equal(newer.status, 'queued');
});

test('completed and not-yet-due follow-ups do not load conversation context', async () => {
 const sent = {...buildFollowUpRecord(price), status: 'sent', text: 'Still thinking about the tint?'};
 const future = {...buildFollowUpRecord({...price, sourceId: 'agent-job:later'}), dueAt: '2026-07-20T14:00:00.000Z', text: 'Still thinking about the tint?'};
 let loads = 0;
 await pumpFollowUps({
  async list() {return [sent, future];},
  async loadContext() {loads += 1; return quiet;},
  async cas() {throw new Error('terminal follow-ups are not rewritten');},
  async deliver() {throw new Error('terminal follow-ups are not sent');},
  now: () => '2026-07-15T20:00:00.000Z',
 });
 assert.equal(loads, 0);
});

test('a missed receipt becomes a visible failure and is not sent again', async () => {
 const records = [{...buildFollowUpRecord(price), status: 'uncertain', text: 'Still thinking about the tint?', updated: '2026-07-15T20:00:00.000Z'}];
 let calls = 0;
 await pumpFollowUps({
  async list() {return records.map(item => ({...item}));},
  async loadContext() {return quiet;},
  async cas(previous, from, patch) {if (records[0].status !== from) return null; Object.assign(records[0], patch); return {...records[0]};},
  async deliver() {calls += 1; return true;},
  now: () => '2026-07-15T20:16:00.000Z',
 });
 assert.equal(records[0].status, 'failed');
 assert.match(records[0].error, /not sent again/);
 assert.equal(calls, 0);
 assert.equal(receiptAllowed(records[0], {businessId: '0-r19KGUxshc2l7Z2_8alw', leadId: 'lead', replyHash: 'nope', yelpSuccess: true}), false);
});

function remindsAboutPendingOffer(request) {
 const system = String(request[0]?.content || '');
 const packed = request.length === 2 && String(request[1]?.content || '').trim().startsWith('{');
 const conversation = packed ? JSON.parse(request[1].content).conversation : request.slice(1).filter(message => message.role === 'user' || message.role === 'assistant');
 const last = [...conversation].reverse().find(message => message.role === 'assistant')?.content || '';
 const stays = /stay on the decision/i.test(system);
 const jumpsAhead = /ask one short next question|which film or which windows/i.test(system);
 if (!stays || jumpsAhead) return JSON.stringify({reply: 'Hey, just checking in—how dark would you like the tint to be?', nextActor: 'customer', citations: []});
 const price = [...last.matchAll(/\$\d[\d,]*/g)].at(-1)?.[0] || '';
 const scope = /front door windows/i.test(last) ? 'the front windows' : 'that option';
 return JSON.stringify({reply: `Hey, any thoughts on the ${price} option for ${scope}?`.replace(/\s+/g, ' '), nextActor: 'customer', citations: []});
}
function stillTheOffer(reply) {
 assert.match(reply, /149/);
 assert.match(reply, /front windows/i);
 assert.doesNotMatch(reply, /dark|shade|how dark|schedule|book|appointment|civic|honda|—|–|just checking in|certainly/i);
}

test('a quiet customer is reminded of the unanswered front-window offer, not asked a new job question', async () => {
 const offer = 'Full-car tint is above your $150–$175 budget, but we can tint just the two front door windows with MEGAMAX Nano Ceramic for $149 total. Would that work for you?';
 const messages = [
  {role: 'user', content: 'My budget is $150 to $175 for full car tint on my Honda Civic.', sentAt: '2026-12-08T15:00:00.000Z'},
  {role: 'assistant', content: offer, sentAt: '2026-12-08T15:05:00.000Z'},
 ];
 const record = {...buildFollowUpRecord({confirmedAt: '2026-12-08T15:05:00.000Z', leadId: 'socko', sourceId: 'agent-job:socko', sourceKind: 'agent', text: offer, nextActor: 'customer', enabled: true, now: '2026-12-08T15:05:00.000Z'}), text: ''};
 const records = [record];
 const due = followUpDue(record.sourceSentAt);
 await pumpFollowUps({
  async list() {return records.map(item => ({...item}));},
  async loadContext() {return {messages, paused: false, stopped: false, closed: false};},
  async cas(previous, from, patch) {if (records[0].status !== from) return null; Object.assign(records[0], patch); return {...records[0]};},
  async complete(request) {return remindsAboutPendingOffer(request);},
  async deliver() {return true;},
  now: () => due,
 });
 assert.equal(records[0].status, 'queued');
 stillTheOffer(records[0].text);
 const drafted = await answerQuestion({messages, notes: [{file: 'tint.md', text: 'Front door windows can be priced from the sheet.'}], complete: remindsAboutPendingOffer});
 stillTheOffer(drafted.reply);
});
