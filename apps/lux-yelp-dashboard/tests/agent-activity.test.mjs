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
 assert.match(booked.reply, /You're booked for a drop-off on Wednesday, December 9 at 4:00 PM/);
 assert.doesNotMatch(booked.reply, /simappt/);
 assert.match(booking.result, /simappt/);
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

test('the activity panel separates an empty GHL response, backend rejections, and a failed lookup', () => {
 const lookup = {
  outcomeText: 'Backend rejected all slots.',
  request: {serviceName: 'window tint', purpose: 'drop-off', calendarName: 'window tint', calendarId: 'KRLkzmUTThE1vuwKljhB', range: '2026-12-10T05:00:00.000Z to 2026-12-11T04:59:00.000Z', timezone: 'America/New_York'},
  rules: {hours: 'Monday-Saturday 09:00-18:00, Sunday closed', durationMinutes: 120, bufferMinutes: 60, notice: '2 hours', horizon: '28 days'},
  ghlCount: 1,
  ghlSlots: ['2026-12-10T15:00:00.000Z'],
  rejectedCount: 1,
  rejected: [{start: '2026-12-10T15:00:00.000Z', reason: 'conflict', appointment: {id: 'appt-keep', start: '2026-12-10T15:00:00.000Z', end: '2026-12-10T17:00:00.000Z'}}],
  passedCount: 0,
  passed: [],
 };
 function texts(node) {
  return [node.textContent, ...(node.children || []).flatMap(texts)].filter(Boolean);
 }
 function render(page) {
  const html = fs.readFileSync(new URL(page, import.meta.url), 'utf8');
  const start = html.indexOf('function activityLine');
  const source = html.slice(start, html.indexOf('return root}', start) + 'return root}'.length);
  const document = {createElement() { const node = {className: '', textContent: '', children: []}; node.append = function (...kids) { this.children.push(...kids); }; return node; }};
  const renderActivity = new Function('document', `${source}\nreturn renderActivity;`)(document);
  return texts(renderActivity({id: 'act1', at: '2026-12-10T15:00:00.000Z', steps: [{kind: 'availability', name: 'Availability', outcome: 'read', transport: 'live', result: lookup.outcomeText, request: {lookup}}], reply: {source: 'model'}})).join('\n');
 }
 for (const page of ['../lib/inbox.html', '../lib/agent-preview.html']) {
  const shown = render(page);
  assert.match(shown, /Requested: window tint · drop-off/);
  assert.match(shown, /Calendar: window tint KRLkzmUTThE1vuwKljhB/);
  assert.match(shown, /America\/New_York/);
  assert.match(shown, /duration 120 min · buffer 60 min · notice 2 hours · horizon 28 days/);
  assert.match(shown, /GHL returned 1 slot: 2026-12-10T15:00:00.000Z/);
  assert.match(shown, /Backend rejected 1: 2026-12-10T15:00:00.000Z conflict \(appointment appt-keep 2026-12-10T15:00:00.000Z to 2026-12-10T17:00:00.000Z\)/);
  assert.match(shown, /Passed to the reply: 0/);
  assert.match(shown, /Backend rejected all slots/);
  assert.doesNotMatch(shown, /no availability/i);
 }
});

test('the copy icon copies the loaded agent log and does not open the panel', async () => {
 const inbox = fs.readFileSync(new URL('../lib/inbox.html', import.meta.url), 'utf8');
 assert.equal(inbox.split('class="copy-activity"').length - 1, 1);
 assert.match(inbox, /<span class="activity-label">Agent activity <button type="button" class="copy-activity"/);
 const start = inbox.indexOf('function activityLine');
 const source = inbox.slice(start, inbox.indexOf("window.addEventListener('beforeunload'"));
 const copied = [];
 const listeners = {};
 function classes() {
  const values = new Set();
  return {add: value => values.add(value), remove: value => values.delete(value), contains: value => values.has(value)};
 }
 function element(tag) {
  const node = {
   tag, className: '', textContent: '', children: [], dataset: {}, classList: classes(), disabled: false, title: '', parentElement: null, open: false,
   setAttribute(key, value) { this[key] = value; },
   append(...kids) { for (const kid of kids) { kid.parentElement = this; this.children.push(kid); } },
   replaceChildren(...kids) { this.children = []; this.textContent = ''; this.append(...kids); },
   querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
   querySelectorAll(selector) {
    const found = [];
    const walk = current => {
     const names = String(current.className || '').split(/\s+/);
     if (selector === 'p' && current.tag === 'p') found.push(current);
     if (selector.startsWith('.') && names.includes(selector.slice(1))) found.push(current);
     for (const kid of current.children || []) walk(kid);
    };
    for (const kid of this.children || []) walk(kid);
    return found;
   },
   closest(selector) {
    let current = this;
    while (current) {
     const names = String(current.className || '').split(/\s+/);
     if (selector.startsWith('.') && names.includes(selector.slice(1))) return current;
     current = current.parentElement;
    }
    return null;
   },
  };
  return node;
 }
 const document = {createElement: element, addEventListener(type, fn) { listeners[type] = fn; }};
 const activity = {id: 'act1', at: '2026-12-10T15:00:00.000Z', understood: {intent: 'schedule', service: 'tint', phonePresent: false, emailPresent: false}, steps: [{kind: 'availability', name: 'Availability', outcome: 'read', transport: 'live', result: 'GHL returned no slots.', request: {lookup: {outcomeText: 'GHL returned no slots.', request: {serviceName: 'window tint', purpose: 'drop-off', calendarName: 'window tint', calendarId: 'KRLkzmUTThE1vuwKljhB'}, rules: {}, ghlCount: 0, ghlSlots: [], rejectedCount: 0, rejected: [], passedCount: 0, passed: []}}}], reply: {source: 'model'}};
 let fetches = 0;
 const fetch = async url => { fetches += 1; assert.match(String(url), /\/api\/agent-activity\?lead=lead1&event=reply%3A1/); return {ok: true, json: async () => activity}; };
 const navigator = {clipboard: {writeText: async text => { copied.push(text); }}};
 const api = new Function('document', 'navigator', 'fetch', 'setTimeout', `${source}\nreturn {copyActivityLog};`)(document, navigator, fetch, () => {});
 const details = element('details');
 details.className = 'agent-activity';
 details.dataset = {lead: 'lead1', event: 'reply:1'};
 const summary = element('summary');
 const button = element('button');
 button.className = 'copy-activity';
 button.title = 'Copy agent activity';
 const body = element('div');
 body.className = 'activity-body';
 body.textContent = 'Open to load this turn.';
 summary.append(button);
 details.append(summary, body);
 const event = {target: button, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }};
 listeners.click(event);
 await api.copyActivityLog(button);
 assert.equal(event.prevented, true);
 assert.equal(event.stopped, true);
 assert.equal(details.open, false);
 assert.equal(fetches, 1);
 assert.match(copied[0], /Turn act1/);
 assert.match(copied[0], /GHL returned no slots/);
 assert.match(copied[0], /Requested: window tint · drop-off/);
 assert.doesNotMatch(copied.join('\n'), /Open to load this turn/);
 assert.equal(button.classList.contains('copied'), true);
 const again = copied.length;
 await api.copyActivityLog(button);
 assert.equal(fetches, 1);
 assert.equal(copied.length, again + 1);
});
