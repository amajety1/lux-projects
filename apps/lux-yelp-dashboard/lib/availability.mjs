import {LOCATION} from './yelp-agent/ghl-client.mjs';
import {normalizeEvent} from './ghl-booking.mjs';
import {HORIZON_MS, SERVICES, ZONE, beyondBookingWindow, dateHasPassed, formatWhen, noticeMs, parts, slotAllowed, visitCalendar, zonedTimeToUtc} from './scheduling.mjs';

const PAGE = 12;
const MAX_KEPT = 40;
const MAX_WINDOWS = 4;

function validDate(value) {
 if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return '';
 const [year, month, day] = value.split('-').map(Number);
 const date = new Date(Date.UTC(year, month - 1, day));
 return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? value : '';
}
function validMinutes(value) {
 if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 24 * 60) return value;
 if (value == null || value === '') return null;
 const match = String(value).match(/^(\d{2}):(\d{2})$/);
 if (!match) return null;
 const hour = +match[1];
 const minute = +match[2];
 return hour <= 23 && minute <= 59 ? hour * 60 + minute : null;
}
function localDate(now, offset) {
 const p = parts(now);
 return parts(zonedTimeToUtc(p.year, p.month, p.day + offset, 12, 0)).date;
}
function canCheck(window, now) {
 return !dateHasPassed(window.date, now) && !beyondBookingWindow(window.date, window.start, now);
}
function sameQuery(left, right) {
 return !!left && !!right && left.service === right.service && left.purpose === right.purpose && JSON.stringify(left.windows) === JSON.stringify(right.windows) && JSON.stringify(left.exclude || []) === JSON.stringify(right.exclude || []);
}
function windowOf(item) {
 const date = validDate(item?.date);
 if (!date) return null;
 const start = item?.start == null || item.start === '' ? 0 : validMinutes(item.start);
 const end = item?.end == null || item.end === '' ? 24 * 60 : validMinutes(item.end);
 if (start == null || end == null || end <= start || end > 24 * 60) return null;
 return {date, start, end};
}
function alreadyNormalized(query) {
 return query?.intent === 'browse' && SERVICES[query.service] && Array.isArray(query.windows) && query.windows.length > 0 && query.windows.every(item => Number.isInteger(item.start) && Number.isInteger(item.end)) && !query.clarification;
}
function matchesWindow(local, windows) {
 const minutes = local.hour * 60 + local.minute;
 return windows.some(item => item.date === local.date && minutes >= item.start && minutes < item.end);
}

export function parseFreeSlots(data) {
 const found = [];
 const walk = value => {
  if (found.length >= 500) return;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) found.push(value);
  else if (Array.isArray(value)) for (const item of value) walk(item);
  else if (value && typeof value === 'object') {
   const slot = value.startTime || value.slot || value.start;
   if (typeof slot === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(slot)) found.push(slot);
   else for (const item of Object.values(value)) walk(item);
  }
 };
 walk(data);
 return found;
}

export function normalizeAvailabilityQuery(raw, {now = new Date(), saved = null, savedService = ''} = {}) {
 if (!raw || raw.intent !== 'browse') return null;
 const serviceKey = SERVICES[raw.service] ? raw.service : (SERVICES[savedService] ? savedService : (SERVICES[saved?.query?.service] ? saved.query.service : ''));
 const service = SERVICES[serviceKey];
 if (!service) return {intent: 'browse', service: '', clarification: 'Which service should I check: window tint, ceramic coating, detailing, ECU tuning, PPF, or vinyl?', windows: [], calls: []};
 const purpose = raw.purpose === 'drop_off' || raw.purpose === 'consultation' ? raw.purpose : (saved?.query?.service === service.key && saved.query.purpose ? saved.query.purpose : service.purpose);
 const exclude = [];
 for (const item of (Array.isArray(raw.exclude) ? raw.exclude : (saved?.query?.exclude || []))) {
  const minutes = validMinutes(item);
  if (minutes != null && minutes < 24 * 60) exclude.push(minutes);
 }
 const supplied = Array.isArray(raw.windows) ? raw.windows : [];
 const requested = supplied.map(windowOf).filter(Boolean);
 let windows = requested.filter(item => canCheck(item, now)).slice(0, MAX_WINDOWS);
 if (!windows.length && supplied.length) {
  const clarification = requested.some(item => beyondBookingWindow(item.date, item.start, now))
   ? 'Our calendar only shows openings four weeks ahead. That date is beyond the booking window.'
   : requested.length ? 'That date has already passed. Which day should we check?' : 'Which day should we check?';
  return {intent: 'browse', service: service.key, purpose, windows: [], clarification, calls: []};
 }
 if (!windows.length && raw.order !== 'earliest' && saved?.query?.windows?.length) windows = saved.query.windows.filter(item => canCheck(item, now)).slice(0, MAX_WINDOWS);
 if (!windows.length && raw.order === 'earliest') windows = Array.from({length: 7}, (_, offset) => ({date: localDate(now, offset), start: 0, end: 24 * 60}));
 const base = {intent: 'browse', service: service.key, purpose, order: raw.order === 'earliest' ? 'earliest' : 'listed', exclude, limit: PAGE, windows};
 if (raw.showMore && saved?.openings?.length && sameQuery(saved.query, base)) return {...saved.query, showMore: true, limit: PAGE};
 if (!windows.length) return {...base, clarification: 'Which day should I check?', calls: []};
 return {...base, showMore: false};
}

