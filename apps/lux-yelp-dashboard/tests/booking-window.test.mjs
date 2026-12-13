// Mocked calendar reads and simulated appointment writes. No live GoHighLevel appointment is created.
import test from 'node:test';
import assert from 'node:assert/strict';
import {SERVICES, slotAllowed} from '../lib/scheduling.mjs';
import {bookingReadWindow, commitBooking} from '../lib/ghl-booking.mjs';
import {handleCustomerTurn} from '../lib/yelp-agent/customer-turn.mjs';
import {createActivity, recordGhlCall} from '../lib/agent-activity.mjs';
import {loadBookingSchedule} from '../lib/ghl-booking.mjs';

const NOW = new Date('2026-12-08T15:00:00.000Z');
const SLOT = '2026-12-12T19:30:00.000Z';
const OTHER = [SERVICES.ppf, SERVICES.ceramic, SERVICES.detailing, SERVICES.ecu, SERVICES.vinyl, SERVICES.custom].map(service => service.calendarId);

function store() {
 const values = new Map();
 return {async acquire(key, owner){if (values.has(key)) return false; values.set(key, {owner, created: new Date().toISOString()}); return true;}, async release(key, owner){if (values.get(key)?.owner === owner) values.delete(key);}, async get(key){return values.has(key) ? structuredClone(values.get(key)) : null;}, async set(key, value){values.set(key, structuredClone(value));}};
}
function event(calendarId, start, end) {
 return {id: 'evt-' + start, calendarId, contactId: 'someone', startTime: start, endTime: end, appointmentStatus: 'confirmed', description: 'luxPurpose=drop_off'};
}
function calendarApi(options = {}) {
 const calls = [];
 let posts = 0;
 const api = async (path, method = 'GET') => {
  const id = OTHER.find(item => path.includes(item));
  if (id) throw new Error('unrelated calendar was queried ' + id);
  calls.push({path, method});
  if (options.fail && options.fail(path, method)) {
   const error = new Error('The operation was aborted due to timeout');
   error.name = 'TimeoutError';
   throw error;
  }
  if (method === 'POST') {
   posts += 1;
   if (options.timeoutPosts && posts <= options.timeoutPosts) {
    options.saved = {id: 'appt-timeout-1', calendarId: SERVICES.tint.calendarId, contactId: 'contact-1', startTime: SLOT, endTime: SLOT, appointmentStatus: 'confirmed', description: 'luxPurpose=drop_off'};
    const error = new Error('The operation was aborted due to timeout');
    error.name = 'TimeoutError';
    throw error;
   }
   return {id: 'simappt' + 'ab'.repeat(8)};
  }
  if (path.includes('/calendars/events')) {
   const calendarId = new URLSearchParams(path.split('?')[1]).get('calendarId');
   const visible = typeof options.events === 'function' ? options.events(calls) : (options.events || []);
   return {events: visible.filter(item => item.calendarId === calendarId)};
  }
  if (path.startsWith('/calendars/')) return {calendar: {teamMembers: []}};
  return {events: []};
 };
 return {api, calls, posts: () => posts};
}
function request(extra = {}) {
 return {serviceKey: 'tint', purpose: 'drop_off', start: SLOT, leadId: 'lead-1', contactId: 'contact-1', ...extra};
}
const phone = '+12025550134';
const email = 'pat@example.com';

function interpret(kind) {
 if (kind === 'saturday') return {scheduling: false, availability: {intent: 'browse', service: 'tint', windows: [{date: '2026-12-12'}]}};
 if (kind === 'two-thirty') return {scheduling: true, preference: {date: '2026-12-12', time: '14:30', evidence: '2:30'}, availability: {intent: 'none'}};
 return {scheduling: true, selection: {accept: true, index: 0, evidence: 'yes'}, availability: {intent: 'book'}};
}
async function turn(verified, text, kind, remote, activity) {
 return handleCustomerTurn({
  messages: [{role: 'user', content: text}],
  verified,
  now: NOW,
  activity,
  resolveContact: async () => ({contact: {id: 'contact-1', tags: ['lux-yelp-test']}}),
  loadSchedule: query => loadBookingSchedule(remote.api, {...query, now: NOW}),
  loadAvailability: async () => ({ok: true, queried: true, kind: 'openings', openings: [{label: 'Saturday, December 12 at 2:30 PM', start: SLOT, end: '2026-12-12T21:30:00.000Z', date: '2026-12-12', minutes: 14 * 60}], all: [{label: 'Saturday, December 12 at 2:30 PM', start: SLOT, end: '2026-12-12T21:30:00.000Z', date: '2026-12-12', minutes: 14 * 60}], query: {service: 'tint', purpose: 'drop_off', windows: [{date: '2026-12-12'}]}, searched: [{date: '2026-12-12'}]}),
  commit: query => commitBooking({api: remote.api, store: remote.store, request: query, now: NOW}),
  complete: async messages => {
   const system = String(messages[0]?.content || '');
   if (system.includes('LUX_INTERPRET_V1')) return JSON.stringify(interpret(kind));
   const tool = JSON.parse(messages.at(-1).content).toolResult || {};
   if (tool.appointmentId) return JSON.stringify({reply: `You're booked for Saturday at 2:30. Appointment ${tool.appointmentId}.`});
   if (tool.type === 'offer' && tool.exact) return JSON.stringify({reply: `${tool.offers[0].label} is open. Want us to book it?`});
   if (tool.type === 'offer') return JSON.stringify({reply: `That one's taken. We can do ${tool.offers.map(item => item.label).join('; ')}.`});
   if (tool.type === 'calendar-unavailable' || tool.type === 'failed') return JSON.stringify({reply: 'We could not read the calendar, so that drop-off was not booked.'});
   return JSON.stringify({reply: 'Saturday we can do 2:30. Any of those work?'});
  },
 });
}

