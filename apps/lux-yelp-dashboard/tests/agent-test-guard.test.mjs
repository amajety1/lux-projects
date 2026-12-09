// Evidence in this file:
// - Local: allowlist, write blocking, session overlay, workflow decisions, and a fake GoHighLevel fetch.
// - Live GHL: only the last test, and only when GHL_TOKEN is set. It performs allowlisted reads for a synthetic lead and must not send a write.
// - Simulated: appointment and contact responses created in the guard. They are not proof that GoHighLevel accepted a booking.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {LOCATION} from '../lib/yelp-agent/ghl-client.mjs';
import {ghlClient} from '../lib/yelp-agent/ghl-client.mjs';
import {commitBooking} from '../lib/ghl-booking.mjs';
import {SCHEMA} from '../lib/inbox-schema.mjs';
import {AGENT_TEST_TABLE} from '../lib/agent-test/schema.mjs';
import {appointmentContractErrors, classifyOperation, createRestrictedTransport, isSyntheticId, sandboxBinding} from '../lib/agent-test/guard.mjs';
import {bindSessionStore, createTestSession, loadTestSession, runTestTurn, saveTestSession} from '../lib/agent-test/run.mjs';

const NOW = '2026-12-07T13:00:00.000Z';
const TOKEN = 'test-token-secret';
const draft = async () => ({status: 'awaiting_human_review', candidate: {action: 'reply', reply: 'A roof wrap is about $400.', handoff: false, handoffReason: '', understood: {}, evidence: []}, attempts: [{review: {pass: true, failures: []}}]});

function complete(messages) {
 const system = String(messages[0]?.content || '');
 const last = messages.at(-1)?.content || '';
 if (system.includes('LUX_INTERPRET_V1')) {
  const body = JSON.parse(last);
  const latest = body.conversation.filter(message => message.role === 'user').at(-1).content;
  if (/^yes\b/i.test(latest.trim())) return JSON.stringify({scheduling: true, selection: {accept: true, evidence: 'Yes'}});
  if (/how much|price/i.test(latest)) return JSON.stringify({scheduling: false, asksPrice: true});
  return JSON.stringify({scheduling: true, service: {key: 'tint', evidence: 'window tint'}, phone: {value: '202-555-0134', whose: 'customer', evidence: '202-555-0134'}, email: {value: 'pat@example.com', whose: 'customer', evidence: 'pat@example.com'}, preference: {date: '2026-12-08', time: '10:00', flexible: false, evidence: 'tomorrow at 10:00'}});
 }
 if (system.includes('LUX_SCHEDULE_REPLY_V1')) {
  const booking = JSON.parse(last).toolResult || {};
  if (booking.appointmentId) return JSON.stringify({reply: `You're booked as appointment ${booking.appointmentId}.`});
  if (booking.type === 'contact-conflict') return JSON.stringify({reply: "That phone and email are on two different customer records, so I didn't combine them."});
  if (booking.type === 'offer') return JSON.stringify({reply: `${booking.offers?.[0]?.label || 'That time'} is open. Should I book that?`});
  if (booking.type === 'calendar-unavailable' || booking.type === 'failed') return JSON.stringify({reply: "I can't read the shop calendar right now, so I have not offered a time."});
  if (booking.type === 'unavailable') return JSON.stringify({reply: 'That time is not open. No appointment has been booked.'});
  if (booking.type === 'uncertain') return JSON.stringify({reply: "I couldn't confirm whether that time was saved."});
  return JSON.stringify({reply: booking.diagnostic?.summary || 'What day and time works for the drop-off?'});
 }
 return JSON.stringify({reply: 'A roof wrap is about $400.'});
}
function http(status, body) {
 return new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});
}
function ghlDouble(options = {}) {
 const calls = [];
 const fetchImpl = async (url, init = {}) => {
  const method = init.method || 'GET';
  calls.push({url, method, redirect: init.redirect, authorization: init.headers?.Authorization || '', body: init.body ? JSON.parse(init.body) : null});
  if (String(init.authorization || init.headers?.Authorization || '').includes(TOKEN) && init.redirect !== 'manual') throw new Error('live read was not forced onto the restricted transport');
  const path = new URL(url).pathname;
  if (options.failEvents && path === '/calendars/events') return http(500, {message: 'calendar unavailable'});
  if (path === '/contacts/search') {
   let list = options.contacts || [];
   for (const filter of calls.at(-1).body?.filters || []) {
    if (filter.field === 'tags') list = list.filter(contact => (contact.tags || []).includes(filter.value));
    if (filter.field === 'phone') list = list.filter(contact => contact.phone === filter.value);
    if (filter.field === 'email') list = list.filter(contact => String(contact.email || '').toLowerCase() === String(filter.value || '').toLowerCase());
   }
   return http(200, {contacts: list});
  }
  if (path === '/calendars/events') return http(200, {events: []});
  if (path.endsWith('/free-slots')) return http(200, {'2026-12-08': {slots: ['2026-12-08T15:00:00.000Z']}});
  if (path === '/calendars/schedules/search') return http(404, {message: 'not found'});
  if (/^\/calendars\/[^/]+$/.test(path)) return http(200, {calendar: {id: decodeURIComponent(path.split('/')[2])}});
  if (/^\/contacts\/[^/]+\/notes$/.test(path)) return http(200, {notes: []});
  if (/^\/contacts\/[^/]+$/.test(path)) {
   const id = decodeURIComponent(path.split('/')[2]);
   const found = (options.contacts || []).find(contact => contact.id === id);
   return found ? http(200, {contact: found}) : http(404, {message: 'not found'});
  }
  throw new Error('unexpected live call ' + method + ' ' + path);
 };
 return {calls, fetchImpl};
}
function networkWrites(calls) {
 return calls.filter(call => !(call.method === 'GET' || (call.method === 'POST' && new URL(call.url).pathname === '/contacts/search')));
}
async function turn(state, text, remote, mode = state.mode) {
 state.mode = mode;
 return runTestTurn(state, {text, token: TOKEN, fetchImpl: remote.fetchImpl, complete, draft, now: () => NOW, pause: async () => {}});
}
const bookingText = 'I want window tint tomorrow at 10:00. My phone is 202-555-0134 and email is pat@example.com.';
const realContact = {id: 'real-contact', locationId: LOCATION, phone: '+12025550134', email: 'pat@example.com', tags: ['existing'], firstName: 'Pat', lastName: 'Lee'};

