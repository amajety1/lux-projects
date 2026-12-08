import {createHash, randomUUID} from 'node:crypto';
import {LOCATION} from './yelp-agent/ghl-client.mjs';
import {HORIZON_MS, SERVICES, ZONE, auditStaffChanges, creationFlags, eventPurpose, exceptionsFromSchedule, isoWithOffset, lockKeys, serviceByCalendar, slotAllowed, staffAssignmentChanges} from './scheduling.mjs';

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
 return `${what}.${status ? ` HTTP ${status}.` : ''}${advice}${said}`.replace(/[ \t]+/g, ' ').trim();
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
   blocked = readFailure(error, 'Existing appointments could not be read, so no opening was offered', 'calendars/events.readonly');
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
  const idem = 'booking:' + hash([request.leadId, service.calendarId, request.purpose, request.start].join('\n'));
  const existing = await store.get(idem);
  if (existing?.status === 'created' && existing.appointmentId) return {...existing, duplicate: true};
  if (existing?.status === 'uncertain' || existing?.status === 'pending') {
   try {
    const found = await reconcile(api, {...request, calendarId: service.calendarId});
    const settled = await adopt(store, idem, request, service, found);
    if (settled) return settled;
   } catch { /* a failed reconcile still must not create a second copy until the retry below */ }
  }
  const supplied = Array.isArray(request.events);
  let events = supplied ? request.events : [];
  let exceptions = request.exceptions || {};
  if (!supplied) {
   const live = await loadLiveSchedule(api, now);
   if (live.error) return {status: 'failed', error: live.error, serviceKey: service.key, purpose: request.purpose};
   events = live.events;
   exceptions = live.exceptions;
  }
  const decision = slotAllowed({service, purpose: request.purpose, start: request.start, now, events, exceptions});
  if (!decision.ok) return {status: 'unavailable', reason: decision.reason, serviceKey: service.key, purpose: request.purpose};
  const reservedEnd = decision.end.toISOString();
  const flags = creationFlags({service, purpose: request.purpose, start: request.start, now});
  if (!flags.allow) return {status: 'rejected', reason: flags.reason, serviceKey: service.key, purpose: request.purpose};
  if (request.holdUntilApproved === true) {
   const preview = {contactId: request.contactId, calendarId: service.calendarId, service: service.name, serviceKey: service.key, purpose: request.purpose, start: request.start, end: reservedEnd, timezone: ZONE};
   const held = {status: 'awaiting-approval', pendingKey: idem, leadId: request.leadId, contactId: request.contactId, serviceKey: service.key, purpose: request.purpose, start: request.start, end: reservedEnd, calendarId: service.calendarId, preview};
   await store.set(idem, held);
   return {status: 'awaiting-approval', pendingKey: idem, preview, appointmentId: '', serviceKey: service.key, purpose: request.purpose, start: request.start, end: reservedEnd};
  }
  const body = {calendarId: service.calendarId, locationId: LOCATION, contactId: request.contactId, startTime: isoWithOffset(new Date(request.start)), endTime: isoWithOffset(decision.end), title: service.name, description: `luxPurpose=${request.purpose}`, appointmentStatus: 'confirmed', toNotify: false, ignoreDateRange: flags.ignoreDateRange, ignoreFreeSlotValidation: flags.ignoreFreeSlotValidation};
  await store.set(idem, {status: 'pending', leadId: request.leadId, contactId: request.contactId, serviceKey: service.key, purpose: request.purpose, start: request.start, end: reservedEnd, calendarId: service.calendarId});
  for (let attempt = 1; attempt <= 2; attempt++) {
   try {
    const created = await api('/calendars/events/appointments', 'POST', body);
    const id = appointmentId(created);
    if (!id) return finish(store, idem, {status: 'uncertain', reason: 'GoHighLevel did not return an appointment id.', serviceKey: service.key, purpose: request.purpose, start: request.start, end: request.end});
    return await remember(store, idem, request, service, {id, start: request.start, end: reservedEnd});
   } catch (error) {
    if (!timeout(error)) {
     const scope = scopeAdvice(error, 'calendars/events.write');
     const mismatch = (request.mismatches || []).filter(Boolean).join(' ');
     return finish(store, idem, {status: 'failed', error: `${error.message}.${scope}${mismatch ? ' ' + mismatch : ''}`, serviceKey: service.key, purpose: request.purpose});
    }
    try {
     const found = await reconcile(api, {...request, calendarId: service.calendarId});
     const settled = await adopt(store, idem, request, service, found);
     if (settled) return settled;
    } catch { /* retry only after a definite miss */ }
    if (attempt === 2) return finish(store, idem, {status: 'uncertain', reason: 'The appointment request timed out and no matching appointment was found.', serviceKey: service.key, purpose: request.purpose, start: request.start, end: request.end});
   }
  }
 } finally {
  for (const key of acquired) await store.release(key, owner);
 }
}
async function adopt(store, idem, request, service, found) {
 if (found?.ambiguous) return finish(store, idem, {status: 'uncertain', reason: 'More than one GoHighLevel appointment matches that time. Check the calendar before trying again.', serviceKey: service.key, purpose: request.purpose, start: request.start, end: request.end});
 if (found?.id) return remember(store, idem, request, service, found);
 return null;
}
async function remember(store, idem, request, service, found) {
 const record = {status: 'created', appointmentId: found.id, leadId: request.leadId, contactId: request.contactId, serviceKey: service.key, purpose: request.purpose, start: found.start || request.start, end: found.end || request.end, calendarId: service.calendarId, notification: {sender: 'yelp', ghlAutomations: false, status: 'not-requested'}};
 await store.set(idem, record);
 await store.set('appointment:' + found.id, record);
 return record;
}
function finish(store, idem, record) {
 return store.set(idem, record).then(() => record);
}
export {REQUIRED as requiredCalendarScopes};