test('a tint confirmation reads only the shared tint calendars around the slot and books once', async () => {
 const window = bookingReadWindow(SERVICES.tint, SLOT, 'slot', NOW);
 assert.equal(window.start, Date.parse(SLOT) - (120 + 60) * 60000);
 assert.equal(window.end, Date.parse(SLOT) + (120 + 60) * 60000);
 const remote = calendarApi();
 remote.store = store();
 const activity = createActivity({scope: 'test', eventId: 'yes', agentVersion: 'test', at: NOW.toISOString()});
 let verified = {service: 'tint', phone, email, offers: []};
 verified = (await turn(verified, 'whats availability this saturday?', 'saturday', remote, null)).verified;
 assert.equal(remote.calls.length, 0);
 const offered = await turn(verified, '2:30', 'two-thirty', remote, null);
 assert.match(offered.result.candidate.reply, /2:30/);
 assert.match(offered.result.candidate.reply, /book/i);
 assert.equal(remote.posts(), 0);
 const eventCalls = remote.calls.filter(call => call.path.includes('/calendars/events'));
 assert.equal(eventCalls.length, 2);
 assert.equal(eventCalls.every(call => call.path.includes(SERVICES.tint.calendarId) || call.path.includes(SERVICES.tintSpecial.calendarId)), true);
 const range = new URLSearchParams(eventCalls[0].path.split('?')[1]);
 assert.equal(range.get('startTime'), String(window.start));
 assert.equal(range.get('endTime'), String(window.end));
 const booked = await turn(offered.verified, 'yes', 'yes', remote, activity);
 assert.equal(remote.posts(), 1);
 assert.match(booked.result.candidate.reply, /simappt/);
 const again = await turn(booked.verified, 'yes', 'yes', remote, null);
 assert.equal(remote.posts(), 1);
 assert.match(again.result.candidate.reply, /simappt/);
 const record = activity.export();
 const booking = record.steps.find(step => step.kind === 'booking');
 assert.match(booking.result, /Simulated successfully/);
 assert.match(booked.schedule.appointment.id, /simappt/);
});

test('an unrelated calendar failure is never queried for a tint booking', async () => {
 const remote = calendarApi();
 const booked = await commitBooking({api: remote.api, store: store(), request: request(), now: NOW});
 assert.equal(booked.status, 'created');
 assert.equal(remote.calls.some(call => OTHER.some(id => call.path.includes(id))), false);
});

test('clarifying drop-off does not accept the only saved appointment offer', async () => {
 const messages = [
  {role: 'assistant', content: 'Saturday at 2:30 PM is open. Want us to book it?'},
  {role: 'user', content: 'I would drop off.'},
 ];
 const result = await handleCustomerTurn({
  messages, now: NOW,
  verified: {service: 'tint', phone, email, offers: [{start: SLOT, label: 'Saturday at 2:30 PM'}], preference: {date: '2026-12-12', minutes: 14 * 60 + 30}},
  resolveContact: async () => ({contact: {id: 'contact-1'}}),
  loadSchedule: async () => ({events: [], exceptions: {}}),
  commit: async () => assert.fail('An appointment requires the customer to accept the offered time.'),
  complete: async request => request[0].content.includes('LUX_INTERPRET_V1')
   ? JSON.stringify({scheduling: true})
   : JSON.stringify({reply: 'Saturday at 2:30 PM is open for drop-off. Would you like to reserve it?'}),
 });
 assert.equal(result.schedule.booked, false);
 assert.equal(result.schedule.phase, 'offering');
});

test('a tint special appointment blocks the shared regular tint slot', async () => {
 const remote = calendarApi({events: [event(SERVICES.tintSpecial.calendarId, '2026-12-12T18:00:00.000Z', '2026-12-12T20:00:00.000Z')]});
 const blocked = await commitBooking({api: remote.api, store: store(), request: request(), now: NOW});
 assert.equal(blocked.status, 'unavailable');
 assert.equal(blocked.reason, 'conflict');
 assert.equal(blocked.attempted, false);
 assert.equal(remote.posts(), 0);
});

