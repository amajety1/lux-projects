import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {LOCATION} from '../lib/yelp-agent/ghl-client.mjs';
import {ACTIVITY_SQL, createActivity, loadActivity, redact, saveActivity} from '../lib/agent-activity.mjs';
import {createTestSession, runTestTurn} from '../lib/agent-test/run.mjs';

const NOW = '2026-12-08T15:00:00.000Z';
const OFFER = 'Window tint Wednesday at 4:00 PM. My phone is 202-555-0134 and email is pat@example.com.';

function database() {
 const raw = new DatabaseSync(':memory:');
 const prepare = sql => {
  const stmt = raw.prepare(sql);
  const bound = (...params) => ({
   async run() { return {meta: {changes: stmt.run(...params).changes}}; },
   async first() { return stmt.get(...params) || null; },
   async all() { return {results: stmt.all(...params)}; },
  });
  return {bind: (...params) => bound(...params), async run(...params) { return bound(...params).run(); }};
 };
 return {raw, prepare};
}
function complete(messages) {
 const system = String(messages[0]?.content || '');
 const last = String(messages.at(-1)?.content || '');
 if (system.includes('LUX_INTERPRET_V1')) {
  const latest = JSON.parse(last).conversation.filter(message => message.role === 'user').at(-1).content;
  if (/yes book it|try again/i.test(latest)) return JSON.stringify({scheduling: true, availability: {intent: 'book'}});
  return JSON.stringify({scheduling: true, service: {key: 'tint', evidence: 'Window tint'}, phone: {value: '202-555-0134', whose: 'customer', evidence: '202-555-0134'}, email: {value: 'pat@example.com', whose: 'customer', evidence: 'pat@example.com'}, preference: {date: '2026-12-09', time: '16:00', evidence: '4:00 PM'}});
 }
 if (system.includes('LUX_SCHEDULE_REPLY_V1')) return JSON.stringify({reply: "I don't have that appointment confirmed."});
 return JSON.stringify({reply: 'Window tint for a Civic starts at $119.'});
}
function http(status, body) {
 return new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});
}
function ghl() {
 const calls = [];
 const fetchImpl = async (url, init = {}) => {
  const method = init.method || 'GET';
  calls.push({url, method});
  const path = new URL(url).pathname;
  if (path === '/contacts/search') return http(200, {contacts: []});
  if (path === '/calendars/events') return http(200, {events: []});
  if (path.endsWith('/free-slots')) return http(200, {'2026-12-09': {slots: ['2026-12-09T21:00:00.000Z']}});
  if (path === '/calendars/schedules/search') return http(404, {message: 'not found'});
  if (/^\/calendars\/[^/]+$/.test(path)) return http(200, {calendar: {id: decodeURIComponent(path.split('/')[2]), locationId: LOCATION}});
  if (/^\/contacts\/[^/]+\/notes$/.test(path)) return http(200, {notes: []});
  if (/^\/contacts\/[^/]+$/.test(path)) return http(404, {message: 'not found'});
  throw new Error('unexpected live call ' + method + ' ' + path);
 };
 return {calls, fetchImpl};
}
function bookingStep(activity) {
 return (activity?.steps || []).filter(step => step.kind === 'booking').at(-1) || null;
}
async function turn(state, text, remote) {
 return runTestTurn(state, {text, token: 'test-token-secret', fetchImpl: remote.fetchImpl, complete, now: () => NOW, pause: async () => {}});
}

test('activity text drops contact details and secrets', () => {
 const hidden = redact('Email pat@example.com, phone 202-555-0134, bearer abcdefghijklmnop');
 assert.equal(hidden.includes('pat@example.com'), false);
 assert.equal(hidden.includes('202-555-0134'), false);
 assert.equal(hidden.includes('abcdefghijklmnop'), false);
});

test('trace details are stored apart from the summary row', async () => {
 const db = database();
 const activity = createActivity({scope: 'lead:sample', eventId: 'reply:event-1', agentVersion: 'test', at: NOW});
 activity.understand({intent: 'book', service: 'tint', date: '2026-12-09', minutes: 960, phonePresent: true, emailPresent: true});
 activity.step({name: 'Booking', kind: 'booking', outcome: 'simulated', booking: 'simulated', transport: 'simulated', result: 'Simulated successfully.'});
 const record = activity.export();
 await saveActivity(db, record);
 const summary = db.raw.prepare('SELECT summary_json FROM agent_activity WHERE id=?').get(record.id);
 assert.equal(summary.summary_json.includes('Simulated successfully'), false);
 const loaded = await loadActivity(db, {id: record.id, scope: 'lead:sample'});
 assert.equal(loaded.steps.at(-1).result, 'Simulated successfully.');
 assert.equal(await loadActivity(db, {id: record.id, scope: 'test:other'}), null);
 assert.equal(db.raw.prepare("SELECT name FROM sqlite_master WHERE name='agent_activity_detail'").get().name, 'agent_activity_detail');
 assert.equal(ACTIVITY_SQL.some(sql => sql.includes('detail_json')), true);
 const feed = fs.readFileSync(new URL('../lib/inbox-feed.mjs', import.meta.url), 'utf8');
 assert.equal(feed.includes('agent_activity'), false);
});

