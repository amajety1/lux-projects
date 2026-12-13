import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeAvailabilityQuery, parseFreeSlots, readAvailability} from '../lib/availability.mjs';
import {createTestSession, runTestTurn} from '../lib/agent-test/run.mjs';
import {LOCATION} from '../lib/yelp-agent/ghl-client.mjs';
import {SERVICES, zonedTimeToUtc} from '../lib/scheduling.mjs';

const now = zonedTimeToUtc(2026, 12, 9, 10, 0);

function stamp(date, hour, minute) {
 return `${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00-05:00`;
}
function daySlots(date, lastHour = 16) {
 const slots = [];
 for (let hour = 9; hour <= lastHour; hour++) for (const minute of [0, 30]) slots.push(stamp(date, hour, minute));
 return slots;
}
function client(handlers) {
 const calls = [];
 const api = async path => {
  calls.push(path);
  const url = new URL(path, 'https://services.leadconnectorhq.com');
  if (handlers.fail && path.includes(handlers.fail)) throw Error(`GHL GET ${url.pathname} returned 500`);
  if (url.pathname.endsWith('/free-slots')) return handlers.free || {};
  if (url.pathname === '/calendars/events') return {events: (handlers.events || []).filter(event => event.calendarId === url.searchParams.get('calendarId'))};
  throw Error('unexpected ' + path);
 };
 return {api, calls};
}
function calendars(calls, marker) {
 return calls.filter(path => path.includes(marker)).map(path => path.match(/calendars\/([^/?]+)/)?.[1] || '');
}

test('a whole day is a valid query and does not need a clock time or a contact', async () => {
 const {api, calls} = client({free: {'2026-12-10': {slots: daySlots('2026-12-10')}}});
 const result = await readAvailability({api, now, query: {intent: 'browse', service: 'tint', windows: [{date: '2026-12-10'}]}});
 assert.equal(result.kind, 'openings');
 assert.equal(result.queried, true);
 assert.ok(result.openings.length > 3);
 assert.equal(result.more, true);
 assert.equal(result.openings.every(slot => slot.date === '2026-12-10'), true);
 assert.equal(result.openings.some(slot => slot.minutes === 16 * 60 + 30), false);
 assert.equal(result.timezone, 'America/New_York');
 assert.ok(result.at);
 assert.deepEqual(result.searched, [{date: '2026-12-10', start: 0, end: 24 * 60}]);
 assert.equal(calls.some(path => path.includes(SERVICES.ceramic.calendarId)), false);
 assert.equal(calls.filter(path => path.includes('/free-slots')).length, 1);
 assert.ok(calls.some(path => path.includes(`/calendars/${SERVICES.tint.calendarId}/free-slots`)));
 assert.ok(calls.some(path => path.startsWith('/calendars/events') && path.includes(SERVICES.tint.calendarId) && path.includes(LOCATION)));
 assert.ok(calls.some(path => path.startsWith('/calendars/events') && path.includes(SERVICES.tintSpecial.calendarId)));
 assert.equal(calls.some(path => path.startsWith('/contacts')), false);
});

test('multiple windows, a later start, and the earliest opening stay inside the requested span', async () => {
 const free = {'2026-12-10': {slots: daySlots('2026-12-10')}, '2026-12-12': {slots: daySlots('2026-12-12')}, '2026-12-14': {slots: daySlots('2026-12-14')}};
 const {api, calls} = client({free});
 const both = await readAvailability({api, now, query: {intent: 'browse', service: 'tint', windows: [{date: '2026-12-12', start: '09:00', end: '12:00'}, {date: '2026-12-14', start: '12:00', end: '17:00'}]}});
 assert.equal(both.openings.every(slot => (slot.date === '2026-12-12' && slot.minutes < 12 * 60) || (slot.date === '2026-12-14' && slot.minutes >= 12 * 60 && slot.minutes <= 16 * 60)), true);
 assert.equal(both.openings.some(slot => slot.date === '2026-12-10'), false);
 assert.equal(calls.filter(path => path.includes('/free-slots')).length, 1);
 const later = await readAvailability({api, now, query: {intent: 'browse', service: 'tint', windows: [{date: '2026-12-10', start: '15:00', end: '18:00'}]}});
 assert.deepEqual(later.openings.map(slot => slot.minutes), [15 * 60, 15 * 60 + 30, 16 * 60]);
 const earliest = await readAvailability({api, now, query: {intent: 'browse', service: 'tint', order: 'earliest', windows: []}});
 assert.equal(earliest.openings[0].date, '2026-12-10');
 assert.equal(earliest.openings[0].minutes, 9 * 60);
 assert.equal(earliest.query.windows.length, 7);
});

