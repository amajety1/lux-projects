import test from 'node:test';
import assert from 'node:assert/strict';
import {ASK_CERAMIC, ASK_MULTI, ASK_SERVICE, ASK_SPECIAL, AUDIT_STAFF, SERVICES, auditStaffChanges, bookingAction, bookingResult, creationFlags, hoursFor, isoWithOffset, openSlots, parsePreference, parts, planVisit, slotAllowed, staffAssignmentChanges, zonedTimeToUtc} from '../lib/scheduling.mjs';
import {commitBooking} from '../lib/ghl-booking.mjs';

const now = zonedTimeToUtc(2026, 12, 9, 10, 0); // Wednesday 10:00
const phone = '+17035550100', email = 'jeff@example.com';
const contact = {knownPhone: phone, knownEmail: email, now, context: {events: [], exceptions: {}}};
function at(year, month, day, hour, minute) {return zonedTimeToUtc(year, month, day, hour, minute);}
function event(service, start, end, purpose = '') {
 return {calendarId: service.calendarId, start: start.toISOString(), end: end.toISOString(), status: 'confirmed', description: purpose ? `luxPurpose=${purpose}` : '', purpose};
}

test('New York offsets follow daylight-saving changes', () => {
 const winter = at(2026, 1, 15, 10, 0);
 const summer = at(2026, 7, 15, 10, 0);
 assert.equal(winter.toISOString(), '2026-01-15T15:00:00.000Z');
 assert.equal(summer.toISOString(), '2026-07-15T14:00:00.000Z');
 assert.equal(isoWithOffset(winter).endsWith('-05:00'), true);
 assert.equal(isoWithOffset(summer).endsWith('-04:00'), true);
 assert.equal(isoWithOffset(at(2026, 3, 7, 10, 0)).endsWith('-05:00'), true);
 assert.equal(isoWithOffset(at(2026, 3, 8, 10, 0)).endsWith('-04:00'), true);
 assert.equal(isoWithOffset(at(2026, 10, 31, 10, 0)).endsWith('-04:00'), true);
 assert.equal(isoWithOffset(at(2026, 11, 1, 10, 0)).endsWith('-05:00'), true);
});

test('a named day is queried before anyone asks for a clock time', () => {
 const listed = bookingAction({serviceKey: 'tint', preference: {date: '2026-12-10', minutes: null, flexible: true}, knownPhone: phone, knownEmail: email, now, context: {events: [], exceptions: {}}});
 assert.equal(listed.type, 'offer');
 assert.equal(listed.day, true);
 assert.ok(listed.offers.length > 3);
 assert.equal(listed.offers.every(slot => slot.date === '2026-12-10'), true);
 assert.equal(bookingAction({serviceKey: 'tint', preference: {date: '2026-12-10', minutes: null}, knownPhone: phone, knownEmail: email, now, context: null}).type, 'need-calendar');
 assert.equal(bookingAction({serviceKey: 'tint', preference: null, knownPhone: phone, knownEmail: email, now}).type, 'need-time');
 assert.equal(parsePreference('can you check availability tmr?', now).date, '2026-12-10');
});

test('a requested time beyond the window does not request contact details or the calendar', () => {
 const dec12 = at(2026, 12, 12, 12, 0);
 for (const preference of [{date: '2027-01-15', minutes: null}, {date: '2027-01-09', minutes: 13 * 60}]) {
  const result = bookingAction({serviceKey: 'ceramic', preference, now: dec12});
  assert.equal(result.type, 'outside-horizon');
  assert.equal(result.schedule.diagnostics.kind, 'outside-horizon');
  assert.deepEqual(result.offers, []);
  assert.deepEqual(result.missing, []);
  assert.equal(result.commit, null);
 }
});