test('reads are allowlisted and every other external call fails closed', async () => {
 assert.equal(classifyOperation('POST', 'https://services.leadconnectorhq.com/contacts/search').effect, 'read');
 assert.equal(classifyOperation('GET', 'https://services.leadconnectorhq.com/calendars/events?locationId=x&calendarId=KRLkzmUTThE1vuwKljhB').purpose, 'events-read');
 assert.equal(classifyOperation('POST', 'https://services.leadconnectorhq.com/calendars/events/appointments').effect, 'write');
 assert.equal(classifyOperation('POST', 'https://hooks.zapier.com/catch').effect, 'reject');
 const remote = ghlDouble();
 const trace = {reads: [], writes: []};
 const transport = createRestrictedTransport({mode: 'blocked', outcome: 'success', overlay: {contacts: {}, notes: {}, appointments: []}, trace, fetchImpl: remote.fetchImpl, now: () => NOW});
 await assert.rejects(transport('https://hooks.zapier.com/catch', {method: 'POST', body: '{}'}));
 await assert.rejects(transport('https://services.leadconnectorhq.com/conversations/messages', {method: 'POST', body: '{}'}));
 await assert.rejects(transport('https://services.leadconnectorhq.com/conversations/messages/email', {method: 'POST', body: '{}'}));
 await assert.rejects(transport('https://evil.example/calendars/events', {method: 'GET'}));
 assert.equal(remote.calls.length, 0);
 assert.equal(trace.writes.every(write => write.disposition === 'rejected'), true);
 assert.equal(JSON.stringify(trace).includes(TOKEN), false);
});

test('malformed appointment payloads fail even when the selected outcome is success', () => {
 assert.ok(appointmentContractErrors({locationId: 'other', toNotify: true}).length > 1);
});