test('a future window beyond four weeks never falls back to earlier availability', async () => {
 const dec12 = zonedTimeToUtc(2026, 12, 12, 12, 0);
 const {api, calls} = client({free: {'2026-12-14': {slots: daySlots('2026-12-14')}}});
 for (const windows of [[{date: '2027-01-15'}], [{date: '2027-01-15', start: 0, end: 1440}], [{date: '2027-01-09', start: '13:00'}]]) {
  const result = await readAvailability({api, now: dec12, query: {intent: 'browse', service: 'ceramic', order: 'earliest', windows}});
  assert.equal(result.kind, 'clarify');
  assert.equal(result.queried, false);
  assert.match(result.clarification, /four weeks/);
  assert.deepEqual(result.openings, []);
 }
 assert.deepEqual(calls, []);
});

test('numeric consultation windows retain their limit and exclude later dates', async () => {
 const dec12 = zonedTimeToUtc(2026, 12, 12, 12, 0);
 const {api, calls} = client({free: {'2027-01-09': {slots: daySlots('2027-01-09')}, '2027-01-15': {slots: daySlots('2027-01-15')}}});
 const result = await readAvailability({api, now: dec12, query: {
  intent: 'browse', service: 'vinyl', purpose: 'consultation', limit: 2,
  windows: [{date: '2027-01-09', start: 11 * 60 + 30, end: 15 * 60}, {date: '2027-01-15', start: 0, end: 1440}],
 }});
 assert.equal(result.kind, 'openings');
 assert.deepEqual(result.openings.map(slot => [slot.date, slot.minutes]), [['2027-01-09', 11 * 60 + 30], ['2027-01-09', 12 * 60]]);
 assert.deepEqual(calendars(calls, '/free-slots'), [SERVICES.custom.calendarId]);
 const params = new URL(calls[0], 'https://services.leadconnectorhq.com').searchParams;
 assert.equal(Number(params.get('endDate')), zonedTimeToUtc(2027, 1, 9, 12, 0).getTime());
});

test('show more continues the same query without another calendar read', async () => {
 const {api, calls} = client({free: {'2026-12-10': {slots: daySlots('2026-12-10')}}});
 const query = {intent: 'browse', service: 'tint', windows: [{date: '2026-12-10'}]};
 const first = await readAvailability({api, now, query});
 const second = await readAvailability({api, now, saved: {query: first.query, openings: first.all, shown: first.shown}, query: {intent: 'browse', service: 'tint', showMore: true}});
 assert.equal(second.fromCache, true);
 assert.equal(second.calls.length, 0);
 assert.equal(second.openings[0].minutes, 15 * 60);
 assert.equal(calls.filter(path => path.includes('/free-slots')).length, 1);
});