test('a requested date is preserved when the exact time or previous offer is unavailable', () => {
 const preference = {date: '2026-12-13', minutes: 10 * 60}; // Sunday
 const requested = bookingAction({serviceKey: 'tint', preference, ...contact});
 assert.equal(requested.type, 'no-opening');
 assert.equal(requested.handoff, true);
 assert.match(requested.schedule.detail, /2026-12-13/);
 assert.deepEqual(requested.offers, []);

 const offeredStart = at(2026, 12, 12, 12, 0);
 const offeredEnd = at(2026, 12, 12, 14, 0);
 const selected = {serviceKey: 'tint', selection: {accept: true, index: 0}, offers: [{start: offeredStart.toISOString(), end: offeredEnd.toISOString()}], ...contact};
 const available = bookingAction({...selected, context: {events: [event(SERVICES.tint, offeredStart, offeredEnd)], exceptions: {}}});
 assert.equal(available.type, 'offer');
 assert.equal(available.schedule.diagnostics.kind, 'occupied');
 assert.ok(available.offers.length > 0);
 assert.ok(available.offers.every(slot => slot.date === '2026-12-12'));
 assert.equal(available.commit, null);

 const fullDay = event(SERVICES.tint, at(2026, 12, 12, 9, 0), at(2026, 12, 12, 18, 0));
 const unavailable = bookingAction({...selected, context: {events: [fullDay], exceptions: {}}});
 assert.equal(unavailable.type, 'no-opening');
 assert.deepEqual(unavailable.offers, []);
 assert.equal(unavailable.commit, null);
});

test('hours are Monday through Saturday, Sunday stays closed, and a date exception wins', () => {
 assert.equal(hoursFor('2026-12-12').closed, false);
 assert.equal(hoursFor('2026-12-12').open, 9 * 60);
 assert.equal(hoursFor('2026-12-13').closed, true);
 assert.deepEqual(hoursFor('2026-12-25', {'2026-12-25': {closed: true}}), {closed: true});
 assert.equal(hoursFor('2026-12-14', {'2026-12-14': {open: 12 * 60, close: 15 * 60}}).open, 12 * 60);
});

test('notice, four-week, latest-start and buffer boundaries reject the near side', () => {
 const tint = SERVICES.tint;
 const start = at(2026, 12, 9, 12, 0);
 assert.equal(slotAllowed({service: tint, purpose: 'drop_off', start, now, events: []}).ok, true);
 assert.equal(slotAllowed({service: tint, purpose: 'drop_off', start: new Date(start.getTime() - 60000), now, events: []}).reason, 'notice');
 assert.equal(slotAllowed({service: SERVICES.tintSpecial, purpose: 'drop_off', start: at(2026, 12, 9, 13, 0), now, events: []}).ok, true);
 assert.equal(slotAllowed({service: SERVICES.tintSpecial, purpose: 'drop_off', start: at(2026, 12, 9, 12, 30), now, events: []}).reason, 'notice');
 for (const service of [SERVICES.ceramic, SERVICES.detailing, SERVICES.ecu, SERVICES.ppf]) {
  assert.equal(slotAllowed({service, purpose: 'drop_off', start: at(2026, 12, 10, 10, 0), now, events: []}).ok, true);
  assert.equal(slotAllowed({service, purpose: 'drop_off', start: at(2026, 12, 10, 9, 0), now, events: []}).reason, 'notice');
 }
 const vinylNow = at(2026, 12, 7, 10, 0);
 assert.equal(slotAllowed({service: SERVICES.vinyl, purpose: 'drop_off', start: at(2026, 12, 11, 10, 0), now: vinylNow, events: []}).ok, true);
 assert.equal(slotAllowed({service: SERVICES.vinyl, purpose: 'drop_off', start: new Date(at(2026, 12, 11, 10, 0).getTime() - 60000), now: vinylNow, events: []}).reason, 'notice');
 assert.equal(slotAllowed({service: SERVICES.tint, purpose: 'drop_off', start: at(2026, 12, 13, 9, 0), now, events: []}).reason, 'closed');
 assert.equal(slotAllowed({service: SERVICES.vinyl, purpose: 'consultation', start: at(2026, 12, 9, 11, 0), now, events: []}).ok, true);
 const horizon = new Date(now.getTime() + 28 * 24 * 60 * 60 * 1000);
 assert.equal(slotAllowed({service: SERVICES.custom, purpose: 'consultation', start: horizon, now, events: []}).ok, true);
 assert.equal(slotAllowed({service: SERVICES.custom, purpose: 'consultation', start: new Date(horizon.getTime() + 60000), now, events: []}).reason, 'horizon');
 assert.equal(slotAllowed({service: tint, purpose: 'drop_off', start: at(2026, 12, 10, 16, 0), now, events: []}).ok, true);
 assert.equal(slotAllowed({service: tint, purpose: 'drop_off', start: at(2026, 12, 10, 16, 30), now, events: []}).reason, 'latest start');
 assert.equal(slotAllowed({service: SERVICES.ecu, purpose: 'drop_off', start: at(2026, 12, 10, 12, 0), now, events: []}).ok, true);
 assert.equal(slotAllowed({service: SERVICES.ecu, purpose: 'drop_off', start: at(2026, 12, 10, 12, 30), now, events: []}).reason, 'latest start');
 const busy = event(tint, at(2026, 12, 10, 10, 0), at(2026, 12, 10, 12, 0));
 assert.equal(slotAllowed({service: tint, purpose: 'drop_off', start: at(2026, 12, 10, 12, 30), now, events: [busy]}).reason, 'conflict');
 assert.equal(slotAllowed({service: tint, purpose: 'drop_off', start: at(2026, 12, 10, 13, 0), now, events: [busy]}).ok, true);
 const buffers = [[SERVICES.tint, 60], [SERVICES.tintSpecial, 30], [SERVICES.detailing, 30], [SERVICES.ceramic, 30], [SERVICES.ecu, 30], [SERVICES.ppf, 90], [SERVICES.vinyl, 60], [SERVICES.custom, 0]];
 for (const [service, buffer] of buffers) {
  assert.equal(service.buffer, buffer);
  const purpose = service.key === 'ppf' || service.key === 'vinyl' ? 'drop_off' : service.purpose;
  const startAt = at(2026, 12, 16, 9, 0);
  const endAt = new Date(startAt.getTime() + 30 * 60000);
  const taken = event(service, startAt, endAt, service.key === 'ppf' ? 'consultation' : '');
  const clear = new Date(endAt.getTime() + buffer * 60000);
  if (buffer) assert.equal(slotAllowed({service, purpose, start: new Date(clear.getTime() - 30 * 60000), now, events: [taken]}).reason, 'conflict');
  assert.equal(slotAllowed({service, purpose, start: clear, now, events: [taken]}).ok, true);
 }
});