test('old activity rows are dropped on the next save', async () => {
 const db = database();
 let kept = '';
 for (let index = 0; index < 41; index++) {
  const activity = createActivity({scope: 'lead:sample', eventId: 'reply:event-' + index, agentVersion: 'test', at: new Date(Date.parse(NOW) + index * 1000).toISOString()});
  activity.step({name: 'Booking', kind: 'booking', outcome: 'not-attempted', booking: 'not-attempted', result: 'row ' + index});
  const record = activity.export();
  if (index === 40) kept = record.id;
  await saveActivity(db, record);
 }
 assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM agent_activity').get().n, 40);
 assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM agent_activity_detail').get().n, 40);
 assert.ok(db.raw.prepare('SELECT id FROM agent_activity WHERE id=?').get(kept));
});

test('yes after the offered Wednesday time simulates a booking, and a retry does not send another request', async () => {
 const remote = ghl();
 const state = createTestSession({owner: 'sam', mode: 'simulated', outcome: 'success', now: new Date(NOW)});
 const offered = await turn(state, OFFER, remote);
 assert.match(offered.reply, /Want us to book it/);
 assert.equal(bookingStep(offered.activity).outcome, 'not-attempted');
 assert.equal(offered.activity.steps.some(step => step.kind === 'appointment-request'), false);
 assert.equal(offered.activity.understood.service, 'tint');
 assert.equal(offered.activity.understood.date, '2026-12-09');
 assert.equal(offered.activity.understood.minutes, 960);
 assert.equal(offered.activity.understood.phonePresent, true);
 assert.equal(offered.activity.understood.emailPresent, true);
 const booked = await turn(state, 'yes book it', remote);
 const booking = bookingStep(booked.activity);
 assert.match(booked.reply, /simappt/);
 assert.equal(booking.booking, 'simulated');
 assert.equal(booking.freshRequest, true);
 assert.equal(booking.repeatedStored, false);
 const request = booked.activity.steps.find(step => step.kind === 'appointment-request');
 assert.equal(request.transport, 'simulated');
 assert.equal(request.httpStatus, 200);
 assert.equal(request.outcome, 'http-ok');
 assert.match(request.result, /not a booking result/);
 assert.equal(booked.activity.reply.source, 'fallback');
 assert.match(booked.activity.reply.trigger, /confirmed|appointment id|denied/i);
 const hidden = JSON.stringify(booked.activity);
 assert.equal(hidden.includes('pat@example.com'), false);
 assert.equal(hidden.includes('202-555-0134'), false);
 assert.equal(remote.calls.some(call => call.url.includes('/calendars/events/appointments')), false);
 const retry = await turn(state, 'try again booking it please', remote);
 const again = bookingStep(retry.activity);
 assert.equal(again.outcome, 'not-attempted');
 assert.equal(again.freshRequest, false);
 assert.equal(retry.activity.steps.some(step => step.kind === 'appointment-request'), false);
 assert.match(again.reason, /not open|No appointment request|no longer/i);
});

test('a rejected simulated appointment stays a failed booking', async () => {
 const remote = ghl();
 const state = createTestSession({owner: 'sam', mode: 'simulated', outcome: 'validation', now: new Date(NOW)});
 await turn(state, OFFER, remote);
 const failed = await turn(state, 'yes book it', remote);
 const booking = bookingStep(failed.activity);
 assert.equal(booking.booking, 'failed');
 assert.equal(booking.outcome, 'failed');
 assert.match(booking.error, /422|rejected|invalid|payload/i);
 const request = failed.activity.steps.find(step => step.kind === 'appointment-request');
 assert.equal(request.outcome, 'failed');
 assert.equal(request.httpStatus, 422);
 assert.doesNotMatch(failed.reply, /simappt/);
 assert.equal(failed.activity.steps.some(step => step.booking === 'simulated' && step.kind === 'booking'), false);
 const retried = await turn(state, 'try again booking it please', remote);
 const second = bookingStep(retried.activity);
 assert.equal(second.repeatedStored, false);
 assert.equal(second.booking, 'failed');
 assert.equal(retried.activity.steps.filter(step => step.kind === 'appointment-request').length, 1);
});

test('the dashboard panels load activity on demand', () => {
 const page = fs.readFileSync(new URL('../lib/agent-preview.html', import.meta.url), 'utf8');
 const inbox = fs.readFileSync(new URL('../lib/inbox.html', import.meta.url), 'utf8');
 assert.match(page, /Agent activity/);
 assert.match(page, /op:'activity'/);
 assert.match(page, /addEventListener\('toggle'/);
 assert.match(inbox, /Agent activity/);
 assert.match(inbox, /\/api\/agent-activity/);
 assert.equal(fs.readFileSync(new URL('../lib/agent-preview-html.ts', import.meta.url), 'utf8'), 'export default ' + JSON.stringify(page) + ';\n');
 assert.equal(fs.readFileSync(new URL('../lib/inbox-html.ts', import.meta.url), 'utf8'), 'export default ' + JSON.stringify(inbox) + ';\n');
 const migration = fs.readFileSync(new URL('../drizzle/0007_agent_activity.sql', import.meta.url), 'utf8');
 for (const statement of ACTIVITY_SQL) assert.equal(migration.includes(statement.split('\n')[0]), true);
});