test('a service change reads only that calendar, and an unknown service asks instead of guessing', async () => {
 const {api, calls} = client({free: {'2026-12-11': {slots: [stamp('2026-12-11', 10, 0)]}}});
 const ceramic = await readAvailability({api, now, query: {intent: 'browse', service: 'ceramic', windows: [{date: '2026-12-11'}]}});
 assert.equal(ceramic.openings.length, 1);
 assert.deepEqual(calendars(calls, '/free-slots'), [SERVICES.ceramic.calendarId]);
 assert.equal(calls.some(path => path.includes(SERVICES.tint.calendarId)), false);
 const saved = {query: ceramic.query, openings: ceramic.all, shown: ceramic.shown};
 const again = normalizeAvailabilityQuery({intent: 'browse', service: 'ceramic'}, {now, saved});
 assert.equal(again.windows[0].date, '2026-12-11');
 let used = false;
 const unknown = await readAvailability({api: async () => { used = true; return {}; }, now, query: {intent: 'browse', service: SERVICES.tint.calendarId, windows: [{date: '2026-12-10'}]}});
 assert.equal(unknown.kind, 'clarify');
 assert.equal(unknown.queried, false);
 assert.match(unknown.clarification, /Which service/);
 assert.equal(used, false);
});

test('shared tint capacity and the PPF drop-off exception are applied to free slots', async () => {
 const blocked = {id: 'busy', calendarId: SERVICES.tintSpecial.calendarId, startTime: zonedTimeToUtc(2026, 12, 10, 10, 0).toISOString(), endTime: zonedTimeToUtc(2026, 12, 10, 12, 0).toISOString(), appointmentStatus: 'confirmed', description: 'luxPurpose=drop_off'};
 const tint = client({free: {'2026-12-10': {slots: [stamp('2026-12-10', 10, 0), stamp('2026-12-10', 13, 0)]}}, events: [blocked]});
 const shared = await readAvailability({api: tint.api, now, query: {intent: 'browse', service: 'tint', windows: [{date: '2026-12-10'}]}});
 assert.deepEqual(shared.openings.map(slot => slot.minutes), [13 * 60]);
 const dropOff = {id: 'ppf1', calendarId: SERVICES.ppf.calendarId, startTime: zonedTimeToUtc(2026, 12, 11, 9, 0).toISOString(), endTime: zonedTimeToUtc(2026, 12, 11, 21, 0).toISOString(), appointmentStatus: 'confirmed', description: 'luxPurpose=drop_off'};
 const ppf = client({free: {'2026-12-11': {slots: [stamp('2026-12-11', 9, 0)]}}, events: [dropOff]});
 const taken = await readAvailability({api: ppf.api, now, query: {intent: 'browse', service: 'ppf', purpose: 'drop_off', windows: [{date: '2026-12-11'}]}});
 assert.equal(taken.kind, 'empty');
 assert.match(taken.exception, /one drop-off per day/);
 assert.equal(taken.error || '', '');
 const open = client({free: {'2026-12-11': {slots: [stamp('2026-12-11', 9, 0)]}}});
 const available = await readAvailability({api: open.api, now, query: {intent: 'browse', service: 'ppf', purpose: 'drop_off', windows: [{date: '2026-12-11'}]}});
 assert.equal(available.kind, 'openings');
 assert.match(available.exception, /GoHighLevel free slots do not encode/);
});

test('an empty day, a calendar failure, and a missing appointment read stay different', async () => {
 const empty = client({free: {'2026-12-13': {slots: [stamp('2026-12-13', 10, 0)]}}});
 const sunday = await readAvailability({api: empty.api, now, query: {intent: 'browse', service: 'tint', windows: [{date: '2026-12-13'}]}});
 assert.equal(sunday.kind, 'empty');
 assert.equal(sunday.searched[0].date, '2026-12-13');
 assert.equal(sunday.error || '', '');
 const down = client({fail: '/free-slots', free: {}});
 const failure = await readAvailability({api: down.api, now, query: {intent: 'browse', service: 'tint', windows: [{date: '2026-12-10'}]}});
 assert.equal(failure.kind, 'api-error');
 assert.equal(failure.openings.length, 0);
 assert.match(failure.error, /free-slots/);
 const partial = client({fail: '/calendars/events', free: {'2026-12-10': {slots: [stamp('2026-12-10', 10, 0)]}}});
 const unread = await readAvailability({api: partial.api, now, query: {intent: 'browse', service: 'tint', windows: [{date: '2026-12-10'}]}});
 assert.equal(unread.kind, 'api-error');
 assert.match(unread.note, /Existing appointments could not be read/);
 assert.equal(unread.openings.length, 0);
});

