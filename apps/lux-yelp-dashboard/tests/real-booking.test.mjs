// Mocked GoHighLevel only. No test in this file sends a live appointment write.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {LOCATION, ghlClient} from '../lib/yelp-agent/ghl-client.mjs';
import {commitBooking} from '../lib/ghl-booking.mjs';
import {TEST_CONTACT_TAG, createRestrictedTransport} from '../lib/agent-test/guard.mjs';
import {TEST_BOOKING_TABLE, approveTestBooking, cancelTestBooking, listTestBookings, saveChatBooking} from '../lib/agent-test/bookings.mjs';
import {bindSessionStore, createTestSession, deleteTestSession, describeTransportEntry, loadTestSession, runTestTurn, saveTestSession} from '../lib/agent-test/run.mjs';

const NOW = '2026-12-07T13:00:00.000Z';
const TOKEN = 'test-token-secret';
const bookingText = 'I want window tint tomorrow at 10:00. My phone is 202-555-0134 and email is pat@example.com.';

function complete(messages) {
 const system = String(messages[0]?.content || '');
 const last = messages.at(-1)?.content || '';
 if (system.includes('LUX_INTERPRET_V1')) {
  const body = JSON.parse(last);
  const latest = body.conversation.filter(message => message.role === 'user').at(-1).content;
  if (/^yes\b|\bbook it\b/i.test(latest.trim())) return JSON.stringify({scheduling: true, selection: {accept: true, evidence: latest}});
  return JSON.stringify({scheduling: true, service: {key: 'tint', evidence: 'window tint'}, phone: {value: '202-555-0134', whose: 'customer', evidence: '202-555-0134'}, email: {value: 'pat@example.com', whose: 'customer', evidence: 'pat@example.com'}, preference: {date: '2026-12-08', time: '10:00', flexible: false, evidence: 'tomorrow at 10:00'}});
 }
 if (system.includes('LUX_SCHEDULE_REPLY_V1')) {
  const booking = JSON.parse(last).toolResult || {};
  if (booking.appointmentId) return JSON.stringify({reply: `You're booked. This chat is the confirmation (${booking.appointmentId}).`});
  if (booking.type === 'offer') return JSON.stringify({reply: `${booking.offers?.[0]?.label || 'That time'} is open. Want us to book it?`});
  return JSON.stringify({reply: booking.diagnostic?.summary || 'What day works for the drop-off?'});
 }
 return JSON.stringify({reply: 'Tint depends on the vehicle.'});
}
const draft = async () => ({status: 'awaiting_human_review', candidate: {action: 'reply', reply: 'Tint depends on the vehicle.', handoff: false}, attempts: [{review: {pass: true, failures: []}}]});
function http(status, body) {
 return new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});
}
function memoryDb() {
 const raw = new DatabaseSync(':memory:');
 const db = {prepare(sql) {
  const stmt = raw.prepare(sql);
  const bound = (...params) => ({
   async run() { stmt.run(...params); },
   async first() { return stmt.get(...params) || null; },
   async all() { return {results: stmt.all(...params)}; },
  });
  return {bind: (...params) => bound(...params), async run(...params) { return bound(...params).run(); }, async first(...params) { return bound(...params).first(); }, async all(...params) { return bound(...params).all(); }};
 }};
 return {raw, db};
}
function ghlMock(options = {}) {
 const calls = [];
 const contacts = [...(options.contacts || [])];
 let appointment = options.appointment || null;
 let posts = 0;
 let cancelFails = options.cancelFails || 0;
 const fetchImpl = async (url, init = {}) => {
  const method = String(init.method || 'GET').toUpperCase();
  const body = init.body ? JSON.parse(init.body) : null;
  calls.push({url, method, body});
  const path = new URL(url).pathname;
  if (path === '/contacts/search') {
   let list = contacts;
   for (const filter of body?.filters || []) {
    if (filter.field === 'tags') list = list.filter(contact => (contact.tags || []).includes(filter.value));
    if (filter.field === 'phone') list = list.filter(contact => contact.phone === filter.value);
    if (filter.field === 'email') list = list.filter(contact => String(contact.email || '').toLowerCase() === String(filter.value || '').toLowerCase());
   }
   return http(200, {contacts: list});
  }
  if (path === '/contacts/' || path === '/contacts') {
   const contact = {id: 'test-contact-1', locationId: LOCATION, phone: body.phone || '', email: body.email || '', tags: body.tags || [], firstName: body.firstName || 'Pat'};
   contacts.push(contact);
   return http(200, {contact});
  }
  if (method === 'GET' && /^\/contacts\/[^/]+$/.test(path)) {
   const id = decodeURIComponent(path.split('/')[2]);
   const found = contacts.find(contact => contact.id === id);
   return found ? http(200, {contact: found}) : http(404, {message: 'not found'});
  }
  if (/\/notes$|\/tags$|\/tasks$/.test(path)) return http(200, {});
  if (path === '/calendars/events') return http(200, {events: options.visibleEvent && appointment ? [appointment] : []});
  if (path.endsWith('/free-slots')) return http(200, {});
  if (path === '/calendars/schedules/search') return http(404, {message: 'not found'});
  if (/^\/calendars\/[^/]+$/.test(path)) return http(200, {calendar: {id: decodeURIComponent(path.split('/')[2])}});
  if (path === '/calendars/events/appointments' && method === 'POST') {
   posts += 1;
   if (options.delayPost) await options.delayPost();
   if (options.timeoutPosts && posts <= options.timeoutPosts) {
    appointment = {id: 'appt-timeout-1', calendarId: body.calendarId, contactId: body.contactId, startTime: body.startTime, endTime: body.endTime, appointmentStatus: 'confirmed', title: body.title, description: body.description};
    const error = new Error('The operation was aborted due to timeout');
    error.name = 'TimeoutError';
    throw error;
   }
   const created = {id: options.appointmentId || 'appt-real-1', calendarId: body.calendarId, contactId: body.contactId, startTime: body.startTime, endTime: body.endTime, appointmentStatus: 'confirmed', title: body.title, description: body.description};
   appointment = created;
   return http(200, {id: created.id, appointment: created, ...(options.returnLink ? {url: 'https://calendar.example.test/appointment/' + created.id} : {})});
  }
  const item = path.match(/^\/calendars\/events\/appointments\/([^/]+)$/);
  if (item && method === 'GET') {
   if (!appointment) return http(404, {message: 'not found'});
   const read = options.mismatch ? {...appointment, contactId: 'someone-else'} : appointment;
   return http(200, {appointment: read, ...(options.returnLink ? {url: 'https://calendar.example.test/appointment/' + appointment.id} : {})});
  }
  if (item && method === 'PUT') {
   if (cancelFails > 0) { cancelFails -= 1; return http(500, {message: 'cancel failed'}); }
   if (appointment) appointment = {...appointment, appointmentStatus: 'cancelled'};
   return http(200, {appointment});
  }
  throw new Error('unexpected ' + method + ' ' + path);
 };
 return {calls, fetchImpl, posts: () => posts, contacts, current: () => appointment, showAppointment() { options.visibleEvent = true; }};
}
function appointmentPosts(calls) {
 return calls.filter(call => call.method === 'POST' && new URL(call.url).pathname === '/calendars/events/appointments');
}
function turn(state, remote, text) {
 return runTestTurn(state, {text, token: TOKEN, fetchImpl: remote.fetchImpl, complete, draft, now: () => NOW, pause: async () => {}});
}
async function offered(remote, mode = 'real') {
 const state = createTestSession({owner: 'sam', mode, outcome: 'success', now: new Date(NOW)});
 await turn(state, remote, bookingText);
 return {state};
}
async function ready(remote, mode = 'real') {
 const {state} = await offered(remote, mode);
 const booked = await turn(state, remote, 'book it');
 return {state, booked};
}
function apiFor(state, remote, permit) {
 const transport = createRestrictedTransport({mode: 'real', outcome: 'success', overlay: state.overlay, trace: {reads: [], writes: []}, fetchImpl: remote.fetchImpl, permit, now: () => NOW});
 return ghlClient(TOKEN, transport);
}

