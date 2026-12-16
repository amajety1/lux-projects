import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {SCHEMA} from '../lib/inbox-schema.mjs';
import {FOLLOW_UP_SQL, advanceInboxBackfill, actionableFollowUps, drainDirty, ensureInboxSchema, listInbox, loadLeadConversation, notificationChanges, projectLead, readChanges, readThread} from '../lib/inbox-feed.mjs';
import {InboxEvents, socketAllowed} from '../lib/inbox-events.mjs';
import {BUSINESS, hash} from '../lib/yelp-reply-policy.mjs';
import {staffSmsBody, staffSmsKey} from '../lib/staff-sms.mjs';

function database() {
 const raw = new DatabaseSync(':memory:');
 raw.exec(`CREATE TABLE cache (key text primary key, value text not null);
CREATE TABLE feedback (id text primary key, conversation_id text not null, text text not null, rating text not null, created text not null, reviewer text not null);
CREATE TABLE attention_queue (id text primary key, value text not null, revision text not null);`);
 const stats = {queries: [], rows: 0, reads: 0, writes: 0};
 const prepare = sql => {
  const stmt = raw.prepare(sql);
  const bound = (...params) => ({
   async all() {
    const results = stmt.all(...params);
    stats.queries.push(sql);
    stats.reads += results.length;
    stats.rows += results.length;
    return {results};
   },
   async first() {
    const row = stmt.get(...params);
    stats.queries.push(sql);
    stats.reads += row ? 1 : 0;
    stats.rows += row ? 1 : 0;
    return row || null;
   },
   async run() {
    const info = stmt.run(...params);
    stats.queries.push(sql);
    stats.writes += info.changes || 0;
    stats.rows += info.changes || 0;
    return {meta: {changes: info.changes}};
   },
  });
  return {bind: (...params) => bound(...params)};
 };
 const db = {
  prepare,
  exec(sql) {raw.exec(sql);},
  async batch(statements) {
   raw.exec('BEGIN');
   try {
    for (const statement of statements) await statement.run();
    raw.exec('COMMIT');
   } catch (error) {
    try {raw.exec('ROLLBACK');} catch { /* the guard trigger already rolled back */ }
    throw error;
   }
  },
 };
 raw.exec(SCHEMA.join(';\n') + ';');
 return {db, raw, stats};
}

function put(raw, key, value) {
 raw.prepare('INSERT INTO cache(key,value) VALUES(?,?)').run(key, JSON.stringify(value));
}