test('a lookup records GHL slots, backend rejections, and a failed read separately', async () => {
 const none = client({free: {'2026-12-10': {slots: []}}});
 const empty = await readAvailability({api: none.api, now, query: {intent: 'browse', service: 'tint', windows: [{date: '2026-12-10'}]}});
 assert.equal(empty.kind, 'empty');
 assert.equal(empty.lookup.outcome, 'ghl-empty');
 assert.equal(empty.lookup.outcomeText, 'GHL returned no slots.');
 assert.equal(empty.lookup.ghlCount, 0);
 const sunday = client({free: {'2026-12-13': {slots: [stamp('2026-12-13', 10, 0)]}}});
 const closed = await readAvailability({api: sunday.api, now, query: {intent: 'browse', service: 'tint', windows: [{date: '2026-12-13'}]}});
 assert.equal(closed.kind, 'empty');
 assert.equal(closed.lookup.outcome, 'rejected-all');
 assert.equal(closed.lookup.outcomeText, 'Backend rejected all slots.');
 assert.equal(closed.lookup.ghlCount, 1);
 assert.equal(closed.lookup.rejected[0].reason, 'closed');
 assert.equal(closed.lookup.passedCount, 0);
 const blockedStart = zonedTimeToUtc(2026, 12, 10, 10, 0).toISOString();
 const blockedEnd = zonedTimeToUtc(2026, 12, 10, 12, 0).toISOString();
 const blocked = client({free: {'2026-12-10': {slots: [stamp('2026-12-10', 10, 0), stamp('2026-12-10', 13, 0)]}}, events: [{id: 'appt-keep', calendarId: SERVICES.tint.calendarId, startTime: blockedStart, endTime: blockedEnd, appointmentStatus: 'confirmed', contactId: 'other-person', title: 'Pat Customer', description: 'pat@example.com'}]});
 const partial = await readAvailability({api: blocked.api, now, query: {intent: 'browse', service: 'tint', windows: [{date: '2026-12-10'}]}});
 assert.equal(partial.kind, 'openings');
 assert.equal(partial.lookup.outcome, 'openings');
 assert.equal(partial.lookup.request.calendarId, SERVICES.tint.calendarId);
 assert.equal(partial.lookup.rules.durationMinutes, 120);
 assert.equal(partial.lookup.rules.bufferMinutes, 60);
 assert.equal(partial.lookup.rules.notice, '2 hours');
 assert.equal(partial.lookup.rejected[0].appointment.id, 'appt-keep');
 assert.equal(partial.lookup.rejected[0].appointment.start, blockedStart);
 assert.equal(partial.lookup.rejected[0].appointment.end, blockedEnd);
 assert.equal(JSON.stringify(partial.lookup).includes('pat@example.com') || JSON.stringify(partial.lookup).includes('other-person'), false);
 assert.deepEqual(partial.openings.map(slot => slot.start), partial.lookup.passed.map(slot => slot.start));
 const down = client({fail: '/free-slots', free: {}});
 const failure = await readAvailability({api: down.api, now, query: {intent: 'browse', service: 'ceramic', windows: [{date: '2026-12-10'}]}});
 assert.equal(failure.kind, 'api-error');
 assert.equal(failure.lookup.outcome, 'lookup-failed');
 assert.equal(failure.lookup.outcomeText, 'Lookup failed.');
 assert.equal(failure.lookup.ghlCount, 0);
});