test('a held booking does not post, and approval posts once through the production path', async () => {
 const calls = [];
 const api = async (path, method = 'GET') => {
  calls.push(method + ' ' + path.split('?')[0]);
  if (method === 'POST') throw new Error('post was not allowed');
  return {};
 };
 const store = bindSessionStore(createTestSession({owner: 'sam', mode: 'real', now: new Date(NOW)}));
 const held = await commitBooking({api, store, request: {leadId: 'simlead0123', contactId: 'test-contact-1', serviceKey: 'tint', purpose: 'drop_off', start: '2026-12-09T19:00:00.000Z', events: [], holdUntilApproved: true}, now: new Date('2026-12-08T15:00:00.000Z')});
 assert.equal(held.status, 'awaiting-approval');
 assert.equal(calls.some(call => call.startsWith('POST')), false);
 assert.equal(held.preview.timezone, 'America/New_York');
 assert.equal(held.preview.purpose, 'drop_off');
});

test('confirming in real booking test chat creates one verified appointment', async () => {
 const remote = ghlMock({returnLink: true});
 const {state} = await offered(remote);
 assert.equal(appointmentPosts(remote.calls).length, 0);
 const booked = await turn(state, remote, 'book it');
 assert.equal(appointmentPosts(remote.calls).length, 1);
 assert.equal(appointmentPosts(remote.calls)[0].body.toNotify, false);
 assert.equal(remote.calls.some(call => call.method === 'GET' && new URL(call.url).pathname === '/calendars/events/appointments/appt-real-1'), true);
 assert.equal(booked.verifiedInGoHighLevel, true);
 assert.equal(booked.noRealAppointment, false);
 assert.equal(booked.realBooking.ghlId, 'appt-real-1');
 assert.equal(booked.realBooking.calendarId.length > 0, true);
 assert.equal(booked.realBooking.link, 'https://calendar.example.test/appointment/appt-real-1');
 assert.match(booked.reply, /appt-real-1/);
 assert.doesNotMatch(booked.reply, /nothing is held/i);
 assert.equal(booked.delivery.yelp, 'simulated');
 assert.match(JSON.stringify(booked.activity), /Verified in GoHighLevel/);
 const again = await turn(state, remote, 'yes');
 assert.equal(appointmentPosts(remote.calls).length, 1);
 assert.equal(again.verifiedInGoHighLevel, true);
 assert.equal(JSON.stringify(booked).includes(TOKEN), false);
 const {db} = memoryDb();
 const rows = await saveChatBooking(db, state, booked.realBooking, new Date(NOW));
 assert.equal(rows[0].status, 'verified');
 assert.match(rows[0].detail, /Verified in GoHighLevel/);
 assert.match(rows[0].notification, /toNotify: false/);
 const checked = await approveTestBooking({db, state, pendingKey: booked.realBooking.pendingKey, api: apiFor(state, remote, {appointment: true, cancelId: '', contactId: booked.realBooking.contactId}), now: new Date(NOW)});
 assert.equal(appointmentPosts(remote.calls).length, 1);
 assert.equal(checked.booking.status, 'verified');
});