function noticeLabel(ms) {
 if (!ms) return 'none';
 const hours = ms / 3600000;
 if (hours % 24 === 0) return `${hours / 24} ${hours === 24 ? 'day' : 'days'}`;
 return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}
function lookupOutcome(kind, ghlCount, passedCount) {
 if (kind === 'api-error') return {outcome: 'lookup-failed', outcomeText: 'Lookup failed.'};
 if (!ghlCount) return {outcome: 'ghl-empty', outcomeText: 'GHL returned no slots.'};
 if (!passedCount) return {outcome: 'rejected-all', outcomeText: 'Backend rejected all slots.'};
 return {outcome: 'openings', outcomeText: 'Slots passed to the reply.'};
}
function buildLookup({service, rules, purpose, rangeStart, rangeEnd, ghlSlots, rejected, passed, kind}) {
 const named = rules.calendarId === SERVICES.custom.calendarId ? SERVICES.custom.name : service.name;
 const verdict = lookupOutcome(kind, ghlSlots.length, passed.length);
 return {
  ...verdict,
  request: {
   service: service.key,
   serviceName: service.name,
   purpose,
   calendarId: rules.calendarId,
   calendarName: named,
   range: `${new Date(rangeStart).toISOString()} to ${new Date(rangeEnd).toISOString()}`,
   timezone: ZONE,
  },
  rules: {
   hours: 'Monday-Saturday 09:00-18:00, Sunday closed',
   durationMinutes: rules.duration,
   bufferMinutes: rules.buffer,
   notice: noticeLabel(noticeMs(rules, purpose)),
   horizon: '28 days',
  },
  ghlCount: ghlSlots.length,
  ghlSlots: ghlSlots.slice(0, 24),
  rejectedCount: rejected.length,
  rejected: rejected.slice(0, 24),
  passedCount: passed.length,
  passed: passed.map(item => ({label: item.label, start: item.start, end: item.end})),
 };
}
export async function readAvailability({api, query, now = new Date(), saved = null, savedService = ''}) {
 const validWindows = alreadyNormalized(query) ? query.windows.filter(item => windowOf(item) && canCheck(item, now)) : [];
 const normalized = validWindows.length ? {...query, windows: validWindows} : normalizeAvailabilityQuery(query, {now, saved, savedService: savedService || saved?.query?.service || ''});
 const at = new Date().toISOString();
 if (!normalized) return {ok: true, queried: false, kind: 'clarify', clarification: 'Which day should I check?', openings: [], calls: [], timezone: ZONE, at};
 if (normalized.clarification) return {ok: true, queried: false, kind: 'clarify', clarification: normalized.clarification, openings: [], calls: [], query: normalized, searched: normalized.windows || [], timezone: ZONE, at};
 if (normalized.showMore && saved?.openings?.length && sameQuery(normalized, saved.query)) {
  const shown = saved.shown || 0;
  const page = saved.openings.slice(shown, shown + PAGE);
  const lookup = saved.lookup ? {...saved.lookup, fromCache: true, passed: page.map(item => ({label: item.label, start: item.start, end: item.end})), passedCount: page.length, outcome: page.length ? 'openings' : saved.lookup.outcome, outcomeText: page.length ? 'Slots passed to the reply.' : saved.lookup.outcomeText} : null;
  return {ok: true, queried: false, fromCache: true, kind: page.length ? 'openings' : 'empty', openings: page, all: saved.openings, more: shown + page.length < saved.openings.length, partial: !!saved.partial, shown: shown + page.length, calls: [], query: saved.query, searched: saved.query.windows, timezone: ZONE, at, exception: saved.exception || '', lookup};
 }
 const service = SERVICES[normalized.service];
 const purpose = normalized.purpose || service.purpose;
 const rules = visitCalendar(service, purpose);
 const dates = normalized.windows.map(item => item.date).sort();
 const first = zonedTimeToUtc(+dates[0].slice(0, 4), +dates[0].slice(5, 7), +dates[0].slice(8, 10), 0, 0);
 const lastDate = dates[dates.length - 1];
 const last = zonedTimeToUtc(+lastDate.slice(0, 4), +lastDate.slice(5, 7), +lastDate.slice(8, 10), 23, 59);
 const start = Math.max(now.getTime(), first.getTime());
 const end = Math.min(now.getTime() + HORIZON_MS, last.getTime());
 const calls = [];
 const events = [];
 let free;
 try {
  const path = `/calendars/${rules.calendarId}/free-slots?startDate=${start}&endDate=${end}&timezone=${encodeURIComponent(ZONE)}`;
  calls.push({method: 'GET', path: `/calendars/${rules.calendarId}/free-slots`, calendarId: rules.calendarId, start, end});
  free = await api(path);
 } catch (error) {
  const lookup = buildLookup({service, rules, purpose, rangeStart: start, rangeEnd: end, ghlSlots: [], rejected: [], passed: [], kind: 'api-error'});
  return {ok: false, queried: true, kind: 'api-error', error: error instanceof Error ? error.message : 'Calendar read failed', openings: [], calls, query: normalized, searched: normalized.windows, timezone: ZONE, at, lookup};
 }
 const eventCalendars = service.pool === 'tint' ? [SERVICES.tint.calendarId, SERVICES.tintSpecial.calendarId] : [rules.calendarId];
 for (const calendarId of eventCalendars) {
  if (calls.length >= 4) break;
  try {
   const path = `/calendars/events?locationId=${encodeURIComponent(LOCATION)}&calendarId=${encodeURIComponent(calendarId)}&startTime=${start}&endTime=${end}`;
   calls.push({method: 'GET', path: '/calendars/events', calendarId, start, end});
   const data = await api(path);
   for (const event of data.events || data.appointments || []) events.push(normalizeEvent(event, calendarId));
  } catch (error) {
   const seenSlots = [];
   for (const startText of parseFreeSlots(free)) {
    const when = new Date(startText);
    if (Number.isFinite(when.getTime())) seenSlots.push(when.toISOString());
   }
   const lookup = buildLookup({service, rules, purpose, rangeStart: start, rangeEnd: end, ghlSlots: [...new Set(seenSlots)], rejected: [], passed: [], kind: 'api-error'});
   return {ok: false, queried: true, kind: 'api-error', error: error instanceof Error ? error.message : 'Existing appointments could not be read', openings: [], calls, query: normalized, searched: normalized.windows, timezone: ZONE, at, note: 'Existing appointments could not be read, so openings were not listed.', lookup};
  }
 }
 const exclude = new Set(normalized.exclude || []);
 const accepted = [];
 const rejected = [];
 const ghlSlots = [];
 const seen = new Set();
 for (const startText of parseFreeSlots(free)) {
  const when = new Date(startText);
  if (!Number.isFinite(when.getTime()) || seen.has(when.toISOString())) continue;
  seen.add(when.toISOString());
  ghlSlots.push(when.toISOString());
  const decision = slotAllowed({service, purpose, start: when, now, events, exceptions: {}});
  const local = parts(when);
  const minutes = local.hour * 60 + local.minute;
  let reason = decision.ok ? '' : decision.reason;
  if (!reason && !matchesWindow(local, normalized.windows)) reason = 'outside requested window';
  else if (!reason && exclude.has(minutes)) reason = 'excluded time';
  if (reason) {
   rejected.push({start: when.toISOString(), reason, ...(decision.appointment ? {appointment: decision.appointment} : {})});
   continue;
  }
  accepted.push({start: when.toISOString(), end: decision.end.toISOString(), date: local.date, minutes, label: formatWhen(when.toISOString())});
 }
 accepted.sort((left, right) => Date.parse(left.start) - Date.parse(right.start));
 const partial = accepted.length > MAX_KEPT;
 const unique = accepted.slice(0, MAX_KEPT);
 const page = unique.slice(0, normalized.limit || PAGE);
 const exception = service.key === 'ppf' && purpose === 'drop_off' ? 'PPF drop-off free slots are filtered by the 12-hour job and one drop-off per day. GoHighLevel free slots do not encode those rules.' : '';
 const lookup = buildLookup({service, rules, purpose, rangeStart: start, rangeEnd: end, ghlSlots, rejected, passed: page, kind: page.length ? 'openings' : 'empty'});
 return {
  ok: true,
  queried: true,
  kind: page.length ? 'openings' : 'empty',
  openings: page,
  all: unique,
  more: unique.length > page.length,
  partial,
  shown: page.length,
  calls,
  query: normalized,
  searched: normalized.windows,
  timezone: ZONE,
  at,
  exception,
  lookup,
 };
}