test('tint calendars share capacity and other services may overlap', () => {
 const special = event(SERVICES.tintSpecial, at(2026, 12, 10, 10, 0), at(2026, 12, 10, 12, 0));
 assert.equal(slotAllowed({service: SERVICES.tint, purpose: 'drop_off', start: at(2026, 12, 10, 11, 0), now, events: [special]}).reason, 'conflict');
 const coating = event(SERVICES.ceramic, at(2026, 12, 10, 10, 0), at(2026, 12, 10, 14, 0));
 assert.equal(slotAllowed({service: SERVICES.detailing, purpose: 'drop_off', start: at(2026, 12, 10, 10, 0), now, events: [coating]}).ok, true);
 assert.equal(slotAllowed({service: SERVICES.tint, purpose: 'drop_off', start: at(2026, 12, 10, 10, 0), now, events: [coating]}).ok, true);
});

test('PPF keeps a 12 hour drop-off and a consultation uses the custom calendar length', () => {
 const start = at(2026, 12, 10, 9, 0);
 const decision = slotAllowed({service: SERVICES.ppf, purpose: 'consultation', start, now, events: []});
 assert.equal(decision.ok, true);
 assert.equal(decision.end.getTime() - start.getTime(), 45 * 60 * 1000);
 const installStart = at(2026, 12, 11, 9, 0);
 const install = slotAllowed({service: SERVICES.ppf, purpose: 'drop_off', start: installStart, now, events: []});
 assert.equal(install.ok, true);
 assert.equal(install.end.getTime() - installStart.getTime(), 12 * 60 * 60 * 1000);
 const drop = event(SERVICES.ppf, at(2026, 12, 11, 9, 0), at(2026, 12, 11, 9, 30), 'drop_off');
 assert.equal(slotAllowed({service: SERVICES.ppf, purpose: 'drop_off', start: at(2026, 12, 11, 16, 0), now, events: [drop]}).reason, 'ppf daily drop-off');
 const consult = event(SERVICES.ppf, at(2026, 12, 12, 9, 0), at(2026, 12, 12, 9, 30), 'consultation');
 assert.equal(slotAllowed({service: SERVICES.ppf, purpose: 'drop_off', start: at(2026, 12, 12, 16, 0), now, events: [consult]}).ok, true);
 const flags = creationFlags({service: SERVICES.ppf, purpose: 'consultation', start, now});
 assert.equal(flags.ignoreFreeSlotValidation, false);
 assert.equal(flags.ignoreDateRange, true);
 assert.equal(creationFlags({service: SERVICES.ppf, purpose: 'drop_off', start, now}).ignoreDateRange, false);
 assert.equal(creationFlags({service: SERVICES.ppf, purpose: 'drop_off', start, now}).ignoreFreeSlotValidation, true);
 assert.equal(creationFlags({service: SERVICES.vinyl, purpose: 'consultation', start, now}).ignoreDateRange, true);
 assert.equal(creationFlags({service: SERVICES.vinyl, purpose: 'consultation', start, now}).ignoreFreeSlotValidation, false);
 assert.equal(creationFlags({service: SERVICES.tint, purpose: 'drop_off', start: at(2026, 12, 10, 12, 0), now}).ignoreFreeSlotValidation, false);
 assert.equal(creationFlags({service: SERVICES.tint, purpose: 'drop_off', start: at(2026, 12, 10, 12, 0), now}).ignoreDateRange, false);
 const beyond = new Date(now.getTime() + 29 * 24 * 60 * 60 * 1000);
 assert.equal(creationFlags({service: SERVICES.custom, purpose: 'consultation', start: beyond, now}).allow, false);
 assert.equal(creationFlags({service: SERVICES.custom, purpose: 'consultation', start: beyond, now}).ignoreDateRange, false);
});

