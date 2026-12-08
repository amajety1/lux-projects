// Exercises the draft handler the /api/agent-draft route calls. No Yelp or model network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {DRAFT_INTENTS, combineInstructions} from '../lib/draft-intents.mjs';
import {runAgentDraft} from '../lib/agent-draft-run.mjs';

const ACTIVITY = '2026-12-08T15:10:00.000Z';
const SNAPSHOT = '2026-12-08T20:00:00.000Z';
const LEAD = 'lead-draft';

function database() {
 const raw = new DatabaseSync(':memory:');
 raw.exec(`CREATE TABLE cache (key text primary key, value text not null);
CREATE TABLE feedback (id text primary key, conversation_id text not null, text text not null, rating text not null, created text not null, reviewer text not null);
CREATE TABLE attention_queue (id text primary key, value text not null, revision text not null);`);
 const prepare = sql => {
  const stmt = raw.prepare(sql);
  const bound = (...params) => ({
   async all() { return {results: stmt.all(...params)}; },
   async first() { return stmt.get(...params) || null; },
   async run() { const info = stmt.run(...params); return {meta: {changes: info.changes}}; },
  });
  return {bind: (...params) => bound(...params)};
 };
 return {db: {prepare}, raw};
}
function put(raw, key, value) {
 raw.prepare('INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value));
}
function seed(raw, extra = {}) {
 put(raw, 'yelp-thread:' + LEAD, {
  id: 'yelp:' + LEAD,
  leadId: LEAD,
  source: 'live',
  name: 'Ava',
  status: 'Human follow-up',
  updated: SNAPSHOT,
  messages: [
   {role: 'user', content: 'How much to tint a Civic?', eventId: 'm1', at: '2026-12-08T15:00:00.000Z'},
   {role: 'assistant', content: 'All windows are about $400.', eventId: 'm2', at: ACTIVITY},
  ],
  ...extra,
 });
}
function request(intent, expectedUpdated = ACTIVITY) {
 return new Request('https://lux.example/api/agent-draft', {
  method: 'POST',
  headers: {'content-type': 'application/json'},
  body: JSON.stringify({id: 'yelp:' + LEAD, expectedUpdated, instructions: combineInstructions(intent.id, ''), currentDraft: 'Keep this if I edit it.'}),
 });
}
function model() {
 const seen = [];
 const complete = async messages => {
  seen.push(messages);
  return JSON.stringify({reply: 'Still interested in the Civic tint? Which film do you want?', nextActor: 'customer', citations: []});
 };
 return {seen, complete};
}

test('the route uses one draft handler and the inbox keeps an edited reply', () => {
 const route = fs.readFileSync(new URL('../app/api/[action]/route.ts', import.meta.url), 'utf8');
 const adapter = fs.readFileSync(new URL('../lib/agent-draft.ts', import.meta.url), 'utf8');
 const page = fs.readFileSync(new URL('../lib/inbox.html', import.meta.url), 'utf8');
 assert.match(route, /return agentDraft\(req,user\)/);
 assert.doesNotMatch(route, /async\(\)=>\[\]/);
 assert.match(adapter, /runAgentDraft\(req, user, env\.DB/);
 assert.doesNotMatch(adapter, /readThreads/);
 assert.match(page, /expectedUpdated:c\.updated/);
 assert.match(page, /box\.value!==original/);
 assert.match(page, /Your text was kept/);
 for (const intent of DRAFT_INTENTS) assert.match(page, new RegExp(`id:'${intent.id}'`));
});

test('every draft button succeeds when the messages are unchanged, including follow-up', async () => {
 const originalFetch = globalThis.fetch;
 globalThis.fetch = () => { throw new Error('draft generation contacted the network'); };
 try {
  for (const intent of DRAFT_INTENTS) {
   const {db, raw} = database();
   seed(raw);
   const {seen, complete} = model();
   const response = await runAgentDraft(request(intent), {userId: 'sam'}, db, {complete, notes: []});
   const body = await response.json();
   assert.equal(response.status, 200, intent.id + ' ' + body.error);
   assert.equal(body.conversationId, 'yelp:' + LEAD);
   assert.equal(body.expectedUpdated, ACTIVITY);
   assert.equal(body.messageCount, 2);
   assert.equal(body.customerMessagesSent, 0);
   assert.equal(body.crmWrites, 0);
   assert.equal(body.result.dispatchAllowed, false);
   assert.equal(body.result.status, 'awaiting_human_review');
   assert.match(body.result.candidate.reply, /Which film/);
   assert.match(JSON.stringify(seen), new RegExp(intent.instructions.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
   assert.equal(seen.some(batch => batch.some(message => String(message.content || '').includes('Staff note:'))), true);
   const again = await runAgentDraft(request(intent), {userId: 'sam'}, db, {complete, notes: []});
   assert.equal(again.status, 200, intent.id);
   assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM cache WHERE key LIKE 'manual-reply:%' OR key LIKE 'yelp-outbound:%'").get().n, 0);
  }
 } finally { globalThis.fetch = originalFetch; }
});

test('every draft button reports a new message and does not treat metadata as a change', async () => {
 const originalFetch = globalThis.fetch;
 globalThis.fetch = () => { throw new Error('draft generation contacted the network'); };
 try {
  for (const intent of DRAFT_INTENTS) {
   const stale = database();
   seed(stale.raw);
   const quiet = model();
   const wrongClock = await runAgentDraft(request(intent, SNAPSHOT), {userId: 'sam'}, stale.db, {complete: quiet.complete, notes: []});
   assert.equal(wrongClock.status, 409);
   assert.match((await wrongClock.json()).error, /changed/);
   assert.equal(quiet.seen.length, 0);

   const added = database();
   seed(added.raw);
   const incoming = model();
   incoming.complete = async messages => {
    incoming.seen.push(messages);
    put(added.raw, 'yelp-message:' + LEAD + ':m3', {leadId: LEAD, message: {role: 'user', content: 'Can you do Saturday?', eventId: 'm3', at: '2026-12-08T16:00:00.000Z'}});
    return JSON.stringify({reply: 'Still interested in the Civic tint? Which film do you want?', nextActor: 'customer', citations: []});
   };
   const changed = await runAgentDraft(request(intent), {userId: 'sam'}, added.db, {complete: incoming.complete, notes: []});
   const changedBody = await changed.json();
   assert.equal(changed.status, 409, intent.id);
   assert.match(changedBody.error, /new message/);
   assert.equal(changedBody.result, undefined);

   const meta = database();
   seed(meta.raw);
   const noted = model();
   noted.complete = async messages => {
    noted.seen.push(messages);
    put(meta.raw, 'yelp-thread:' + LEAD, {
     id: 'yelp:' + LEAD, leadId: LEAD, source: 'live', name: 'Ava', status: 'Ready to reply', updated: '2026-12-08T21:30:00.000Z',
     messages: [
      {role: 'user', content: 'How much to tint a Civic?', eventId: 'm1', at: '2026-12-08T15:00:00.000Z'},
      {role: 'assistant', content: 'All windows are about $400.', eventId: 'm2', at: ACTIVITY},
     ],
    });
    put(meta.raw, 'follow-up:' + LEAD, {id: 'follow-up:1', leadId: LEAD, status: 'scheduled', dueAt: '2026-12-09T15:00:00.000Z', text: 'Checking in later.', created: ACTIVITY, updated: '2026-12-08T21:30:00.000Z'});
    return JSON.stringify({reply: 'Still interested in the Civic tint? Which film do you want?', nextActor: 'customer', citations: []});
   };
   const metadata = await runAgentDraft(request(intent), {userId: 'sam'}, meta.db, {complete: noted.complete, notes: []});
   const metadataBody = await metadata.json();
   assert.equal(metadata.status, 200, intent.id + ' ' + metadataBody.error);
   assert.equal(metadataBody.expectedUpdated, ACTIVITY);
   assert.equal(metadataBody.result.dispatchAllowed, false);

   const closedDb = database();
   seed(closedDb.raw);
   const closing = model();
   closing.complete = async messages => {
    put(closedDb.raw, 'yelp-thread:' + LEAD, {
     id: 'yelp:' + LEAD, leadId: LEAD, source: 'live', name: 'Ava', status: 'Opted out', updated: SNAPSHOT,
     messages: [
      {role: 'user', content: 'How much to tint a Civic?', eventId: 'm1', at: '2026-12-08T15:00:00.000Z'},
      {role: 'assistant', content: 'All windows are about $400.', eventId: 'm2', at: ACTIVITY},
     ],
    });
    return JSON.stringify({reply: 'Still interested in the Civic tint? Which film do you want?', nextActor: 'customer', citations: []});
   };
   const closed = await runAgentDraft(request(intent), {userId: 'sam'}, closedDb.db, {complete: closing.complete, notes: []});
   assert.equal(closed.status, 409);
   assert.match((await closed.json()).error, /closed/);
  }
 } finally { globalThis.fetch = originalFetch; }
});
