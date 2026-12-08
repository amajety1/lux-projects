// Mocked calendar reads and a simulated appointment write. No live GoHighLevel appointment is created.
import test from 'node:test';
import assert from 'node:assert/strict';
import {SERVICES} from '../lib/scheduling.mjs';
import {commitBooking, loadBookingSchedule} from '../lib/ghl-booking.mjs';
import {loadBookingExample} from '../lib/booking-example.mjs';
import {createTestSession, bindSessionStore} from '../lib/agent-test/run.mjs';
import {handleCustomerTurn} from '../lib/yelp-agent/customer-turn.mjs';

const NOW = new Date('2026-12-08T15:00:00.000Z');
const SLOT = '2026-12-12T19:30:00.000Z';
const MORNING = '2026-12-12T15:00:00.000Z';
const OTHER = [SERVICES.ppf, SERVICES.ceramic, SERVICES.detailing, SERVICES.ecu, SERVICES.vinyl, SERVICES.custom].map(service => service.calendarId);

function apiFor(options = {}) {
 const calls = [];
 let posts = 0;
 const api = async (path, method = 'GET') => {
  if (OTHER.some(id => path.includes(id))) throw new Error('unrelated calendar was queried');
  calls.push({path, method});
  if (options.fail && path.includes('/calendars/events')) {
   const error = new Error('The operation was aborted due to timeout');
   error.name = 'TimeoutError';
   throw error;
  }
  if (method === 'POST') {
   posts += 1;
   return {id: 'simappt' + 'ab'.repeat(8)};
  }
  if (path.includes('/calendars/events')) return {events: options.events || []};
  if (path.includes('free-slots')) return {slots: options.slots || [MORNING, '2026-12-12T19:00:00.000Z', SLOT]};
  if (path.startsWith('/calendars/')) return {calendar: {teamMembers: []}};
  return {};
 };
 return {api, calls, posts: () => posts};
}

test('the booking example stops before yes and rechecks only the tint calendars', async () => {
 const remote = apiFor();
 const state = createTestSession({owner: 'sam', mode: 'simulated', now: NOW});
 const seeded = await loadBookingExample({state, api: remote.api, now: NOW});
 const text = seeded.messages.map(message => message.content).join('\n');
 assert.match(text, /window tint/);
 assert.match(text, /MEGAMAX/);
 assert.match(text, /202-555-0134/);
 assert.match(text, /pat@example.com/);
 assert.match(text, /this Saturday at 2:30/);
 assert.equal(seeded.messages.at(-1).role, 'assistant');
 assert.match(seeded.messages.at(-1).content, /Want us to book it\?/);
 assert.equal(seeded.messages.some(message => message.role === 'user' && message.content.trim().toLowerCase() === 'yes'), false);
 assert.equal(seeded.ready, true);
 assert.equal(remote.posts(), 0);
 const saved = state.values['lead-state:' + state.leadId];
 assert.equal(saved.verified.service, 'tint');
 assert.equal(saved.verified.specialConfirmed, false);
 assert.equal(saved.verified.phone, '+12025550134');
 assert.equal(saved.verified.email, 'pat@example.com');
 assert.equal(saved.verified.preference.date, '2026-12-12');
 assert.equal(saved.verified.preference.minutes, 14 * 60 + 30);
 assert.equal(saved.verified.offers.length, 1);
 assert.equal(saved.verified.offers[0].start, SLOT);
 assert.equal(saved.schedule.booked, false);
 assert.equal(saved.schedule.appointment, null);
 const paths = remote.calls.map(call => call.path);
 assert.equal(paths.some(path => path.includes('/free-slots') && path.includes(SERVICES.tint.calendarId)), true);
 assert.equal(paths.filter(path => path.includes('/calendars/events') && path.includes(SERVICES.tint.calendarId)).length, 1);
 assert.equal(paths.filter(path => path.includes('/calendars/events') && path.includes(SERVICES.tintSpecial.calendarId)).length, 1);
 assert.equal(paths.some(path => OTHER.some(id => path.includes(id))), false);
});