test('free-slot strings and slot objects are both kept', () => {
 assert.deepEqual(parseFreeSlots({'2026-12-10': {slots: [stamp('2026-12-10', 9, 0), {startTime: stamp('2026-12-10', 10, 0)}]}}).length, 2);
});

test('the dashboard trace shows the query, the live reads, and a clarification', async () => {
 const state = createTestSession({owner: 'sam', mode: 'simulated', now});
 const calls = [];
 const fetchImpl = async (url, init = {}) => {
  calls.push({url, method: init.method || 'GET'});
  const path = new URL(url).pathname;
  if (path === '/contacts/search') return Response.json({contacts: []});
  if (path.endsWith('/free-slots')) return Response.json({'2026-12-10': {slots: daySlots('2026-12-10', 12)}});
  if (path === '/calendars/events') return Response.json({events: []});
  return Response.json({message: 'missing'}, {status: 404});
 };
 const complete = async messages => {
  const system = String(messages[0]?.content || '');
  if (system.includes('LUX_INTERPRET_V1')) {
   const latest = JSON.parse(messages.at(-1).content).conversation.filter(message => message.role === 'user').at(-1).content;
   if (/which service/i.test(latest)) return JSON.stringify({availability: {intent: 'browse', windows: [{date: '2026-12-10'}]}});
   return JSON.stringify({availability: {intent: 'browse', service: 'tint', windows: [{date: '2026-12-10'}]}});
  }
  const booking = JSON.parse(messages.at(-1).content).toolResult;
  if (booking.type === 'availability-clarify') return JSON.stringify({reply: booking.availability.clarification});
  return JSON.stringify({reply: `These times are open: ${booking.offers.map(offer => offer.label).join('; ')}.`});
 };
 const report = await runTestTurn(state, {text: "What's available tomorrow for window tint?", token: 'test-token', fetchImpl, complete, now: () => now.toISOString(), pause: async () => {}});
 assert.equal(report.availability.queried, true);
 assert.equal(report.availability.kind, 'openings');
 assert.ok(report.availability.openings.length > 3);
 assert.ok(report.reply.includes('9:00 AM'));
 assert.equal(report.writes.length, 0);
 assert.ok(report.availability.calls.some(call => call.path.includes('free-slots') && call.calendarId === SERVICES.tint.calendarId));
 assert.equal(report.availability.calls.some(call => call.calendarId === SERVICES.ceramic.calendarId), false);
 assert.equal(calls.some(call => call.method !== 'GET' && !String(call.url).includes('/contacts/search')), false);
 const unclear = createTestSession({owner: 'sam', mode: 'simulated', now});
 const second = await runTestTurn(unclear, {text: 'Which service is open tomorrow?', token: 'test-token', fetchImpl, complete, now: () => now.toISOString(), pause: async () => {}});
 assert.equal(second.availability.queried, false);
 assert.match(second.availability.clarification, /Which service/);
 assert.equal(second.availability.calls.length, 0);
 assert.equal(second.writes.length, 0);
 const quiet = createTestSession({owner: 'sam', mode: 'simulated', now});
 const emptyFetch = async (url, init = {}) => {
  const path = new URL(url).pathname;
  if (path === '/contacts/search') return Response.json({contacts: []});
  if (path.endsWith('/free-slots')) return Response.json({'2026-12-10': {slots: []}});
  if (path === '/calendars/events') return Response.json({events: []});
  return Response.json({message: 'missing'}, {status: 404});
 };
 const emptyTurn = await runTestTurn(quiet, {text: "What's available tomorrow for window tint?", token: 'test-token', fetchImpl: emptyFetch, complete, now: () => now.toISOString(), pause: async () => {}});
 const emptyLookup = emptyTurn.activity.steps.find(step => step.kind === 'availability').request.lookup;
 assert.equal(emptyLookup.outcomeText, 'GHL returned no slots.');
 assert.equal(emptyTurn.availability.kind, 'empty');
 assert.equal(emptyTurn.writes.length, 0);
});
