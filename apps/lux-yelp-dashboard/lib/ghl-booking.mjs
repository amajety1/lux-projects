import {createHash, randomUUID} from 'node:crypto';
import {LOCATION} from './yelp-agent/ghl-client.mjs';
import {HORIZON_MS, SERVICES, ZONE, auditStaffChanges, bookingCalendarReason, calendarsForBooking, creationFlags, eventPurpose, exceptionsFromSchedule, isoWithOffset, lockKeys, parts, serviceByCalendar, slotAllowed, staffAssignmentChanges, visitCalendar, zonedTimeToUtc} from './scheduling.mjs';

const REQUIRED = ['calendars.readonly', 'calendars/events.readonly', 'calendars/events.write', 'contacts.readonly', 'contacts.write'];
const hash = value => createHash('sha256').update(value).digest('hex');

function statusOf(error) {
 if (Number.isInteger(error?.status)) return error.status;
 const match = String(error?.message || error).match(/returned (\d{3})\b/);
 return match ? +match[1] : 0;
}
export function scopeAdvice(error, scope) {
 const status = statusOf(error);
 const message = String(error?.ghlMessage || '');
 if (/not yet supported by the IAM/i.test(message) || /invalid token|access token is invalid/i.test(message)) return '';
 if (/not authorized for this scope|missing scope|insufficient permission|does not have permission/i.test(message)) return ` The server token needs ${scope}.`;
 if (status === 403) return ` The server token needs ${scope}.`;
 return '';
}
function readFailure(error, what, scope) {
 const status = statusOf(error);
 const advice = scopeAdvice(error, scope);
 const said = error?.ghlMessage ? ` GoHighLevel said: ${error.ghlMessage}` : '';
 const original = !said && error?.message ? ` ${error.message}` : '';
 return `${what}.${status ? ` HTTP ${status}.` : ''}${advice}${said}${original}`.replace(/[ \t]+/g, ' ').trim();
}
function failureText(error) {
 const status = statusOf(error);
 const said = error?.ghlMessage || error?.message || 'The calendar request failed';
 return status ? `HTTP ${status}. ${said}` : said;
}
function timeout(error) {
 return error?.name === 'TimeoutError' || /timeout|aborted/i.test(String(error?.message || error));
}
function appointmentId(data) {
 return data?.id || data?.appointment?.id || data?.event?.id || '';
}
export function normalizeEvent(raw, calendarId) {
 const description = raw?.description || raw?.notes || '';
 const purpose = eventPurpose({description, purpose: raw?.purpose});
 const calendar = raw?.calendarId || calendarId;
 const known = serviceByCalendar(calendar);
 const start = raw?.startTime || raw?.start;
 const end = raw?.endTime || raw?.end || (start && known ? new Date(Date.parse(start) + known.duration * 60000).toISOString() : '');
 return {id: raw?.id || '', calendarId: calendar, contactId: raw?.contactId || '', start, end, status: raw?.appointmentStatus || raw?.status || 'confirmed', description, purpose, title: raw?.title || ''};
}
function closeInstant(left, right) {
 const a = Date.parse(left || '');
 const b = Date.parse(right || '');
 return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 60000;
}
export async function verifyCreatedAppointment(api, expected) {
 const started = Date.now();
 let data;
 try { data = await api('/calendars/events/appointments/' + encodeURIComponent(expected.appointmentId)); }
 catch (error) {
  return {ok: false, error: String(error?.ghlMessage || error?.message || 'The appointment read failed.').replace(/\s+/g, ' ').slice(0, 300), link: '', httpStatus: error?.status || 0, durationMs: Date.now() - started};
 }
 const event = normalizeEvent(data.appointment || data.event || data, expected.calendarId);
 const problems = [];
 if (event.id !== expected.appointmentId) problems.push('id');
 if (event.contactId !== expected.contactId) problems.push('contact');
 if (event.calendarId !== expected.calendarId) problems.push('calendar');
 if (!closeInstant(event.start, expected.start)) problems.push('start');
 if (!closeInstant(event.end, expected.end)) problems.push('end');
 if (String(event.status || '').toLowerCase() !== 'confirmed') problems.push('status');
 const link = [data?.url, data?.appointment?.url, data?.event?.url, data?.appointmentUrl].find(value => typeof value === 'string' && /^https:\/\//.test(value)) || '';
 return {ok: problems.length === 0, error: problems.length ? `Read back from GoHighLevel but the ${problems.join(', ')} did not match.` : '', link, httpStatus: 200, durationMs: Date.now() - started, status: event.status || ''};
}

export async function loadLiveSchedule(api, now = new Date()) {
 const permissions = [];
 const events = [];
 const exceptions = {};
 const members = {};
 const mismatches = [];
 const note = (scope, path, error) => permissions.push({scope, path, status: statusOf(error) || 'error'});
 let blocked = '';
 for (const service of Object.values(SERVICES)) {
  let calendar;
  try {
   const data = await api('/calendars/' + service.calendarId);
   calendar = data.calendar || data;
   members[service.key] = (calendar.teamMembers || []).map(member => member.userId || member.id || member.name).filter(Boolean);
   const duration = calendar.slotDurationUnit === 'hours' ? calendar.slotDuration * 60 : calendar.slotDuration;
   const buffer = calendar.slotBufferUnit === 'hours' ? calendar.slotBuffer * 60 : calendar.slotBuffer;
   if (duration && duration !== service.duration) mismatches.push(`${service.name} duration is ${duration} minutes in GoHighLevel and ${service.duration} minutes in the confirmed rules.`);
   if (buffer != null && buffer !== service.buffer) mismatches.push(`${service.name} post buffer is ${buffer} minutes in GoHighLevel and ${service.buffer} minutes in the confirmed rules.`);
  } catch (error) {
   note('calendars.readonly', '/calendars/' + service.calendarId, error);
   blocked = blocked || readFailure(error, `GoHighLevel could not read the ${service.name} calendar, so no appointment was offered`, 'calendars.readonly');
   continue;
  }
  try {
   const schedule = await readDateSchedule(api, service, calendar);
   Object.assign(exceptions, exceptionsFromSchedule(schedule));
   reportWeekly(service, schedule, mismatches);
  } catch (error) {
   note('calendars.readonly', '/calendars/schedules/search', error);
   if (statusOf(error) !== 404) blocked = blocked || readFailure(error, 'GoHighLevel date-specific hours could not be read, so no appointment was offered', 'calendars.readonly');
  }
  const start = now.getTime();
  const end = start + HORIZON_MS;
  try {
   const data = await api(`/calendars/events?locationId=${encodeURIComponent(LOCATION)}&calendarId=${encodeURIComponent(service.calendarId)}&startTime=${start}&endTime=${end}`);
   for (const event of data.events || data.appointments || []) events.push(normalizeEvent(event, service.calendarId));
  } catch (error) {
   note('calendars/events.readonly', '/calendars/events', error);
   blocked = readFailure(error, `Existing appointments on ${service.name} could not be read, so that booking was not checked`, 'calendars/events.readonly');
  }
  try {
   await api(`/calendars/${service.calendarId}/free-slots?startDate=${start}&endDate=${end}&timezone=${encodeURIComponent(ZONE)}`);
  } catch (error) {
   note('calendars.readonly', '/calendars/' + service.calendarId + '/free-slots', error);
   const advice = scopeAdvice(error, 'calendars.readonly');
   mismatches.push(`${service.name} free slots could not be read${statusOf(error) ? ` (HTTP ${statusOf(error)})` : ''}.${advice}${error?.ghlMessage ? ' GoHighLevel said: ' + error.ghlMessage : ''} Offers still use confirmed hours and the appointments that were readable.`);
  }
 }
 const named = Object.values(members).some(list => list.length);
 return {events, exceptions, staffChanges: named ? staffAssignmentChanges(members) : auditStaffChanges(), mismatches, permissions, requiredScopes: REQUIRED, error: blocked};
}
function overlapMs(service) {
 return (service.duration + service.buffer) * 60000;
}
export function bookingReadWindow(service, start, span, now, purpose = '') {
 const rules = purpose ? visitCalendar(service, purpose) : service;
 const related = calendarsForBooking(service, purpose);
 const lookback = Math.max(...related.map(overlapMs));
 const when = Date.parse(start || '');
 if (span === 'horizon' || !Number.isFinite(when)) return {start: now.getTime() - lookback, end: now.getTime() + HORIZON_MS, span: 'horizon'};
 const forward = overlapMs(rules);
 let rangeStart = when - lookback;
 let rangeEnd = when + forward;
 if (rules.dailyDropOff || span === 'day') {
  const date = parts(new Date(when)).date;
  const [year, month, day] = date.split('-').map(Number);
  rangeStart = Math.min(rangeStart, zonedTimeToUtc(year, month, day, 0, 0).getTime());
  rangeEnd = Math.max(rangeEnd, zonedTimeToUtc(year, month, day, 23, 59).getTime());
 }
 return {start: rangeStart, end: rangeEnd, span: span === 'day' ? 'day' : 'slot'};
}
function checkRow(calendar, why, window, read, status, error) {
 return {service: calendar.name, calendarId: calendar.calendarId, why, read, start: new Date(window.start).toISOString(), end: new Date(window.end).toISOString(), httpStatus: status || 0, error: error || ''};
}
async function hoursForCalendar(api, calendar) {
 let body = {};
 try {
  const data = await api('/calendars/' + calendar.calendarId);
  body = data.calendar || data;
 } catch (error) {
  throw error;
 }
 try {
  return await readDateSchedule(api, calendar, body);
 } catch (error) {
  if (statusOf(error) === 404) return {rules: rulesFromCalendar(body)};
  throw error;
 }
}
export async function loadBookingSchedule(api, {serviceKey, purpose = '', start, span = 'slot', now = new Date()} = {}) {
 const service = SERVICES[serviceKey];
 const clock = now instanceof Date ? now : new Date(now);
 if (!service) return {events: [], exceptions: {}, checks: [], attempted: false, error: 'The service calendar is not configured, so nothing was booked.'};
 const related = calendarsForBooking(service, purpose);
 const window = bookingReadWindow(service, start, span, clock, purpose);
 const checks = [];
 const events = [];
 const exceptions = {};
 for (const calendar of related) {
  const why = bookingCalendarReason(service, calendar, purpose);
  try {
   const schedule = await hoursForCalendar(api, calendar);
   Object.assign(exceptions, exceptionsFromSchedule(schedule));
   checks.push(checkRow(calendar, why, window, 'hours', 200, ''));
  } catch (error) {
   const text = failureText(error);
   checks.push(checkRow(calendar, why, window, 'hours', statusOf(error), text));
   return {events, exceptions, checks, window, attempted: false, error: `The ${calendar.name} hours could not be read, so the ${service.name} time was not booked. ${text}`};
  }
  try {
   const data = await api(`/calendars/events?locationId=${encodeURIComponent(LOCATION)}&calendarId=${encodeURIComponent(calendar.calendarId)}&startTime=${window.start}&endTime=${window.end}`);
   for (const event of data.events || data.appointments || []) events.push(normalizeEvent(event, calendar.calendarId));
   checks.push(checkRow(calendar, why, window, 'events', 200, ''));
  } catch (error) {
   const text = failureText(error);
   checks.push(checkRow(calendar, why, window, 'events', statusOf(error), text));
   return {events, exceptions, checks, window, attempted: false, error: `Existing appointments on ${calendar.name} could not be read, so the ${service.name} time was not booked. ${text}`};
  }
 }
 return {events, exceptions, checks, window, attempted: false, error: ''};
}
const WEEK = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
function clock(hour, minute) {
 return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}
async function readDateSchedule(api, service, calendar) {
 const members = [...new Set((calendar?.teamMembers || []).map(member => member.userId || member.id).filter(Boolean))];
 if (!members.length) return {rules: rulesFromCalendar(calendar)};
 const rules = [];
 for (const userId of members) {
  const data = await api(`/calendars/schedules/search?locationId=${encodeURIComponent(LOCATION)}&userId=${encodeURIComponent(userId)}&calendarId=${encodeURIComponent(service.calendarId)}`);
  for (const schedule of data.schedules || []) {
   if (schedule.calendarIds?.length && !schedule.calendarIds.includes(service.calendarId)) continue;
   rules.push(...(schedule.rules || []));
  }
 }
 return {rules};
}
function rulesFromCalendar(calendar) {
 const rules = [];
 for (const block of calendar?.openHours || []) {
  const intervals = (block.hours || []).map(hour => ({from: clock(hour.openHour, hour.openMinute), to: clock(hour.closeHour, hour.closeMinute)}));
  for (const day of block.daysOfTheWeek || []) rules.push({type: 'wday', day: WEEK[day] || '', intervals});
 }
 for (const item of calendar?.availabilities || []) {
  if (item.deleted) continue;
  const date = String(item.date || '').slice(0, 10);
  rules.push({type: 'date', date, intervals: (item.hours || []).map(hour => ({from: clock(hour.openHour, hour.openMinute), to: clock(hour.closeHour, hour.closeMinute)}))});
 }
 return rules;
}
function reportWeekly(service, schedule, mismatches) {
 const rules = schedule?.rules || schedule?.schedule?.rules || [];
 for (const rule of rules) {
  if (rule?.type !== 'wday') continue;
  const day = String(rule.day || rule.wday || '');
  const intervals = rule.intervals || [];
  const open = intervals.map(item => `${item.from}-${item.to}`).join(', ') || 'closed';
  if (/^sun/i.test(day) || day === '0') {
   if (intervals.length) mismatches.push(`${service.name} is open on Sunday in GoHighLevel. Confirmed hours keep Sunday closed unless that date has its own exception.`);
   continue;
  }
  if (open !== '09:00-18:00') mismatches.push(`${service.name} ${day || 'weekly'} hours are ${open} in GoHighLevel. Offers use Monday–Saturday 09:00–18:00.`);
 }
}

async function reconcile(api, request) {
 const start = Date.parse(request.start);
 const data = await api(`/calendars/events?locationId=${encodeURIComponent(LOCATION)}&calendarId=${encodeURIComponent(request.calendarId)}&startTime=${start - 60 * 60000}&endTime=${start + 60 * 60000}`);
 const matches = (data.events || []).map(event => normalizeEvent(event, request.calendarId)).filter(event => event.contactId === request.contactId && Math.abs(Date.parse(event.start) - start) < 60000 && event.status !== 'cancelled' && event.status !== 'invalid');
 if (matches.length > 1) return {ambiguous: true};
 return matches[0] || null;
}

export async function commitBooking({api, store, request, now = new Date()}) {
 const service = SERVICES[request.serviceKey];
 const keys = lockKeys(service, request.purpose, request.start).map(key => 'booking-lock:' + key);
 const owner = 'booking:' + randomUUID();
 const acquired = [];
 try {
  for (const key of keys) {
   let ok = await store.acquire(key, owner);
   if (!ok) {
    const current = await store.get(key);
    if (current?.created && Date.now() - Date.parse(current.created) > 120000) {
     await store.release(key, current.owner);
     ok = await store.acquire(key, owner);
    }
   }
   if (!ok) return {status: 'busy', reason: 'Another booking for this calendar is already in progress.'};
   acquired.push(key);
  }
  const calendarId = visitCalendar(service, request.purpose).calendarId;
  const idem = 'booking:' + hash([request.leadId, calendarId, request.purpose, request.start].join('\n'));
  const existing = await store.get(idem);
  if (existing?.status === 'created' && existing.appointmentId) return {...existing, duplicate: true};
  if (existing?.status === 'uncertain' || existing?.status === 'pending') {
   try {
    const found = await reconcile(api, {...request, calendarId});
    const settled = await adopt(store, idem, request, service, found, calendarId);
    if (settled) return settled;
   } catch { /* a failed reconcile still must not create a second copy until the retry below */ }
  }
  const supplied = Array.isArray(request.events);
  let events = supplied ? request.events : [];
  let exceptions = request.exceptions || {};
  let checks = [];
  if (!supplied) {
   const live = await loadBookingSchedule(api, {serviceKey: service.key, purpose: request.purpose, start: request.start, span: 'slot', now});
   checks = live.checks || [];
   if (live.error) return {status: 'failed', error: live.error, checks, attempted: false, serviceKey: service.key, purpose: request.purpose, start: request.start};
   events = live.events;
   exceptions = live.exceptions;
  }
  const decision = slotAllowed({service, purpose: request.purpose, start: request.start, now, events, exceptions});
  if (!decision.ok) return {status: 'unavailable', reason: decision.reason, checks, attempted: false, serviceKey: service.key, purpose: request.purpose, start: request.start};
  const reservedEnd = decision.end.toISOString();
  const flags = creationFlags({service, purpose: request.purpose, start: request.start, now});
  if (!flags.allow) return {status: 'rejected', reason: flags.reason, serviceKey: service.key, purpose: request.purpose};
  if (request.holdUntilApproved === true) {
   const preview = {contactId: request.contactId, calendarId, service: service.name, serviceKey: service.key, purpose: request.purpose, start: request.start, end: reservedEnd, timezone: ZONE};
   const held = {status: 'awaiting-approval', pendingKey: idem, leadId: request.leadId, contactId: request.contactId, serviceKey: service.key, purpose: request.purpose, start: request.start, end: reservedEnd, calendarId, preview};
   await store.set(idem, held);
   return {status: 'awaiting-approval', pendingKey: idem, preview, appointmentId: '', serviceKey: service.key, purpose: request.purpose, start: request.start, end: reservedEnd};
  }
  const body = {calendarId, locationId: LOCATION, contactId: request.contactId, startTime: isoWithOffset(new Date(request.start)), endTime: isoWithOffset(decision.end), title: service.name, description: `luxPurpose=${request.purpose}`, appointmentStatus: 'confirmed', toNotify: false, ignoreDateRange: flags.ignoreDateRange, ignoreFreeSlotValidation: flags.ignoreFreeSlotValidation};
  await store.set(idem, {status: 'pending', leadId: request.leadId, contactId: request.contactId, serviceKey: service.key, purpose: request.purpose, start: request.start, end: reservedEnd, calendarId});
  for (let attempt = 1; attempt <= 2; attempt++) {
   try {
    const created = await api('/calendars/events/appointments', 'POST', body);
    const id = appointmentId(created);
    if (!id) return finish(store, idem, {status: 'uncertain', reason: 'GoHighLevel did not return an appointment id.', leadId: request.leadId, contactId: request.contactId, serviceKey: service.key, purpose: request.purpose, start: request.start, end: reservedEnd, calendarId});
    return await remember(store, idem, request, service, {id, start: request.start, end: reservedEnd}, calendarId);
   } catch (error) {
    if (!timeout(error)) {
     const scope = scopeAdvice(error, 'calendars/events.write');
     const mismatch = (request.mismatches || []).filter(Boolean).join(' ');
     return finish(store, idem, {status: 'failed', error: `${error.message}.${scope}${mismatch ? ' ' + mismatch : ''}`, checks, attempted: true, serviceKey: service.key, purpose: request.purpose, start: request.start});
    }
    try {
     const found = await reconcile(api, {...request, calendarId});
     const settled = await adopt(store, idem, request, service, found, calendarId);
     if (settled) return settled;
    } catch { /* retry only after a definite miss */ }
    if (attempt === 2) return finish(store, idem, {status: 'uncertain', reason: 'The appointment request timed out and no matching appointment was found.', leadId: request.leadId, contactId: request.contactId, serviceKey: service.key, purpose: request.purpose, start: request.start, end: reservedEnd, calendarId});
   }
  }
 } finally {
  for (const key of acquired) await store.release(key, owner);
 }
}
async function adopt(store, idem, request, service, found, calendarId) {
 if (found?.ambiguous) return finish(store, idem, {status: 'uncertain', reason: 'More than one GoHighLevel appointment matches that time. Check the calendar before trying again.', serviceKey: service.key, purpose: request.purpose, start: request.start, end: request.end});
 if (found?.id) return remember(store, idem, request, service, found, calendarId);
 return null;
}
async function remember(store, idem, request, service, found, calendarId) {
 const record = {status: 'created', appointmentId: found.id, leadId: request.leadId, contactId: request.contactId, serviceKey: service.key, purpose: request.purpose, start: found.start || request.start, end: found.end || request.end, calendarId: calendarId || service.calendarId, notification: {sender: 'yelp', ghlAutomations: false, status: 'not-requested'}};
 await store.set(idem, record);
 await store.set('appointment:' + found.id, record);
 return record;
}
function finish(store, idem, record) {
 return store.set(idem, record).then(() => record);
}
export {REQUIRED as requiredCalendarScopes};