test('an edited time is rechecked, and a tint-special conflict blocks that slot', async () => {
 const remote = apiFor({events: [{id: 'evt-1', calendarId: SERVICES.tintSpecial.calendarId, contactId: 'someone', startTime: '2026-12-12T18:00:00.000Z', endTime: '2026-12-12T20:00:00.000Z', appointmentStatus: 'confirmed', description: 'luxPurpose=drop_off'}]});
 const state = createTestSession({owner: 'sam', mode: 'simulated', now: NOW});
 const seeded = await loadBookingExample({state, api: remote.api, now: NOW});
 assert.equal(seeded.ready, false);
 assert.match(seeded.messages.at(-1).content, /isn't open/);
 assert.match(seeded.messages.at(-1).content, /10:00 AM/);
 assert.doesNotMatch(seeded.messages.at(-1).content, /Want us to book it/);
 const edited = seeded.messages.map(message => ({...message}));
 edited[4] = {role: 'user', content: 'this Saturday at 10'};
 const again = await loadBookingExample({state, api: remote.api, now: NOW, messages: edited});
 assert.equal(again.ready, true);
 assert.match(again.messages.at(-1).content, /10:00 AM is open\. Want us to book it\?/);
 assert.equal(remote.posts(), 0);
});

test('a failed tint read stays visible and does not create an appointment', async () => {
 const remote = apiFor({fail: true});
 const state = createTestSession({owner: 'sam', mode: 'simulated', now: NOW});
 const seeded = await loadBookingExample({state, api: remote.api, now: NOW});
 assert.equal(seeded.ready, false);
 assert.match(seeded.messages.at(-1).content, /couldn't read the calendar/);
 assert.match(seeded.messages.at(-1).content, /aborted due to timeout/);
 assert.doesNotMatch(seeded.messages.at(-1).content, /no opening was offered|Want us to book it/);
 assert.equal(remote.posts(), 0);
 assert.equal(remote.calls.some(call => OTHER.some(id => call.path.includes(id))), false);
});

test('yes after the example books once, and a repeated yes does not create another', async () => {
 const remote = apiFor();
 const state = createTestSession({owner: 'sam', mode: 'simulated', now: NOW});
 const seeded = await loadBookingExample({state, api: remote.api, now: NOW});
 const saved = state.values['lead-state:' + state.leadId];
 const store = bindSessionStore(state);
 const book = () => handleCustomerTurn({
  messages: [...saved.messages, {role: 'user', content: 'yes'}],
  verified: saved.verified,
  now: NOW,
  resolveContact: async () => ({contact: {id: 'contact-1', tags: ['lux-yelp-test']}}),
  loadSchedule: query => loadBookingSchedule(remote.api, {...query, now: NOW}),
  loadAvailability: async () => { throw new Error('the confirmation should not browse again'); },
  commit: query => commitBooking({api: remote.api, store, request: {...query, leadId: state.leadId, contactId: 'contact-1'}, now: NOW}),
  complete: async messages => {
   const system = String(messages[0]?.content || '');
   if (system.includes('LUX_INTERPRET_V1')) return JSON.stringify({scheduling: true, asksPrice: false, selection: {accept: true, index: 0, time: '14:30', evidence: 'yes'}, availability: {intent: 'book', service: 'tint', windows: [{date: '2026-12-12'}]}});
   return JSON.stringify({reply: 'Saturday, December 12 at 2:30 PM is confirmed in this chat.'});
  },
 });
 const first = await book();
 assert.equal(remote.posts(), 1);
 assert.match(first.schedule.appointment.id, /^simappt/);
 const second = await book();
 assert.equal(remote.posts(), 1);
 assert.equal(second.schedule.appointment.id, first.schedule.appointment.id);
});