test('blocked mode reads calendars and does not send contact or appointment writes', async () => {
 const remote = ghlDouble();
 const state = createTestSession({owner: 'sam', mode: 'blocked', now: new Date(NOW)});
 const first = await turn(state, bookingText, remote);
 assert.equal(networkWrites(remote.calls).length, 0);
 assert.equal(first.calendar.queried, true);
 assert.equal(first.writes.some(write => write.purpose === 'contact-create' && write.disposition === 'blocked'), true);
 assert.equal(first.writes.some(write => write.purpose === 'appointment-create'), false);
 assert.match(first.reply, /book that/i);
 const before = remote.calls.length;
 const second = await turn(state, 'Yes', remote);
 assert.equal(networkWrites(remote.calls).length, 0);
 assert.ok(remote.calls.slice(before).some(call => new URL(call.url).pathname === '/calendars/events'));
 const appointment = second.writes.find(write => write.purpose === 'appointment-create');
 assert.equal(appointment.disposition, 'blocked');
 assert.equal(appointment.message, 'Write blocked for this test.');
 assert.equal(appointment.syntheticId, '');
 assert.equal(second.simulatedBooking, false);
 assert.equal(second.noRealAppointment, true);
 assert.doesNotMatch(second.reply, /you're booked|appointment simappt/i);
 assert.equal(second.delivery.followUpScheduled, false);
 assert.equal(second.delivery.yelp, 'simulated');
 assert.equal(JSON.stringify(second).includes(TOKEN), false);
 assert.equal(remote.calls.every(call => call.redirect === 'manual'), true);
});

test('simulated success, rejection, timeout, and duplicate submission stay off the network', async () => {
 const remote = ghlDouble();
 const state = createTestSession({owner: 'sam', mode: 'simulated', outcome: 'success', now: new Date(NOW)});
 await turn(state, bookingText, remote);
 const booked = await turn(state, 'Yes', remote);
 const write = booked.writes.find(item => item.purpose === 'appointment-create');
 assert.equal(write.disposition, 'simulated');
 assert.equal(isSyntheticId(write.syntheticId), true);
 assert.equal(booked.simulatedBooking, true);
 assert.match(booked.reply, new RegExp(write.syntheticId));
 assert.match(booked.evidence.note, /not proof/i);
 assert.equal(networkWrites(remote.calls).length, 0);
 assert.equal(remote.calls.some(call => call.url.includes(write.syntheticId)), false);
 const record = Object.values(state.values).find(value => value?.status === 'created' && value.appointmentId === write.syntheticId);
 const again = await commitBooking({api: ghlClient(TOKEN, createRestrictedTransport({mode: 'simulated', outcome: 'success', overlay: state.overlay, trace: {reads: [], writes: []}, fetchImpl: remote.fetchImpl, now: () => NOW})), store: bindSessionStore(state), request: {leadId: state.leadId, contactId: record.contactId, serviceKey: record.serviceKey, purpose: record.purpose, start: record.start}, now: new Date(NOW)});
 assert.equal(again.duplicate, true);
 assert.equal(networkWrites(remote.calls).length, 0);
 for (const outcome of ['denied', 'validation', 'unavailable', 'rate-limit', 'timeout-missing']) {
  const isolated = createTestSession({owner: 'sam', mode: 'simulated', outcome, now: new Date(NOW)});
  const local = ghlDouble();
  await turn(isolated, bookingText, local);
  const result = await turn(isolated, 'Yes', local);
  assert.equal(result.simulatedBooking, false, outcome);
  assert.equal(networkWrites(local.calls).length, 0, outcome);
  assert.equal(result.writes.some(item => item.purpose === 'appointment-create' && item.disposition === 'simulated'), true, outcome);
 }
 const timed = createTestSession({owner: 'sam', mode: 'simulated', outcome: 'timeout-created', now: new Date(NOW)});
 const timedRemote = ghlDouble();
 await turn(timed, bookingText, timedRemote);
 const reconciled = await turn(timed, 'Yes', timedRemote);
 assert.equal(reconciled.simulatedBooking, true);
 assert.equal(networkWrites(timedRemote.calls).length, 0);
 assert.match(reconciled.writes.find(item => item.purpose === 'appointment-create').message, /not proof/i);
});

test('a failed live calendar read does not invent openings', async () => {
 const remote = ghlDouble({failEvents: true});
 const state = createTestSession({owner: 'sam', mode: 'simulated', outcome: 'success', now: new Date(NOW)});
 const report = await turn(state, bookingText, remote);
 assert.equal(report.calendar.queried, true);
 assert.equal(report.calendar.calls.filter(call => call.purpose === 'events-read').every(call => call.slots == null && call.error), true);
 assert.equal(report.writes.some(write => write.purpose === 'appointment-create'), false);
 assert.match(report.reply, /have not offered a time/i);
 assert.equal(report.understood.offers.length, 0);
});

test('existing, missing, and conflicting contacts do not update live records', async () => {
 const missing = ghlDouble();
 const created = await turn(createTestSession({owner: 'sam', mode: 'blocked', now: new Date(NOW)}), bookingText, missing);
 assert.equal(created.writes.find(write => write.purpose === 'contact-create').disposition, 'blocked');
 assert.equal(networkWrites(missing.calls).length, 0);
 const existingRemote = ghlDouble({contacts: [realContact]});
 const existing = await turn(createTestSession({owner: 'sam', mode: 'blocked', now: new Date(NOW)}), bookingText, existingRemote);
 assert.equal(existing.writes.some(write => write.purpose === 'contact-create'), false);
 assert.equal(existing.writes.some(write => write.purpose === 'tags-add' && write.disposition === 'blocked'), true);
 assert.equal(networkWrites(existingRemote.calls).length, 0);
 const conflictState = createTestSession({owner: 'sam', mode: 'simulated', outcome: 'success', now: new Date(NOW)});
 const conflictRemote = ghlDouble({contacts: [{...realContact, id: 'phone-person', email: 'phone-person@example.com'}, {...realContact, id: 'email-person', phone: '+17035550199', email: 'pat@example.com'}]});
 const conflict = await turn(conflictState, bookingText, conflictRemote);
 assert.doesNotMatch(conflict.reply, /two different|which one|which record|GoHighLevel/i);
 assert.match(conflict.reply, /book that|open/i);
 assert.equal(conflict.writes.some(write => write.purpose === 'contact-update'), false);
 assert.equal(conflict.writes.some(write => write.purpose === 'appointment-create'), false);
 assert.equal(Object.values(conflictState.overlay.contacts).some(contact => contact.phone === '+12025550134' || contact.email === 'pat@example.com'), false);
 assert.equal(networkWrites(conflictRemote.calls).length, 0);
});

test('the test dashboard keeps a mapped contact when phone and email are split, and a past day cannot be booked', async () => {
 const {createHash} = await import('node:crypto');
 const clock = '2026-12-08T15:00:00.000Z';
 const state = createTestSession({owner: 'sam', mode: 'simulated', outcome: 'success', now: new Date(clock)});
 const leadTag = 'lux-yelp-' + createHash('sha256').update(state.leadId).digest('hex').slice(0, 24);
 const mapped = {id: 'mapped-contact', locationId: LOCATION, firstName: 'Pat', lastName: 'Lee', phone: '+12025550134', email: 'pat@example.com', dnd: true, tags: [leadTag, 'lux-yelp-ai', 'lux-yelp-id-' + state.leadId]};
 const phonePerson = {id: 'phone-person', locationId: LOCATION, firstName: 'Other', phone: '+12025550134', email: 'other-phone@example.com', tags: ['keep-phone']};
 const emailPerson = {id: 'email-person', locationId: LOCATION, firstName: 'Else', phone: '+17035550199', email: 'pat@example.com', tags: ['keep-email']};
 const remote = ghlDouble({contacts: [mapped, phonePerson, emailPerson]});
 const localComplete = messages => {
  const system = String(messages[0]?.content || '');
  if (system.includes('LUX_INTERPRET_V1')) return JSON.stringify({scheduling: true, service: {key: 'tint', evidence: 'window tint'}, phone: {value: '202-555-0134', whose: 'customer', evidence: '202-555-0134'}, email: {value: 'pat@example.com', whose: 'customer', evidence: 'pat@example.com'}, preference: {date: '2026-12-06', time: '14:00', evidence: 'December 6 at 2 PM'}});
  if (system.includes('LUX_SCHEDULE_REPLY_V1')) return JSON.stringify({reply: "You're booked for December 6 at 2 PM."});
  return JSON.stringify({reply: 'A roof wrap is about $400.'});
 };
 const run = text => runTestTurn(state, {text, token: TOKEN, fetchImpl: remote.fetchImpl, complete: localComplete, draft, now: () => clock, pause: async () => {}});
 const first = await run('Window tint on December 6 at 2 PM. phone: 202-555-0134 email: pat@example.com');
 const hello = await run('hello?');
 const choice = await run('this one');
 for (const result of [first, hello, choice]) {
  assert.match(result.reply, /already passed/i);
  assert.match(result.reply, /what day works/i);
  assert.doesNotMatch(result.reply, /booked|appointment|which one|different record|GoHighLevel/i);
  assert.equal(result.writes.some(write => write.purpose === 'appointment-create'), false);
  assert.equal(result.writes.some(write => write.purpose === 'contact-update'), false);
 }
 assert.equal(hello.reply, choice.reply);
 assert.equal(mapped.phone, '+12025550134');
 assert.equal(mapped.email, 'pat@example.com');
 assert.equal(mapped.dnd, true);
 assert.equal(phonePerson.tags.includes(leadTag), false);
 assert.equal(emailPerson.tags.includes(leadTag), false);
 assert.equal(networkWrites(remote.calls).length, 0);
});

test('sessions stay isolated from each other and from production tables', async () => {
 const leftRemote = ghlDouble();
 const rightRemote = ghlDouble();
 const left = createTestSession({owner: 'sam', mode: 'simulated', outcome: 'success', now: new Date(NOW)});
 const right = createTestSession({owner: 'sam', mode: 'simulated', outcome: 'success', now: new Date(NOW)});
 await turn(left, bookingText, leftRemote);
 const priced = await turn(right, 'How much is a roof wrap?', rightRemote);
 assert.notEqual(left.leadId, right.leadId);
 assert.equal(Object.keys(right.overlay.contacts).some(id => left.overlay.contacts[id]), false);
 assert.equal(priced.calendar.queried, false);
 const raw = new DatabaseSync(':memory:');
 raw.exec('CREATE TABLE cache (key text primary key, value text not null); CREATE TABLE attention_queue (id text primary key, value text not null, revision text not null); CREATE TABLE feedback (id text primary key, conversation_id text not null, text text not null, rating text not null, created text not null, reviewer text not null);');
 raw.exec(SCHEMA.join(';\n') + ';');
 const db = {prepare(sql) {
  const stmt = raw.prepare(sql);
  const bound = (...params) => ({
   async run() { stmt.run(...params); },
   async first() { return stmt.get(...params) || null; },
   async all() { return {results: stmt.all(...params)}; },
  });
  return {bind: (...params) => bound(...params), async run(...params) { return bound(...params).run(); }, async first(...params) { return bound(...params).first(); }, async all(...params) { return bound(...params).all(); }};
 }};
 await saveTestSession(db, left, new Date(NOW));
 await saveTestSession(db, right, new Date(NOW));
 assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM cache').get().n, 0);
 assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM attention_queue').get().n, 0);
 assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM follow_up_open').get().n, 0);
 assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM inbox_dirty').get().n, 0);
 const loaded = await loadTestSession(db, left.id, 'sam', new Date(NOW));
 assert.equal(loaded.leadId, left.leadId);
 assert.equal(await loadTestSession(db, left.id, 'someone-else', new Date(NOW)), null);
 assert.equal(Object.values(left.values).some(value => String(value?.leadId || '') === 'real-lead'), false);
});

test('the test page and inbox copy a conversation without sending it', () => {
 const page = fs.readFileSync(new URL('../lib/agent-preview.html', import.meta.url), 'utf8');
 const inbox = fs.readFileSync(new URL('../lib/inbox.html', import.meta.url), 'utf8');
 const migration = fs.readFileSync(new URL('../drizzle/0006_agent_test_session.sql', import.meta.url), 'utf8');
 assert.match(page, /Real GHL reads\. No real bookings or messages\. Writes are simulated\./);
 assert.match(page, /Send form/);
 assert.match(page, /value="20646"/);
 assert.match(page, /value="window tint"/);
 assert.match(page, /value="Honda"/);
 assert.match(page, /value="Civic 2022"/);
 assert.doesNotMatch(page, /for="dates"|tomorrow at 10:00/);
 assert.match(page, /value="202-555-0134"/);
 assert.match(page, /value="pat@example.com"/);
 assert.doesNotMatch(page, /Your message as the customer|Your feedback on this conversation|Additional information/);
 assert.match(page, /No real appointment exists/);
 assert.doesNotMatch(page, /Understood service|Calendar queried|Details/);
 assert.match(inbox, /Test through this message/);
 assert.match(inbox, /Later messages are left out/);
 assert.match(migration, new RegExp(AGENT_TEST_TABLE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
 assert.equal(sandboxBinding().enabled, false);
 const harness = fs.readFileSync(new URL('../lib/agent-test/run.mjs', import.meta.url), 'utf8') + fs.readFileSync(new URL('../lib/agent-test/guard.mjs', import.meta.url), 'utf8');
 assert.doesNotMatch(harness, /yelp-replies|agent-alerts|follow-up-runtime|scheduleAgentDelivery/);
});

test('a live token can read and still cannot send a write', {skip: !process.env.GHL_TOKEN}, async () => {
 const calls = [];
 const fetchImpl = async (url, init = {}) => { calls.push({url, method: init.method || 'GET'}); return fetch(url, init); };
 const state = createTestSession({owner: 'live', mode: 'blocked', now: new Date()});
 const report = await runTestTurn(state, {text: 'How much is window tint?', token: process.env.GHL_TOKEN, fetchImpl, complete, draft, pause: async () => {}});
 assert.equal(networkWrites(calls).length, 0);
 assert.equal(report.noRealAppointment, true);
 assert.equal(JSON.stringify(report).includes(process.env.GHL_TOKEN), false);
});