test('inbox setup sends each statement on its own', async () => {
 const raw = new DatabaseSync(':memory:');
 raw.exec(`CREATE TABLE cache (key text primary key, value text not null);
CREATE TABLE feedback (id text primary key, conversation_id text not null, text text not null, rating text not null, created text not null, reviewer text not null);
CREATE TABLE attention_queue (id text primary key, value text not null, revision text not null);`);
 const db = {
  prepare(sql) {
   const stmt = raw.prepare(sql);
   return {bind() {return {async run() {stmt.run();}, async first() {return stmt.get() || null;}};}};
  },
  exec() {throw new Error('schema setup must not use exec');},
 };
 await ensureInboxSchema(db);
 assert.equal(raw.prepare("SELECT name FROM sqlite_master WHERE name='cache_lead'").get().name, 'cache_lead');
 assert.equal(raw.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name='inbox_guard_check'").get().name, 'inbox_guard_check');
});

test('the migration matches the runtime schema', () => {
 const file = fs.readFileSync(new URL('../drizzle/0005_inbox_feed.sql', import.meta.url), 'utf8');
 const expected = SCHEMA.map(sql => sql.trim().replace(/;\s*$/, '') + ';').join('\n--> statement-breakpoint\n') + '\n';
 assert.equal(file, expected);
 const page = fs.readFileSync(new URL('../lib/inbox.html', import.meta.url), 'utf8');
 assert.equal(fs.readFileSync(new URL('../lib/inbox-html.ts', import.meta.url), 'utf8'), 'export default ' + JSON.stringify(page) + ';\n');
});

test('one conversation read does not scan unrelated cache rows', async () => {
 const {db, raw, stats} = database();
 for (let i = 0; i < 400; i++) put(raw, 'noise:' + i, {note: 'unrelated'});
 put(raw, 'yelp-thread:lead-a', {id: 'yelp:lead-a', leadId: 'lead-a', source: 'live', name: 'Ava', messages: [{role: 'user', content: 'Tint?', eventId: 'a1', at: '2026-12-07T15:00:00.000Z', attachments: [{url: 'https://s3-media0.fl.yelpcdn.com/photo.jpg'}]}], updated: '2026-12-07T15:00:00.000Z'});
 put(raw, 'yelp-message:lead-a:a1', {leadId: 'lead-a', message: {role: 'user', content: 'Tint?', eventId: 'a1', at: '2026-12-07T15:00:00.000Z', attachments: [{url: 'https://s3-media0.fl.yelpcdn.com/photo.jpg'}]}});
 put(raw, 'agent-job:job-a', {key: 'agent-job:job-a', leadId: 'lead-a', phase: 'sent', reply: 'We can do that Tuesday.', eventId: 'a1', created: '2026-12-07T15:05:00.000Z', sentAt: '2026-12-07T15:06:00.000Z'});
 put(raw, 'follow-up:done', {id: 'follow-up:done', leadId: 'lead-a', status: 'sent', text: 'Checking in.', created: '2026-12-07T15:06:00.000Z', updated: '2026-12-07T21:00:00.000Z', sentAt: '2026-12-07T21:00:00.000Z'});
 put(raw, 'follow-up:open', {id: 'follow-up:open', leadId: 'lead-b', status: 'scheduled', dueAt: '2026-12-08T15:00:00.000Z', created: '2026-12-07T16:00:00.000Z', updated: '2026-12-07T16:00:00.000Z'});
 const broad = raw.prepare("SELECT key FROM cache WHERE key LIKE 'yelp-thread:%' OR key LIKE 'yelp-message:%' OR key LIKE 'agent-job:%' OR key LIKE 'follow-up:%' OR key LIKE 'noise:%'").all();
 assert.ok(broad.length >= 404);
 const narrowPlan = raw.prepare("EXPLAIN QUERY PLAN SELECT c.key FROM cache c JOIN cache_lead l ON l.cache_key=c.key WHERE l.lead_id=?").all('lead-a');
 assert.match(narrowPlan.map(row => row.detail).join('\n'), /cache_lead/);
 const narrow = raw.prepare('SELECT c.key AS key FROM cache c JOIN cache_lead l ON l.cache_key=c.key WHERE l.lead_id=?').all('lead-a');
 assert.deepEqual(narrow.map(row => row.key).sort(), ['agent-job:job-a', 'follow-up:done', 'yelp-message:lead-a:a1', 'yelp-thread:lead-a']);
 stats.queries = [];
 stats.rows = 0;
 const chat = await loadLeadConversation(db, 'lead-a');
 assert.equal(chat.customerName || chat.name, 'Ava');
 assert.deepEqual(chat.messages.map(message => message.content), ['Tint?', 'We can do that Tuesday.', 'Checking in.']);
 assert.equal(chat.messages[0].at, '2026-12-07T15:00:00.000Z');
 assert.equal(chat.messages[0].attachments[0].url, 'https://s3-media0.fl.yelpcdn.com/photo.jpg');
 assert.equal(chat.messages.at(-1).content, 'Checking in.');
 assert.equal(stats.queries.some(sql => /LIKE 'yelp-thread:%'/.test(sql) || /LIKE 'noise:%'/.test(sql)), false);
 assert.ok(stats.rows < 20);
 const sent = raw.prepare('SELECT cache_key FROM follow_up_open').all();
 assert.deepEqual(sent.map(row => row.cache_key), ['follow-up:open']);
 const followPlan = raw.prepare('EXPLAIN QUERY PLAN ' + FOLLOW_UP_SQL).all('2026-12-08T15:00:00.000Z', '2026-12-08T15:00:00.000Z');
 assert.match(followPlan.map(row => row.detail).join('\n'), /follow_up_open/);
 const due = await actionableFollowUps(db, '2026-12-07T16:30:00.000Z');
 assert.equal(due.length, 0);
 const later = await actionableFollowUps(db, '2026-12-08T15:00:00.000Z');
 assert.equal(later.length, 1);
 assert.equal(later[0].id, 'follow-up:open');
});

test('a committed write survives a missed notification and does not resend', async () => {
 const {db: store, raw} = database();
 put(raw, 'yelp-thread:lead-a', {id: 'yelp:lead-a', leadId: 'lead-a', source: 'live', name: 'Ava', messages: [{role: 'user', content: 'Saturday?', eventId: 'm1', at: '2026-12-07T15:00:00.000Z'}], updated: '2026-12-07T15:00:00.000Z'});
 const change = await projectLead(store, 'lead-a');
 assert.equal(change.revision, 1);
 const notified = [];
 const env = {INBOX_EVENTS: {idFromName() {return 'id';}, get() {return {async fetch() {throw new Error('socket fan-out is down');}}}}};
 const {notifyInbox} = await import('../lib/inbox-feed.mjs');
 assert.equal(await notifyInbox(env, [change]), false);
 const caught = await readChanges(store, 0);
 assert.equal(caught.changes.length, 1);
 assert.equal(caught.conversations[0].leadId, 'lead-a');
 assert.deepEqual(notificationChanges([change]), [{seq: change.seq, leadId: 'lead-a', revision: 1, kind: 'conversation'}]);
 assert.equal(JSON.stringify(notificationChanges([change])).includes('Saturday'), false);
 const again = await projectLead(store, 'lead-a');
 assert.equal(again, null);
 assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM cache WHERE key LIKE 'yelp-message:%'").get().n, 0);
});

test('staff SMS receipts appear beside their Yelp reply without changing the transcript', async () => {
 const {db, raw} = database();
 const leadId = 'lead-a';
 const eventId = 'message-a';
 const at = '2026-12-16T12:34:33.425Z';
 const reply = 'We’ll check the cleanup price.';
 const question = 'Does cleaning leftover tint adhesive cost extra?';
 const job = 'agent-job:' + hash(JSON.stringify([BUSINESS, leadId, eventId]));
 const receipt = staffSmsKey(leadId, eventId);
 const message = staffSmsBody(leadId, question);
 put(raw, 'yelp-thread:' + leadId, {leadId, source: 'live', messages: [
  {role: 'user', eventId, at: '2026-12-16T12:34:00Z', content: 'There’s a little residue.'},
  {role: 'assistant', eventId: 'imported-reply', at, content: reply},
 ]});
 put(raw, job, {leadId, eventId, phase: 'sent', reply, sentAt: at, staffQuestion: question});
 const initial = await projectLead(db, leadId);
 assert.equal((await readThread(db, leadId)).messages[1].staffSms, undefined);

 // Legacy receipts saved the status and ID without the text or indexed lead id.
 put(raw, receipt, {status: 'accepted', at, messageId: 'sms-1'});
 let thread = await readThread(db, leadId);
 assert.equal(thread.conversation.revision, initial.revision);
 assert.deepEqual(thread.messages[1].staffSms, [{status: 'accepted', message}]);
 assert.equal(thread.messages[0].staffSms, undefined);

 const sentAt = '2026-12-16T12:34:34.167Z';
 raw.prepare('UPDATE cache SET value=? WHERE key=?').run(JSON.stringify({status: 'accepted', leadId, at: sentAt, message, messageId: 'sms-1'}), receipt);
 const [change] = await drainDirty(db);
 assert.equal(change.revision, initial.revision + 1);
 thread = await readThread(db, leadId);
 assert.deepEqual(thread.messages[1].staffSms, [{status: 'accepted', at: sentAt, message}]);
 assert.equal(thread.conversation.activityAt, at);
 assert.equal((await loadLeadConversation(db, leadId)).messages[1].staffSms, undefined);
 assert.equal(JSON.stringify(await listInbox(db)).includes(question), false);
});

test('two dashboards, a reconnect, and an expired cursor see the same conversation', async () => {
 const {db, raw, stats} = database();
 put(raw, 'yelp-thread:lead-a', {id: 'yelp:lead-a', leadId: 'lead-a', source: 'live', name: 'Ava', messages: [{role: 'user', content: 'Hello', eventId: 'm1', at: '2026-12-07T15:00:00.000Z'}], updated: '2026-12-07T15:00:00.000Z'});
 await projectLead(db, 'lead-a');
 put(raw, 'manual-reply:1', {id: 'manual-reply:1', leadId: 'lead-a', conversationId: 'yelp:lead-a', status: 'sent', text: 'See you Tuesday.', created: '2026-12-07T16:00:00.000Z', updated: '2026-12-07T16:00:00.000Z', sentAt: '2026-12-07T16:00:00.000Z'});
 const second = await drainDirty(db, 10);
 assert.equal(second.length, 1);
 const firstClient = await readChanges(db, 0);
 const secondClient = await readChanges(db, firstClient.changes[0].seq);
 assert.equal(secondClient.changes[0].revision, 2);
 assert.equal(secondClient.conversations[0].revision, 2);
 const page = await listInbox(db, {limit: 10});
 const plan = raw.prepare("EXPLAIN QUERY PLAN SELECT lead_id FROM inbox_summary WHERE source=? ORDER BY activity_at DESC, lead_id DESC LIMIT ?").all('live', 10);
 assert.match(plan.map(row => row.detail).join('\n'), /inbox_summary/);
 const thread = await readThread(db, 'yelp:lead-a');
 assert.equal(thread.messages.at(-1).content, 'See you Tuesday.');
 assert.equal(thread.jobs[0].text, 'See you Tuesday.');
 stats.queries = [];
 stats.rows = 0;
 const idle = await readChanges(db, page.changeCursor);
 assert.deepEqual(idle.changes, []);
 assert.equal(stats.queries.some(sql => sql.includes('FROM cache')), false);
 const expired = await readChanges(db, 0);
 for (let i = 0; i < 199; i++) raw.prepare('INSERT INTO inbox_change(lead_id,revision,kind,at) VALUES(?,?,?,?)').run('lead-a', 2, 'conversation', '2026-12-07T16:00:00.000Z');
 const snapshot = await readChanges(db, 0);
 assert.equal(snapshot.expired, true);
 assert.equal(snapshot.conversations.length, 1);
 assert.ok(snapshot.cursor > expired.cursor);
});

test('backfill is resumable and does not send or repeat after it finishes', async () => {
 const {db, raw, stats} = database();
 put(raw, 'conversations', {updated: '2026-12-01T00:00:00.000Z', conversations: [{id: 'yelp:old', leadId: 'old', source: 'live', name: 'Old Customer', messages: [{role: 'user', content: 'Old tint question', eventId: 'old-1'}], updated: '2026-12-01T00:00:00.000Z'}]});
 put(raw, 'follow-up:old', {id: 'follow-up:old', leadId: 'old', status: 'cancelled', created: '2026-12-01T00:00:00.000Z', updated: '2026-12-01T00:00:00.000Z'});
 const first = await advanceInboxBackfill(db, {keyLimit: 1, rounds: 1});
 assert.equal(first.done, false);
 const done = await advanceInboxBackfill(db, {keyLimit: 50, rounds: 8});
 assert.equal(done.done, true);
 const page = await listInbox(db, {});
 assert.equal(page.conversations[0].leadId, 'old');
 assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM follow_up_open").get().n, 0);
 const before = raw.prepare('SELECT COUNT(*) AS n FROM cache').get().n;
 stats.queries = [];
 const repeat = await advanceInboxBackfill(db, {keyLimit: 50, rounds: 4});
 assert.equal(repeat.done, true);
 assert.equal(repeat.processed, 0);
 assert.equal(stats.queries.some(sql => sql.includes("key>?")), false);
 assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM cache').get().n, before);
});

test('indexed reads, a status change, and a stale projection stay bounded', async () => {
 const {db, raw, stats} = database();
 for (let i = 0; i < 500; i++) put(raw, 'noise:' + i, {note: i});
 for (const lead of ['a', 'b', 'c']) put(raw, 'yelp-thread:' + lead, {id: 'yelp:' + lead, leadId: lead, source: 'live', name: lead, messages: [{role: 'user', content: 'Hi ' + lead, eventId: lead, at: '2026-12-07T15:0' + lead.charCodeAt(0) % 10 + ':00.000Z'}], updated: '2026-12-07T15:00:00.000Z'});
 const broad = raw.prepare("SELECT key FROM cache WHERE key LIKE 'yelp-thread:%' OR key LIKE 'yelp-message:%' OR key LIKE 'agent-job:%' OR key LIKE 'manual-reply:%' OR key LIKE 'follow-up:%' OR key LIKE 'agent-incoming:%'").all();
 const broadPlan = raw.prepare("EXPLAIN QUERY PLAN SELECT key FROM cache WHERE key LIKE 'yelp-thread:%' OR key LIKE 'yelp-message:%' OR key LIKE 'agent-job:%'").all().map(row => row.detail).join('\n');
 assert.match(broadPlan, /SCAN cache/);
 assert.equal(broad.length, 3);
 await drainDirty(db, 10);
 const snap = () => ({queries: stats.queries.length, reads: stats.reads, writes: stats.writes, sql: stats.queries.slice()});
 const reset = () => {stats.queries = []; stats.reads = 0; stats.writes = 0; stats.rows = 0;};
 const planOf = sql => raw.prepare('EXPLAIN QUERY PLAN ' + sql).all().map(row => row.detail).join('\n');
 reset();
 const page = await listInbox(db, {limit: 40});
 const initial = snap();
 assert.equal(initial.writes, 0);
 assert.equal(initial.sql.some(sql => sql.includes('FROM cache')), false);
 assert.match(planOf(initial.sql.find(sql => sql.includes('FROM inbox_summary'))), /SEARCH inbox_summary USING INDEX inbox_summary_activity/);
 reset();
 const thread = await readThread(db, 'yelp:a');
 const opened = snap();
 assert.equal(thread.messages.at(-1).content, 'Hi a');
 assert.equal(opened.writes, 0);
 assert.match(planOf(opened.sql.find(sql => sql.includes('FROM inbox_message'))), /SEARCH inbox_message/);
 const rangePlan = raw.prepare('EXPLAIN QUERY PLAN SELECT key FROM cache WHERE key>=? AND key<?').all('yelp-message:a:', 'yelp-message:a;').map(row => row.detail).join('\n');
 assert.match(rangePlan, /SEARCH cache/);
 assert.doesNotMatch(rangePlan, /SCAN cache/);
 reset();
 const idle = await readChanges(db, page.changeCursor);
 const catchUp = snap();
 assert.deepEqual(idle.changes, []);
 assert.equal(catchUp.writes, 0);
 assert.equal(catchUp.sql.some(sql => sql.includes('FROM cache')), false);
 reset();
 raw.prepare("UPDATE cache SET value=json_set(value, '$.messages', json_insert(json_extract(value, '$.messages'), '$[#]', json(?))) WHERE key=?").run(JSON.stringify({role: 'user', content: 'Saturday morning', eventId: 'a2', at: '2026-12-07T16:00:00.000Z'}), 'yelp-thread:a');
 const changes = await drainDirty(db, 10);
 const oneChange = snap();
 assert.equal(changes.length, 1);
 assert.equal(changes[0].leadId, 'a');
 assert.ok(oneChange.reads < 40, 'one change read ' + oneChange.reads + ' rows');
 const before = raw.prepare('SELECT activity_at, revision FROM inbox_summary WHERE lead_id=?').get('a');
 raw.prepare('INSERT INTO attention_queue(id, value, revision) VALUES(?,?,?)').run('yelp:a', JSON.stringify({id: 'yelp:a', status: 'claimed', revision: 1, reason: 'Review the reply'}), '1');
 reset();
 const status = await drainDirty(db, 10);
 const after = raw.prepare('SELECT activity_at, revision FROM inbox_summary WHERE lead_id=?').get('a');
 assert.equal(status.length, 1);
 assert.equal(after.activity_at, before.activity_at);
 assert.equal(Number(after.revision), Number(before.revision) + 1);
 raw.prepare('INSERT INTO inbox_clock(lead_id, tick) VALUES(?, ?) ON CONFLICT(lead_id) DO UPDATE SET tick=excluded.tick').run('a', 50);
 let stale = false;
 raw.exec('BEGIN');
 try {
  raw.prepare('INSERT INTO inbox_guard(lead_id, tick) VALUES(?, ?)').run('a', 1);
  raw.exec('COMMIT');
 } catch (error) {
  stale = /stale inbox projection/.test(String(error));
  try {raw.exec('ROLLBACK');} catch { /* the guard already rolled the transaction back */ }
 }
 assert.equal(stale, true);
 assert.equal(raw.prepare('SELECT revision FROM inbox_summary WHERE lead_id=?').get('a').revision, after.revision);
 console.log(JSON.stringify({cacheRows: raw.prepare('SELECT COUNT(*) AS n FROM cache').get().n, broadRows: broad.length, initial: {queries: initial.queries, reads: initial.reads, writes: initial.writes}, opened: {queries: opened.queries, reads: opened.reads, writes: opened.writes}, catchUp: {queries: catchUp.queries, reads: catchUp.reads, writes: catchUp.writes}, oneChange: {queries: oneChange.queries, reads: oneChange.reads, writes: oneChange.writes}}));
});

test('sockets require a session and an allowed origin, and notices carry no transcript', async () => {
 assert.equal(socketAllowed({user: null, origin: 'https://lux.test', targetOrigin: 'https://lux.test'}).status, 401);
 assert.equal(socketAllowed({user: {userId: 'lux'}, origin: 'https://evil.test', targetOrigin: 'https://lux.test'}).status, 403);
 const sockets = [];
 const state = {acceptWebSocket(ws) {sockets.push(ws);}, getWebSockets() {return sockets;}};
 globalThis.WebSocketPair = class {constructor() {const sent = []; const ws = {sent, send(data) {sent.push(data);}, close(code) {this.code = code;}, serializeAttachment(value) {this.attachment = value;}, deserializeAttachment() {return this.attachment || {};}}; this[0] = ws; this[1] = ws;}};
 const room = new InboxEvents(state, {});
 const response = await room.fetch(new Request('https://inbox.internal/connect?expires=2099-01-01T00:00:00.000Z&session=abc', {headers: {Upgrade: 'websocket'}}));
 assert.equal(response.status, 101);
 await room.fetch(new Request('https://inbox.internal/notify', {method: 'POST', body: JSON.stringify({changes: [{seq: 4, leadId: 'lead-a', revision: 2, kind: 'conversation'}]})}));
 assert.equal(sockets[0].sent[0], JSON.stringify({type: 'changes', changes: [{seq: 4, leadId: 'lead-a', revision: 2, kind: 'conversation'}]}));
 await room.fetch(new Request('https://inbox.internal/logout', {method: 'POST', body: JSON.stringify({session: 'abc'})}));
 assert.equal(sockets[0].code, 4001);
});