test('Saturday is bookable at 9 and an unavailable preference gets alternatives', () => {
 const saturday = openSlots({service: SERVICES.tint, purpose: 'drop_off', now, events: []}).find(slot => parts(new Date(slot.start)).weekday.startsWith('Sat') && slot.minutes === 9 * 60);
 assert.equal(saturday.date, '2026-12-12');
 const base = {knownPhone: phone, knownEmail: email, now};
 const offered = planVisit({messages: [{role: 'user', content: 'Can I come in for window tint Saturday at 4:30pm?'}], ...base});
 assert.equal(offered.needsCalendar, true);
 const withCalendar = planVisit({messages: [{role: 'user', content: 'Can I come in for window tint Saturday at 4:30pm?'}], ...base, memory: offered.memory, context: {events: [], exceptions: {}}});
 assert.match(withCalendar.reply, /isn't open/);
 assert.equal(withCalendar.schedule.booked, false);
 assert.equal(withCalendar.commit, null);
});

test('the conversation asks for the service, the time, and only missing contact details before a choice', () => {
 assert.equal(planVisit({messages: [{role: 'user', content: 'Can I come in Saturday at 10am?'}], now}).reply, ASK_SERVICE);
 assert.equal(planVisit({messages: [{role: 'user', content: 'I want ceramic and window tint Saturday at 10.'}], now}).reply, ASK_CERAMIC);
 assert.equal(planVisit({messages: [{role: 'user', content: 'I want window tint and detailing Saturday at 10.'}], now}).reply, ASK_MULTI);
 assert.equal(planVisit({messages: [{role: 'user', content: 'Book ceramic Saturday at 10.'}], now}).reply, ASK_CERAMIC);
 const special = planVisit({messages: [{role: 'user', content: 'Book the $199 tint special Saturday at 10am.'}], ...contact});
 assert.equal(special.reply, ASK_SPECIAL);
 assert.equal(special.commit, null);
 const regular = planVisit({messages: [{role: 'user', content: 'Book the $199 tint special Saturday at 10am.'}, {role: 'user', content: 'Regular window tint.'}], ...contact, memory: special.memory});
 assert.equal(regular.memory.service, 'tint');
 assert.match(regular.reply, /window tint/);
 const confirmed = planVisit({messages: [{role: 'user', content: 'Book the $199 tint special Saturday at 10am.'}, {role: 'user', content: 'The special.'}], ...contact, memory: special.memory});
 assert.equal(confirmed.memory.service, 'tintSpecial');
 const timed = planVisit({messages: [{role: 'user', content: 'I need window tint.'}], ...contact});
 assert.match(timed.reply, /drop-off/);
 const missing = planVisit({messages: [{role: 'user', content: 'Window tint Saturday at 10am. My email is jeff@example.com.'}], knownEmail: email, now});
 assert.match(missing.reply, /phone number/);
 assert.doesNotMatch(missing.reply, /email/);
 const ready = planVisit({messages: [{role: 'user', content: 'Window tint Saturday at 10am.'}], ...contact});
 assert.match(ready.reply, /Should I book that/);
 assert.equal(ready.schedule.booked, false);
 const declined = planVisit({messages: [{role: 'user', content: 'Window tint Saturday at 10am.'}], phoneDeclined: true, emailDeclined: true, now});
 assert.equal(declined.schedule.booked, false);
 assert.match(declined.schedule.detail, /declined/);
});

test('a chosen open time is booked only after an appointment id, and a failure is not a confirmation', () => {
 const offered = planVisit({messages: [{role: 'user', content: 'Window tint Saturday at 10am.'}], ...contact});
 const choice = planVisit({messages: [{role: 'user', content: 'Window tint Saturday at 10am.'}, {role: 'user', content: 'Yes, book that.'}], ...contact, memory: offered.memory});
 assert.equal(choice.commit.serviceKey, 'tint');
 assert.equal(choice.commit.ignoreDateRange, false);
 assert.equal(choice.commit.ignoreFreeSlotValidation, false);
 const booked = bookingResult(choice, {status: 'created', appointmentId: 'appt-1', serviceKey: 'tint', purpose: 'drop_off', start: choice.commit.start, end: choice.commit.end, contactId: 'contact-1'});
 assert.equal(booked.schedule.booked, true);
 assert.equal(booked.schedule.appointment.id, 'appt-1');
 assert.equal(booked.schedule.appointment.purpose, 'drop_off');
 assert.equal(booked.schedule.notification.ghlAutomations, false);
 assert.match(booked.reply, /You're booked for a window tint drop-off/);
 assert.doesNotMatch(booked.reply, /not a promise|Yelp chat|this chat is the confirmation/i);
 const failed = bookingResult(choice, {status: 'failed', error: 'GHL returned 403. The server token needs calendars/events.write.'});
 assert.equal(failed.schedule.booked, false);
 assert.match(failed.schedule.detail, /403/);
 assert.doesNotMatch(failed.reply, /You're booked/);
});

test('shared staff assignments that would block independent services are named', () => {
 const changes = auditStaffChanges();
 assert.match(changes.join('\n'), /ceramic coating/);
 assert.match(changes.join('\n'), /Detailing Coatings Calendars/);
 assert.match(changes.join('\n'), /PPF/);
 assert.match(changes.join('\n'), /Film Calendars/);
 assert.equal(changes.some(change => /same staff user/.test(change)), false);
 const splitTint = staffAssignmentChanges({...AUDIT_STAFF, tint: ['tint-user'], tintSpecial: ['special-user']});
 assert.match(splitTint.join('\n'), /same staff user/);
});

function store() {
 const values = new Map();
 return {async acquire(key, owner){if (values.has(key)) return false; values.set(key, {owner, created: new Date().toISOString()}); return true;}, async release(key, owner){if (values.get(key)?.owner === owner) values.delete(key);}, async get(key){return values.has(key) ? structuredClone(values.get(key)) : null;}, async set(key, value){values.set(key, structuredClone(value));}, values};
}
test('duplicate, timeout and uncertain appointment writes do not invent a second booking', async () => {
 const start = at(2026, 12, 12, 10, 0);
 const decision = slotAllowed({service: SERVICES.tint, purpose: 'drop_off', start, now, events: []});
 const request = {serviceKey: 'tint', purpose: 'drop_off', start: start.toISOString(), end: decision.end.toISOString(), leadId: 'lead-test', contactId: 'owned-test', events: []};
 let posts = 0;
 let body = null;
 const api = async (path, method, payload) => {
  if (method === 'POST') {posts++; body = payload; return {id: 'appt-live', calendarId: SERVICES.tint.calendarId, contactId: request.contactId, startTime: request.start, endTime: request.end};}
  return {events: []};
 };
 const saved = store();
 const first = await commitBooking({api, store: saved, request, now});
 const second = await commitBooking({api, store: saved, request, now});
 assert.equal(first.appointmentId, 'appt-live');
 assert.equal(second.duplicate, true);
 assert.equal(posts, 1);
 assert.equal(body.toNotify, false);
 assert.equal(body.description, 'luxPurpose=drop_off');
 assert.equal(body.ignoreDateRange, false);
 assert.equal(body.ignoreFreeSlotValidation, false);
 const far = new Date(now.getTime() + 29 * 24 * 60 * 60 * 1000);
 let farPosts = 0;
 const farApi = async (path, method) => {if (method === 'POST') farPosts++; return {id: 'should-not'};};
 const outside = await commitBooking({api: farApi, store: store(), request: {...request, serviceKey: 'custom', purpose: 'consultation', start: far.toISOString(), end: new Date(far.getTime() + 45 * 60000).toISOString()}, now});
 assert.equal(outside.status, 'unavailable');
 assert.equal(farPosts, 0);
 const ppfStart = at(2026, 12, 11, 9, 0);
 let ppfBody = null;
 const ppfApi = async (path, method, payload) => {if (method === 'POST') {ppfBody = payload; return {id: 'ppf-1'};} return {events: []};};
 const ppf = await commitBooking({api: ppfApi, store: store(), request: {serviceKey: 'ppf', purpose: 'consultation', start: ppfStart.toISOString(), end: ppfStart.toISOString(), leadId: 'lead-test', contactId: 'owned-test', events: []}, now});
 assert.equal(ppf.appointmentId, 'ppf-1');
 assert.equal(ppf.calendarId, SERVICES.custom.calendarId);
 assert.equal(Date.parse(ppf.end) - Date.parse(ppf.start), 45 * 60 * 1000);
 assert.equal(ppfBody.calendarId, SERVICES.custom.calendarId);
 assert.equal(ppfBody.title, 'PPF');
 assert.equal(ppfBody.description, 'luxPurpose=consultation');
 assert.equal(ppfBody.ignoreFreeSlotValidation, false);
 assert.equal(ppfBody.toNotify, false);
 const short = event(SERVICES.ppf, at(2026, 12, 12, 9, 0), at(2026, 12, 12, 9, 30), 'drop_off');
 let dropPosts = 0;
 const dropApi = async (path, method) => {if (method === 'POST') dropPosts++; return {id: 'no'};};
 const secondDrop = await commitBooking({api: dropApi, store: store(), request: {serviceKey: 'ppf', purpose: 'drop_off', start: at(2026, 12, 12, 16, 0).toISOString(), end: at(2026, 12, 12, 18, 0).toISOString(), leadId: 'lead-test', contactId: 'owned-test', events: [short]}, now});
 assert.equal(secondDrop.reason, 'ppf daily drop-off');
 assert.equal(dropPosts, 0);
 const uncertainApi = async (path, method) => {if (method === 'POST') {const error = Error('The operation was aborted due to timeout'); error.name = 'TimeoutError'; throw error;} return {events: []};};
 const missed = await commitBooking({api: uncertainApi, store: store(), request, now});
 assert.equal(missed.status, 'uncertain');
 let timed = 0;
 const recovered = async (path, method) => {
  if (method === 'POST') {timed++; const error = Error('The operation was aborted due to timeout'); error.name = 'TimeoutError'; throw error;}
  return {events: timed ? [{id: 'appt-found', calendarId: SERVICES.tint.calendarId, contactId: 'owned-test', startTime: request.start, endTime: request.end, appointmentStatus: 'confirmed', description: 'luxPurpose=drop_off'}] : []};
 };
 const found = await commitBooking({api: recovered, store: store(), request, now});
 assert.equal(found.status, 'created');
 assert.equal(found.appointmentId, 'appt-found');
 assert.equal(timed, 1);
 const held = store();
 await held.acquire('booking-lock:pool:tint', 'other');
 const busy = await commitBooking({api, store: held, request, now});
 assert.equal(busy.status, 'busy');
});

test('a preferred Saturday time is parsed in shop time', () => {
 const preference = parsePreference('Saturday at 10am', now);
 assert.equal(preference.date, '2026-12-12');
 assert.equal(preference.minutes, 10 * 60);
 assert.equal(parts(at(2026, 12, 12, 9, 0)).hour, 9);
});