test('a failed tint calendar read stops the booking and keeps the original exception', async () => {
 const remote = calendarApi({fail: path => path.includes('/calendars/events')});
 const activity = createActivity({scope: 'test', eventId: 'fail', agentVersion: 'test', at: NOW.toISOString()});
 const wrapped = (path, method, body) => recordGhlCall(remote.api, activity, path, method, body);
 const failed = await commitBooking({api: wrapped, store: store(), request: request(), now: NOW});
 assert.equal(failed.status, 'failed');
 assert.equal(failed.attempted, false);
 assert.match(failed.error, /window tint/);
 assert.match(failed.error, /aborted due to timeout/);
 assert.doesNotMatch(failed.error, /no opening was offered/);
 assert.equal(remote.posts(), 0);
 const record = activity.export();
 const read = record.steps.find(step => step.name === 'Calendar events');
 assert.equal(read.outcome, 'failed');
 assert.equal(read.transport, 'live');
 assert.equal(read.httpStatus, 0);
 assert.match(read.error, /aborted due to timeout/);
 assert.match(read.request.route, /\/calendars\/events/);
 assert.match(read.request.query, new RegExp(SERVICES.tint.calendarId));
});

test('a slot taken between the offer and confirmation gets alternatives and no appointment', async () => {
 const remote = calendarApi({events(calls) {
  const reads = calls.filter(call => call.path.includes('/calendars/events')).length;
  return reads > 4 ? [event(SERVICES.tintSpecial.calendarId, '2026-12-12T18:00:00.000Z', '2026-12-12T20:00:00.000Z')] : [];
 }});
 remote.store = store();
 let verified = {service: 'tint', phone, email, offers: []};
 verified = (await turn(verified, '2:30', 'two-thirty', remote, null)).verified;
 const answer = await turn(verified, 'yes', 'yes', remote, null);
 assert.equal(remote.posts(), 0);
 assert.match(answer.result.candidate.reply, /taken/i);
 assert.match(answer.result.candidate.reply, /\d(?::\d\d)?\s*(?:AM|PM)/i);
 assert.equal(answer.verified.offers.some(item => item.start === SLOT), false);
});

test('buffer boundaries include an earlier overlapping appointment and exclude one that ends first', () => {
 const open = slotAllowed({service: SERVICES.tint, purpose: 'drop_off', start: SLOT, now: NOW, events: [{calendarId: SERVICES.tintSpecial.calendarId, start: '2026-12-12T17:00:00.000Z', end: '2026-12-12T19:00:00.000Z', status: 'confirmed'}]});
 assert.equal(open.ok, true);
 const blocked = slotAllowed({service: SERVICES.tint, purpose: 'drop_off', start: SLOT, now: NOW, events: [{calendarId: SERVICES.tint.calendarId, start: '2026-12-12T17:00:00.000Z', end: '2026-12-12T19:00:00.000Z', status: 'confirmed'}]});
 assert.equal(blocked.ok, false);
 assert.equal(blocked.reason, 'conflict');
 const day = bookingReadWindow(SERVICES.ppf, '2026-12-12T21:00:00.000Z', 'slot', NOW);
 assert.ok(day.start <= Date.parse('2026-12-12T05:00:00.000Z'));
 assert.ok(day.end >= Date.parse('2026-12-13T04:59:00.000Z'));
});

test('a timed-out appointment create is reconciled without a second appointment', async () => {
 let posts = 0;
 const saved = store();
 const created = {id: 'appt-timeout-1', calendarId: SERVICES.tint.calendarId, contactId: 'contact-1', startTime: SLOT, endTime: SLOT, appointmentStatus: 'confirmed', description: 'luxPurpose=drop_off'};
 const api = async (path, method = 'GET') => {
  if (OTHER.some(id => path.includes(id))) throw new Error('unrelated calendar was queried');
  if (method === 'POST') {
   posts += 1;
   const error = new Error('The operation was aborted due to timeout');
   error.name = 'TimeoutError';
   throw error;
  }
  if (path.includes('/calendars/events')) return {events: []};
  if (path.startsWith('/calendars/')) return {calendar: {teamMembers: []}};
  return {};
 };
 const first = await commitBooking({api, store: saved, request: request(), now: NOW});
 assert.equal(first.status, 'uncertain');
 assert.equal(posts, 2);
 const second = await commitBooking({api: async (path, method = 'GET') => {
  if (method === 'POST') throw new Error('a second appointment was created');
  if (path.includes('/calendars/events')) return {events: [created]};
  if (path.startsWith('/calendars/')) return {calendar: {teamMembers: []}};
  return {events: []};
 }, store: saved, request: request(), now: NOW});
 assert.equal(second.status, 'created');
 assert.equal(second.appointmentId, 'appt-timeout-1');
 assert.equal(posts, 2);
});