test('a second confirmation waits instead of posting another appointment', async () => {
 let release;
 const gate = new Promise(resolve => { release = resolve; });
 const remote = ghlMock({delayPost: () => gate});
 const {state} = await offered(remote);
 const first = turn(state, remote, 'Yes');
 const second = turn(state, remote, 'Yes');
 for (let i = 0; i < 40 && remote.posts() < 1; i++) await new Promise(resolve => setImmediate(resolve));
 assert.equal(remote.posts(), 1);
 release();
 const done = await Promise.all([first, second]);
 assert.equal(remote.posts(), 1);
 assert.equal(done.some(item => item.verifiedInGoHighLevel), true);
 assert.equal(done.filter(item => item.verifiedInGoHighLevel).length, 1);
});

test('a timeout is reconciled before another appointment is created', async () => {
 const remote = ghlMock({timeoutPosts: 2});
 const {state} = await offered(remote);
 const first = await turn(state, remote, 'Yes');
 assert.equal(remote.posts(), 2);
 assert.equal(first.verifiedInGoHighLevel, false);
 assert.doesNotMatch(first.reply, /you're booked|appt-timeout/i);
 remote.showAppointment();
 const key = Object.keys(state.values).find(item => state.values[item]?.status === 'uncertain');
 const {db} = memoryDb();
 remote.showAppointment();
 const permit = {appointment: true, cancelId: '', contactId: state.values[key].contactId};
 const second = await approveTestBooking({db, state, pendingKey: key, api: apiFor(state, remote, permit), now: new Date(NOW)});
 assert.equal(remote.posts(), 2);
 assert.equal(second.booking.status, 'verified');
 assert.equal(second.booking.ghlId, 'appt-timeout-1');
});

test('a read-back mismatch keeps the appointment id and does not post again', async () => {
 const remote = ghlMock({mismatch: true});
 const {state, booked} = await ready(remote);
 assert.equal(remote.posts(), 1);
 assert.equal(booked.verifiedInGoHighLevel, false);
 assert.equal(booked.realBooking.ghlId, 'appt-real-1');
 assert.equal(booked.realBooking.link, '');
 assert.doesNotMatch(booked.reply, /you're booked/i);
 const {db} = memoryDb();
 const rows = await saveChatBooking(db, state, booked.realBooking, new Date(NOW));
 assert.equal(rows[0].status, 'verification-pending');
 assert.match(rows[0].detail, /Created; verification pending/);
 const second = await turn(state, remote, 'Yes');
 assert.equal(remote.posts(), 1);
 assert.equal(second.verifiedInGoHighLevel, false);
 const checked = await approveTestBooking({db, state, pendingKey: booked.realBooking.pendingKey, api: apiFor(state, remote, {appointment: true, cancelId: '', contactId: booked.realBooking.contactId}), now: new Date(NOW)});
 assert.equal(remote.posts(), 1);
 assert.equal(checked.booking.status, 'verification-pending');
});

test('cancel is limited to recorded test appointments and a failed cancel stays listed', async () => {
 const remote = ghlMock({returnLink: true, cancelFails: 1});
 const {state, booked} = await ready(remote);
 const key = booked.realBooking.pendingKey;
 const {db} = memoryDb();
 const permit = {appointment: true, cancelId: '', contactId: booked.realBooking.contactId};
 const created = await saveChatBooking(db, state, booked.realBooking, new Date(NOW));
 assert.equal(created[0].status, 'verified');
 await assert.rejects(cancelTestBooking({db, owner: 'sam', bookingId: 'booking:' + 'a'.repeat(64), api: apiFor(state, remote, permit), permit, now: new Date(NOW)}), /not created by this test/);
 await assert.rejects(cancelTestBooking({db, owner: 'someone-else', bookingId: key, api: apiFor(state, remote, permit), permit, now: new Date(NOW)}), /not created by this test/);
 assert.equal(remote.calls.filter(call => call.method === 'PUT').length, 0);
 const failed = await cancelTestBooking({db, owner: 'sam', bookingId: key, api: apiFor(state, remote, permit), permit, now: new Date(NOW)});
 assert.equal(failed.booking.status, 'cancel-failed');
 assert.equal(remote.current().appointmentStatus, 'confirmed');
 const canceled = await cancelTestBooking({db, owner: 'sam', bookingId: key, api: apiFor(state, remote, permit), permit, now: new Date(NOW)});
 assert.equal(canceled.booking.status, 'canceled');
 assert.equal(remote.current().appointmentStatus, 'cancelled');
 const still = await listTestBookings(db, 'sam');
 assert.equal(still.some(row => row.id === key && row.status === 'canceled'), true);
});

test('the appointment list survives an expired test session', async () => {
 const remote = ghlMock();
 const {state, booked} = await ready(remote);
 const {db} = memoryDb();
 await saveTestSession(db, state, new Date(NOW));
 await saveChatBooking(db, state, booked.realBooking, new Date(NOW));
 await deleteTestSession(db, state.id, 'sam');
 assert.equal(await loadTestSession(db, state.id, 'sam', new Date(NOW)), null);
 const listed = await listTestBookings(db, 'sam');
 assert.equal(listed[0].ghlId, 'appt-real-1');
 assert.equal(listed[0].status, 'verified');
});

test('simulation mode keeps the appointment simulated and does not send Yelp', async () => {
 const remote = ghlMock();
 const {booked} = await ready(remote, 'simulated');
 assert.equal(appointmentPosts(remote.calls).length, 0);
 assert.match(booked.reply, /simappt/);
 assert.equal(booked.noRealAppointment, true);
 assert.equal(booked.verifiedInGoHighLevel, false);
 assert.equal(booked.delivery.yelp, 'simulated');
 assert.match(JSON.stringify(booked.activity), /No GoHighLevel appointment was created/);
});

test('a customer phone is not reused for a real booking test', async () => {
 const remote = ghlMock({contacts: [{id: 'customer-1', locationId: LOCATION, phone: '+12025550134', email: 'pat@example.com', tags: ['customer'], firstName: 'Pat'}]});
 const state = createTestSession({owner: 'sam', mode: 'real', now: new Date(NOW)});
 const report = await runTestTurn(state, {text: bookingText, token: TOKEN, fetchImpl: remote.fetchImpl, complete, draft, now: () => NOW, pause: async () => {}});
 assert.match(report.error, /existing customer/);
 assert.equal(remote.calls.some(call => call.method === 'POST' && new URL(call.url).pathname === '/contacts/'), false);
 assert.equal(appointmentPosts(remote.calls).length, 0);
 assert.equal(report.noRealAppointment, true);
});

test('the dashboard distinguishes simulation from a real booking and does not label a simulated note as an error', () => {
 const page = fs.readFileSync(new URL('../lib/agent-preview.html', import.meta.url), 'utf8');
 const migration = fs.readFileSync(new URL('../drizzle/0008_agent_test_booking.sql', import.meta.url), 'utf8');
 assert.match(page, /Real GHL reads\. No real bookings or messages\. Writes are simulated\./);
 assert.match(page, /Real booking test/);
 assert.match(page, /creates an actual appointment when a time is confirmed in this chat/);
 assert.match(page, /Confirming a time in this chat creates an actual appointment/);
 assert.doesNotMatch(page, /Create real test appointment/);
 assert.doesNotMatch(page, /Nothing is held until/);
 assert.match(page, /Cancel test appointment/);
 assert.match(page, /toNotify: false/);
 assert.match(page, /Note: /);
 assert.match(page, /Verified in GoHighLevel/);
 assert.match(page, /Created; verification pending/);
 assert.doesNotMatch(page, /app\.gohighlevel\.com/);
 assert.match(migration, /CREATE TABLE IF NOT EXISTS agent_test_booking/);
 assert.equal(migration.includes(TEST_BOOKING_TABLE.split('\n')[0]), true);
 assert.equal(page.includes(TEST_CONTACT_TAG), false);
 assert.match(page, /step\.httpStatus>0\?' · HTTP '/);
 assert.doesNotMatch(page, /httpStatus!=null/);
});

function contactPayload() {
 return {locationId: LOCATION, firstName: 'Yelp customer', source: 'Yelp', type: 'lead', tags: ['lux-yelp-ai'], phone: '+12025550134', email: 'pat@example.com'};
}
function realTransport(fetchImpl, trace = {reads: [], writes: []}) {
 const permit = {appointment: false, cancelId: '', contactId: ''};
 const transport = createRestrictedTransport({mode: 'real', outcome: 'success', overlay: {contacts: {}, notes: {}, appointments: []}, trace, fetchImpl, permit, now: () => NOW});
 return {transport, permit, trace};
}
const contactUrl = 'https://services.leadconnectorhq.com/contacts/';
function timeoutFetch(onSearch) {
 let posts = 0;
 const fetchImpl = async (url, init = {}) => {
  const path = new URL(url).pathname;
  const body = init.body ? JSON.parse(init.body) : null;
  if (path === '/contacts/' || path === '/contacts') {
   posts += 1;
   const error = new Error('The operation was aborted due to timeout');
   error.name = 'TimeoutError';
   throw error;
  }
  return onSearch(body);
 };
 return {fetchImpl, posts: () => posts};
}

test('a timed-out contact write is reported as a live timeout', () => {
 const described = describeTransportEntry({disposition: 'failed', status: 0, message: 'The operation was aborted due to timeout'});
 assert.equal(described.transport, 'live');
 assert.equal(described.status, 0);
 assert.equal(described.disposition, 'failed');
 assert.match(described.error, /timeout/);
});

test('a timed-out contact create reuses the test contact already stored in GoHighLevel', async () => {
 const remote = timeoutFetch(body => {
  const phone = (body?.filters || []).some(filter => filter.field === 'phone');
  return phone ? http(200, {contacts: [{id: 'test-contact-late', phone: '+12025550134', email: 'pat@example.com', tags: [TEST_CONTACT_TAG]}]}) : http(200, {contacts: []});
 });
 const {transport, permit, trace} = realTransport(remote.fetchImpl);
 const response = await transport(contactUrl, {method: 'POST', headers: {Authorization: 'Bearer test'}, body: JSON.stringify(contactPayload())});
 const data = await response.json();
 assert.equal(response.status, 200);
 assert.equal(data.contact.id, 'test-contact-late');
 assert.equal(remote.posts(), 1);
 assert.equal(permit.contactId, 'test-contact-late');
 const described = describeTransportEntry(trace.writes.at(-1));
 assert.equal(described.transport, 'live');
 assert.equal(described.status, 200);
 assert.match(described.error, /already in GoHighLevel/);
});

test('a timed-out contact create that did not land is not sent again', async () => {
 const remote = timeoutFetch(() => http(200, {contacts: []}));
 const {transport, trace} = realTransport(remote.fetchImpl);
 await assert.rejects(() => transport(contactUrl, {method: 'POST', headers: {Authorization: 'Bearer test'}, body: JSON.stringify(contactPayload())}), /Nothing was booked/);
 assert.equal(remote.posts(), 1);
 const described = describeTransportEntry(trace.writes.at(-1));
 assert.equal(described.transport, 'live');
 assert.equal(described.status, 0);
 assert.equal(described.disposition, 'failed');
});

test('a timed-out contact create does not adopt an existing customer', async () => {
 const remote = timeoutFetch(() => http(200, {contacts: [{id: 'customer-1', phone: '+12025550134', email: 'pat@example.com', tags: ['customer']}]}));
 const {transport} = realTransport(remote.fetchImpl);
 await assert.rejects(() => transport(contactUrl, {method: 'POST', headers: {Authorization: 'Bearer test'}, body: JSON.stringify(contactPayload())}), /existing customer/);
 assert.equal(remote.posts(), 1);
});
