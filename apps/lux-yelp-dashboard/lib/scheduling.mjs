// Shop scheduling rules confirmed 2026-12-06. Vinyl and PPF consultations use the
// Custom Consultation calendar. Direct services keep their own calendars.
export const ZONE = 'America/New_York';
export const HORIZON_MS = 28 * 24 * 60 * 60 * 1000;
export const SLOT_STEP = 30;
export const OPEN_MIN = 9 * 60;
export const CLOSE_MIN = 18 * 60;
const DAY_MS = 24 * 60 * 60 * 1000;

export const SERVICES = {
 tint: {key: 'tint', name: 'window tint', calendarId: 'KRLkzmUTThE1vuwKljhB', duration: 120, buffer: 60, noticeDropOff: 2 * 60 * 60 * 1000, latestStart: 16 * 60, purpose: 'drop_off', pool: 'tint'},
 tintSpecial: {key: 'tintSpecial', name: '$199 window tint special', calendarId: 'q7ytVq5qV2c7rfQw4FvA', duration: 120, buffer: 30, noticeDropOff: 3 * 60 * 60 * 1000, latestStart: 16 * 60, purpose: 'drop_off', pool: 'tint', eligibility: true},
 detailing: {key: 'detailing', name: 'detailing and paint correction', calendarId: 'AaTehTEmzAqv5XeBeazz', duration: 120, buffer: 30, noticeDropOff: DAY_MS, purpose: 'drop_off', pool: 'detailing'},
 ceramic: {key: 'ceramic', name: 'ceramic coating', calendarId: '9ClZdVnwIxSXbKGBcHoN', duration: 240, buffer: 30, noticeDropOff: DAY_MS, purpose: 'drop_off', pool: 'ceramic'},
 ecu: {key: 'ecu', name: 'ECU tuning', calendarId: 'wL0ggMVejnmaL7Iuos5H', duration: 240, buffer: 30, noticeDropOff: DAY_MS, latestStart: 12 * 60, purpose: 'drop_off', pool: 'ecu'},
 ppf: {key: 'ppf', name: 'PPF', calendarId: '9gMcj4T1he6s6kq65fH1', duration: 720, buffer: 90, noticeDropOff: DAY_MS, noticeConsultation: 0, purpose: 'consultation', pool: 'ppf', dailyDropOff: 1, allowPastClose: true},
 vinyl: {key: 'vinyl', name: 'vinyl wrap', calendarId: 'waPlu1khCOL0Slmsgx4R', duration: 60, buffer: 60, noticeDropOff: 4 * DAY_MS, noticeConsultation: 0, purpose: 'consultation', pool: 'vinyl'},
 custom: {key: 'custom', name: 'custom consultation', calendarId: 'Ak6lcZOV4PNHQeRDG8TJ', duration: 45, buffer: 0, noticeConsultation: 0, purpose: 'consultation', pool: 'custom'},
};

export const AUDIT_STAFF = {
 ceramic: ['Detailing Coatings Calendars'],
 detailing: ['Detailing Coatings Calendars'],
 ppf: ['Film Calendars'],
 vinyl: ['Film Calendars'],
 tint: ['Tint Calendar'],
 tintSpecial: ['Tint Calendar'],
 ecu: ['ECU Tuning Calendar'],
 custom: ['Lux Garage'],
};

const INDEPENDENT = ['ceramic', 'detailing', 'ppf', 'vinyl', 'ecu', 'custom'];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = {january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12};

export const ASK_SERVICE = 'Which service should I schedule: window tint, ceramic coating, detailing, ECU tuning, PPF, or vinyl?';
export const ASK_CERAMIC = 'Do you want ceramic coating or window tint?';
export const ASK_SPECIAL = "The $199 tint special has requirements, so I won't assume it applies. Do you want that special, or regular window tint?";
export const ASK_MULTI = 'I can schedule one service at a time. Which should I book first?';
export const ASK_TIME_DROP = 'What day and time works for the drop-off?';
export const ASK_TIME_CONSULT = 'What day and time works for the consultation?';

export function serviceByCalendar(id) {
 return Object.values(SERVICES).find(service => service.calendarId === id) || null;
}
export function visitCalendar(service, purpose) {
 if (!service || purpose !== 'consultation' || (service.key !== 'ppf' && service.key !== 'vinyl')) return service;
 const custom = SERVICES.custom;
 return {...service, calendarId: custom.calendarId, duration: custom.duration, buffer: custom.buffer, noticeConsultation: custom.noticeConsultation || 0, latestStart: custom.latestStart, allowPastClose: !!custom.allowPastClose, dailyDropOff: 0, pool: custom.pool};
}
export function noticeMs(service, purpose) {
 if (purpose === 'consultation') return service.noticeConsultation || 0;
 return service.noticeDropOff || 0;
}
export function dateHasPassed(date, now = new Date()) {
 const clock = now instanceof Date ? now : new Date(now);
 return /^\d{4}-\d{2}-\d{2}$/.test(date || '') && date < parts(clock).date;
}
export function beyondBookingWindow(date, minutes, now) {
 if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return false;
 const [year, month, day] = date.split('-').map(Number);
 const time = Number.isInteger(minutes) ? minutes : 0;
 return zonedTimeToUtc(year, month, day, Math.floor(time / 60), time % 60).getTime() > now.getTime() + HORIZON_MS;
}
export function parts(date, zone = ZONE) {
 const fmt = new Intl.DateTimeFormat('en-US', {timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short'});
 const out = {};
 for (const part of fmt.formatToParts(date)) out[part.type] = part.value;
 if (out.hour === '24') out.hour = '00';
 return {year: +out.year, month: +out.month, day: +out.day, hour: +out.hour, minute: +out.minute, second: +out.second, weekday: out.weekday, date: `${out.year}-${out.month}-${out.day}`};
}
export function zonedTimeToUtc(year, month, day, hour, minute, zone = ZONE) {
 let utc = Date.UTC(year, month - 1, day, hour, minute, 0);
 for (let i = 0; i < 4; i++) {
  const seen = parts(new Date(utc), zone);
  const asUtc = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute, seen.second);
  const desired = Date.UTC(year, month - 1, day, hour, minute, 0);
  const delta = desired - asUtc;
  if (!delta) break;
  utc += delta;
 }
 return new Date(utc);
}
export function isoWithOffset(date, zone = ZONE) {
 const p = parts(date, zone);
 const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
 const offset = Math.round((wall - date.getTime()) / 60000);
 const sign = offset >= 0 ? '+' : '-';
 const abs = Math.abs(offset);
 const pad = value => String(value).padStart(2, '0');
 return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}
function localDateTime(date, minutes, zone = ZONE) {
 const p = parts(date, zone);
 return zonedTimeToUtc(p.year, p.month, p.day, Math.floor(minutes / 60), minutes % 60, zone);
}
function addLocalDays(date, days, zone = ZONE) {
 const p = parts(date, zone);
 return zonedTimeToUtc(p.year, p.month, p.day + days, 12, 0, zone);
}
function toMinutes(value) {
 const [hour, minute] = String(value || '0:0').split(':').map(Number);
 return hour * 60 + (minute || 0);
}
export function hoursFor(date, exceptions = {}) {
 const rule = exceptions[date];
 if (rule) return rule.closed ? {closed: true} : {closed: false, open: rule.open, close: rule.close};
 const weekday = new Date(`${date}T12:00:00Z`);
 const name = parts(weekday, ZONE).weekday;
 if (name === 'Sun') return {closed: true};
 return {closed: false, open: OPEN_MIN, close: CLOSE_MIN};
}
export function exceptionsFromSchedule(schedule) {
 const rules = schedule?.rules || schedule?.schedule?.rules || [];
 const exceptions = {};
 for (const rule of rules) {
  if (rule?.type !== 'date' || !/^\d{4}-\d{2}-\d{2}$/.test(rule.date || '')) continue;
  const intervals = rule.intervals || [];
  if (!intervals.length) exceptions[rule.date] = {closed: true};
  else exceptions[rule.date] = {open: Math.min(...intervals.map(item => toMinutes(item.from))), close: Math.max(...intervals.map(item => toMinutes(item.to)))};
 }
 return exceptions;
}

function active(event) {
 const status = String(event?.status || event?.appointmentStatus || 'confirmed').toLowerCase();
 return status !== 'cancelled' && status !== 'invalid';
}
export function eventPurpose(event) {
 const source = `${event?.description || ''} ${event?.notes || ''}`;
 const match = source.match(/luxPurpose=(consultation|drop_off)/);
 return match ? match[1] : (event?.purpose === 'consultation' || event?.purpose === 'drop_off' ? event.purpose : '');
}
function eventBuffer(event) {
 return serviceByCalendar(event.calendarId)?.buffer || 0;
}
function blockingEvent(start, end, events, extraBuffer) {
 const left = start;
 const right = end + extraBuffer * 60000;
 return events.find(event => {
  if (!active(event)) return false;
  const eventStart = Date.parse(event.start || event.startTime);
  const eventEnd = Date.parse(event.end || event.endTime);
  if (!Number.isFinite(eventStart) || !Number.isFinite(eventEnd)) return false;
  const blockedUntil = eventEnd + eventBuffer(event) * 60000;
  return left < blockedUntil && eventStart < right;
 }) || null;
}
function appointmentFacts(event) {
 if (!event) return null;
 return {id: String(event.id || ''), start: event.start || event.startTime || '', end: event.end || event.endTime || ''};
}
function sameDayDropOffs(events, calendarId, date) {
 return events.filter(event => active(event) && event.calendarId === calendarId && eventPurpose(event) !== 'consultation' && parts(new Date(event.start || event.startTime)).date === date);
}
export function slotAllowed({service, purpose, start, now, events = [], exceptions = {}}) {
 const rules = visitCalendar(service, purpose);
 const when = start instanceof Date ? start : new Date(start);
 const local = parts(when);
 const hours = hoursFor(local.date, exceptions);
 if (hours.closed) return {ok: false, reason: 'closed'};
 const minutes = local.hour * 60 + local.minute;
 if (minutes < hours.open || minutes >= hours.close) return {ok: false, reason: 'outside hours'};
 if (rules.latestStart != null && minutes > rules.latestStart) return {ok: false, reason: 'latest start'};
 const end = new Date(when.getTime() + rules.duration * 60000);
 if (!rules.allowPastClose) {
  const endLocal = parts(end);
  if (endLocal.date !== local.date || endLocal.hour * 60 + endLocal.minute > hours.close) return {ok: false, reason: 'past close'};
 }
 if (when.getTime() < now.getTime() + noticeMs(rules, purpose)) return {ok: false, reason: 'notice'};
 if (when.getTime() > now.getTime() + HORIZON_MS) return {ok: false, reason: 'horizon'};
 const related = events.filter(event => event.calendarId === rules.calendarId || (rules.pool === 'tint' && serviceByCalendar(event.calendarId)?.pool === 'tint'));
 const blocker = blockingEvent(when.getTime(), end.getTime(), related, rules.buffer);
 if (blocker) return {ok: false, reason: 'conflict', appointment: appointmentFacts(blocker)};
 const drops = rules.dailyDropOff && purpose === 'drop_off' ? sameDayDropOffs(events, rules.calendarId, local.date) : [];
 if (drops.length) return {ok: false, reason: 'ppf daily drop-off', appointment: appointmentFacts(drops[0])};
 return {ok: true, end};
}

export function openSlots({service, purpose, now, events = [], exceptions = {}}) {
 const slots = [];
 for (let day = 0; day <= 28; day++) {
  const noon = addLocalDays(now, day);
  const date = parts(noon).date;
  const hours = hoursFor(date, exceptions);
  if (hours.closed) continue;
  for (let minute = hours.open; minute < hours.close; minute += SLOT_STEP) {
   const start = localDateTime(noon, minute);
   const decision = slotAllowed({service, purpose, start, now, events, exceptions});
   if (decision.ok) slots.push({start: start.toISOString(), end: decision.end.toISOString(), date, minutes: minute});
  }
 }
 return slots;
}

export function creationFlags({service, purpose, start, now}) {
 const rules = visitCalendar(service, purpose);
 const when = start instanceof Date ? start : new Date(start);
 if (when.getTime() > now.getTime() + HORIZON_MS) return {allow: false, reason: 'horizon', ignoreDateRange: false, ignoreFreeSlotValidation: false};
 return {allow: true, ignoreDateRange: purpose === 'consultation', ignoreFreeSlotValidation: rules.key === 'ppf' && rules.duration === 720};
}

export function staffAssignmentChanges(membersByKey) {
 const changes = [];
 const users = key => [...new Set(membersByKey[key] || [])].filter(Boolean);
 for (let i = 0; i < INDEPENDENT.length; i++) {
  for (let j = i + 1; j < INDEPENDENT.length; j++) {
   const left = INDEPENDENT[i], right = INDEPENDENT[j];
   const shared = users(left).filter(id => users(right).includes(id));
   for (const id of shared) changes.push(`Remove staff ${id} from either ${SERVICES[left].name} (${SERVICES[left].calendarId}) or ${SERVICES[right].name} (${SERVICES[right].calendarId}). Those services may overlap, so they cannot share a GoHighLevel user.`);
  }
 }
 const tintUsers = users('tint'), specialUsers = users('tintSpecial');
 if (tintUsers.length && specialUsers.length && !tintUsers.some(id => specialUsers.includes(id))) changes.push(`Assign regular window tint (${SERVICES.tint.calendarId}) and the $199 tint special (${SERVICES.tintSpecial.calendarId}) to the same staff user so they keep one shared capacity pool.`);
 return changes;
}
export function auditStaffChanges() {
 return staffAssignmentChanges(AUDIT_STAFF);
}

function serviceText(text) {
 const pairs = [...String(text || '').matchAll(/Question:\s*([\s\S]*?)\s*Answer:\s*([\s\S]*?)(?=\s*Question:|$)/g)];
 return pairs.length ? pairs.map(pair => pair[2]).join('\n') : String(text || '');
}
function detectServices(text) {
 const value = serviceText(text);
 const keys = [];
 const special = /\$\s*199|\b199\b[^.\n]{0,30}\btint|\btint special\b/i.test(value);
 const tint = /\b(?:window tint|tint)\b/i.test(value);
 if (special) keys.push('tintSpecial');
 if (tint && (!special || /\bregular\b/i.test(value))) keys.push('tint');
 if (/\bceramic coating\b|\bpaint coating\b/i.test(value)) keys.push('ceramic');
 const ambiguousCeramic = /\bceramic\b/i.test(value) && !keys.includes('ceramic');
 if (/\bpaint correction\b|\bdetailing\b/i.test(value)) keys.push('detailing');
 if (/\becu\b|\bengine tuning\b/i.test(value)) keys.push('ecu');
 if (/\bppf\b|\bpaint protection\b/i.test(value)) keys.push('ppf');
 if (/\bvinyl\b|\bwrap\b/i.test(value) && !/\bppf\b|\bpaint protection\b/i.test(value)) keys.push('vinyl');
 if (/\bconsultation\b|\bconsult\b/i.test(value) && !keys.includes('ppf') && !keys.includes('vinyl')) keys.push('custom');
 return {keys, ambiguousCeramic};
}
function latestUser(messages) {
 return [...(messages || [])].reverse().find(message => message?.role === 'user')?.content || '';
}
function userCorpus(messages) {
 return (messages || []).filter(message => message?.role === 'user').map(message => serviceText(message.content || '')).join('\n');
}
function parseClock(text) {
 const match = String(text || '').match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i);
 if (!match) return null;
 let hour = +match[1];
 const minute = +(match[2] || 0);
 const marker = (match[3] || '').toLowerCase();
 if (hour > 23 || minute > 59) return null;
 if (marker === 'pm' && hour < 12) hour += 12;
 if (marker === 'am' && hour === 12) hour = 0;
 if (!marker) {
  if (hour >= 1 && hour <= 6) hour += 12;
  else if (hour >= 7 && hour <= 8) return null;
 }
 return hour * 60 + minute;
}
function namedDate(text, now) {
 const value = String(text || '').toLowerCase();
 const month = value.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})\b/);
 if (month) return `${parts(now).year}-${String(MONTHS[month[1]]).padStart(2, '0')}-${String(+month[2]).padStart(2, '0')}`;
 const numeric = value.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
 if (numeric) {
  const year = numeric[3] ? (+numeric[3] < 100 ? 2000 + +numeric[3] : +numeric[3]) : parts(now).year;
  return `${year}-${String(+numeric[1]).padStart(2, '0')}-${String(+numeric[2]).padStart(2, '0')}`;
 }
 return '';
}
export function parsePreference(text, now) {
 const value = String(text || '').toLowerCase();
 let date = namedDate(value, now);
 const weekday = WEEKDAYS.find(day => new RegExp(`\\b${day}\\b`).test(value));
 const relative = /\btomorrow\b|\btmr\b/.test(value) ? 1 : /\btoday\b/.test(value) ? 0 : null;
 let minutes = null;
 if (/\bmorning\b/.test(value)) minutes = 9 * 60;
 else if (/\bafternoon\b/.test(value)) minutes = 13 * 60;
 else if (/\bevening\b/.test(value)) minutes = 16 * 60;
 const clock = parseClock(value.match(/\b(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/i)?.[0] || value.match(/\bat\s+\d{1,2}(?::\d{2})?\b/i)?.[0] || '');
 if (clock != null) minutes = clock;
 if (!date && relative != null) date = parts(addLocalDays(now, relative)).date;
 if (!date && weekday) {
  const target = WEEKDAYS.indexOf(weekday);
  for (let day = 0; day < 8; day++) {
   const candidate = addLocalDays(now, day);
   const local = parts(candidate);
   if (WEEKDAYS.indexOf(local.weekday.toLowerCase().replace(/\.$/, '')) === target || ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(local.weekday.toLowerCase().slice(0, 3)) === target) {
    if (day === 0 && minutes != null && local.hour * 60 + local.minute >= minutes) continue;
    date = local.date;
    break;
   }
  }
 }
 if (!date && minutes == null) return null;
 return {date: date || '', minutes};
}
function weekdayIndex(shortName) {
 const map = {sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6};
 return map[String(shortName || '').toLowerCase().slice(0, 3)] ?? -1;
}
export function formatWhen(iso) {
 const date = new Date(iso);
 const p = parts(date);
 const weekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][weekdayIndex(p.weekday)];
 const month = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][p.month - 1];
 const hour12 = p.hour % 12 || 12;
 const suffix = p.hour < 12 ? 'AM' : 'PM';
 return `${weekday}, ${month} ${p.day} at ${hour12}:${String(p.minute).padStart(2, '0')} ${suffix}`;
}
function kindLabel(purpose) {
 return purpose === 'consultation' ? 'consultation' : 'drop-off';
}
function chooseService(messages, memory) {
 const latest = detectServices(latestUser(messages));
 const earlier = detectServices(userCorpus(messages));
 if (latest.ambiguousCeramic) return {clarify: ASK_CERAMIC};
 if (latest.keys.length > 1) return {clarify: latest.keys.includes('tint') && latest.keys.includes('tintSpecial') ? ASK_SPECIAL : ASK_MULTI};
 if (latest.keys.length === 1) return {service: SERVICES[latest.keys[0]]};
 if (memory.service && SERVICES[memory.service]) return {service: SERVICES[memory.service]};
 if (earlier.ambiguousCeramic) return {clarify: ASK_CERAMIC};
 const keys = earlier.keys;
 if (keys.length > 1) return {clarify: keys.includes('tint') && keys.includes('tintSpecial') ? ASK_SPECIAL : ASK_MULTI};
 if (keys.length === 1) return {service: SERVICES[keys[0]]};
 return {clarify: ASK_SERVICE};
}
function affirmation(text) {
 return /^(?:yes|yeah|yep|yup|that works|book it|book that|please do|do it|sounds good|perfect|ok|okay)\b/i.test(String(text || '').trim());
}
function ordinal(text) {
 const match = String(text || '').toLowerCase().match(/\b(?:the\s+)?(first|second|third|1st|2nd|3rd|1|2|3)\b/);
 return match ? {first: 0, '1st': 0, '1': 0, second: 1, '2nd': 1, '2': 1, third: 2, '3rd': 2, '3': 2}[match[1]] : -1;
}
function matchOffer(text, offers) {
 if (!offers?.length) return null;
 if (affirmation(text) && offers.length === 1) return offers[0];
 const index = ordinal(text);
 if (index >= 0 && offers[index]) return offers[index];
 const minutes = parseClock(text);
 if (minutes == null) return null;
 return offers.find(offer => parts(new Date(offer.start)).hour * 60 + parts(new Date(offer.start)).minute === minutes) || null;
}
function contactReady(input) {
 return !!(input.knownPhone && input.knownEmail) && !input.blockedPhone && !input.blockedEmail;
}
function scheduleShell(extra) {
 return {needed: true, booked: false, missing: [], declined: {phone: !!extra.phoneDeclined, email: !!extra.emailDeclined}, detail: extra.detail || '', phase: extra.phase || 'collecting', appointment: null, notification: {sender: 'yelp', ghlAutomations: false, status: 'not-requested'}, at: ''};
}
export function planVisit({messages = [], knownPhone = '', knownEmail = '', phoneDeclined = false, emailDeclined = false, blockedPhone = false, blockedEmail = false, memory = {}, now = new Date(), context = null} = {}) {
 const remembered = {...memory};
 const chosen = chooseService(messages, remembered);
 if (chosen.clarify) {
  if (chosen.clarify === ASK_SPECIAL) remembered.askedSpecial = true;
  const declined = phoneDeclined || emailDeclined;
  return {reply: chosen.clarify, handoff: false, nextActor: 'customer', handoffReason: '', memory: remembered, schedule: scheduleShell({phoneDeclined, emailDeclined, detail: declined ? 'Phone or email was declined. Waiting for the service. No appointment has been booked.' : 'Waiting for the service to schedule. No appointment has been booked.', phase: 'collecting'}), needsCalendar: false, commit: null};
 }
 let service = chosen.service;
 const latest = latestUser(messages);
 const preference = parsePreference(latest, now) || remembered.preference || parsePreference(userCorpus(messages), now);
 if (preference) remembered.preference = preference;
 if (service.eligibility && !remembered.specialConfirmed) {
  if (remembered.askedSpecial && /\bregular\b/i.test(latest)) service = SERVICES.tint;
  else if (remembered.askedSpecial && /\b(special|\$?\s*199|yes)\b/i.test(latest)) remembered.specialConfirmed = true;
  else {
   remembered.service = service.key;
   remembered.askedSpecial = true;
   return {reply: ASK_SPECIAL, handoff: false, nextActor: 'customer', handoffReason: '', memory: remembered, schedule: scheduleShell({phoneDeclined, emailDeclined, detail: 'Waiting for confirmation before using the $199 tint calendar. No appointment has been booked.', phase: 'collecting'}), needsCalendar: false, commit: null};
  }
 }
 remembered.service = service.key;
 const purpose = service.purpose;
 remembered.purpose = purpose;
 const selected = matchOffer(latest, remembered.offers);
 if (!preference && !selected) {
  return {reply: purpose === 'consultation' ? ASK_TIME_CONSULT : ASK_TIME_DROP, handoff: false, nextActor: 'customer', handoffReason: '', memory: remembered, schedule: scheduleShell({phoneDeclined, emailDeclined, detail: `Waiting for a preferred ${kindLabel(purpose)} time. No appointment has been booked.`, phase: 'collecting'}), needsCalendar: false, commit: null};
 }
 if (!contactReady({knownPhone, knownEmail, blockedPhone, blockedEmail}) || phoneDeclined || emailDeclined) {
  const missing = [!knownPhone && !phoneDeclined ? 'phone number' : '', !knownEmail && !emailDeclined ? 'email' : ''].filter(Boolean);
  if (phoneDeclined || emailDeclined || !missing.length) {
   return {reply: 'No problem. The shop will finish scheduling this, since a phone number and email were not both shared.', handoff: true, nextActor: 'lux', handoffReason: 'Needs to schedule. Contact details were declined. No appointment was booked.', memory: remembered, schedule: scheduleShell({phoneDeclined, emailDeclined, detail: 'Phone or email was declined. No appointment has been booked.', phase: 'failed'}), needsCalendar: false, commit: null};
  }
  const reply = missing.length === 2 ? "What's the best phone number and email for your appointment?" : missing[0] === 'phone number' ? "What's the best phone number for your appointment?" : "What's the best email for your appointment?";
  return {reply, handoff: false, nextActor: 'customer', handoffReason: '', memory: remembered, schedule: scheduleShell({phoneDeclined, emailDeclined, detail: `Missing ${missing.join(' and ')}. No appointment has been booked.`, phase: 'collecting'}), needsCalendar: false, commit: null};
 }
 if (!context) return {needsCalendar: true, calendarKeys: service.pool === 'tint' ? ['tint', 'tintSpecial'] : [service.key], reply: '', handoff: false, nextActor: 'customer', handoffReason: '', memory: remembered, schedule: scheduleShell({detail: 'Checking the shop calendar.', phase: 'booking'}), commit: null};
 if (context.error) {
  return {reply: "I can't see the shop calendar right now. A person at the shop will finish scheduling.", handoff: true, nextActor: 'lux', handoffReason: context.error, memory: remembered, schedule: scheduleShell({detail: context.error, phase: 'failed'}), needsCalendar: false, commit: null};
 }
 const events = context.events || [];
 const exceptions = context.exceptions || {};
 const slots = openSlots({service, purpose, now, events, exceptions});
 const preferred = remembered.preference;
 const exact = preferred?.date && preferred.minutes != null ? slots.find(slot => slot.date === preferred.date && slot.minutes === preferred.minutes) : null;
 let offers = [];
 if (selected) {
  const still = slots.find(slot => slot.start === selected.start);
  if (!still) offers = slots.filter(slot => !preferred?.date || slot.date === preferred.date).slice(0, 3);
  else {
   const flags = creationFlags({service, purpose, start: still.start, now});
   if (!flags.allow) return {reply: 'That time is outside the four-week booking window. What other day works?', handoff: false, nextActor: 'customer', handoffReason: '', memory: {...remembered, offers: []}, schedule: scheduleShell({detail: 'The requested time is outside four weeks. No appointment has been booked.', phase: 'collecting'}), needsCalendar: false, commit: null};
   return {reply: '', handoff: false, nextActor: 'lux', handoffReason: '', memory: remembered, schedule: scheduleShell({detail: 'Booking the selected time. No appointment is confirmed until GoHighLevel returns an id.', phase: 'booking'}), needsCalendar: false, commit: {serviceKey: service.key, purpose, start: still.start, end: still.end, ...flags, description: `luxPurpose=${purpose}`}};
  }
 } else if (exact) offers = [exact];
 else {
  const ranked = slots.filter(slot => !preferred?.date || slot.date === preferred.date);
  const pool = ranked.length ? ranked : slots;
  const target = preferred?.date ? localDateTime(zonedTimeToUtc(+preferred.date.slice(0, 4), +preferred.date.slice(5, 7), +preferred.date.slice(8, 10), 12, 0), preferred.minutes ?? 12 * 60) : now;
  offers = [...pool].sort((a, b) => Math.abs(Date.parse(a.start) - target.getTime()) - Math.abs(Date.parse(b.start) - target.getTime())).slice(0, exact ? 1 : 3);
 }
 remembered.offers = offers;
 if (!offers.length) {
  return {reply: "I don't have an opening in the next four weeks for that. A person at the shop can look further.", handoff: true, nextActor: 'lux', handoffReason: 'No opening in the four-week window. No appointment was booked.', memory: remembered, schedule: scheduleShell({detail: 'No opening in the next four weeks. No appointment has been booked.', phase: 'failed'}), needsCalendar: false, commit: null};
 }
 const kind = kindLabel(purpose);
 const reply = exact ? `${formatWhen(exact.start)} is open for a ${service.name} ${kind}. Should I book that?` : `${preferred?.minutes == null ? 'I can do' : "That time isn't open. I can do"} ${offers.map(slot => formatWhen(slot.start)).join('; ')}. Which works?`;
 return {reply, handoff: false, nextActor: 'customer', handoffReason: '', memory: remembered, schedule: scheduleShell({detail: `${reply} No appointment has been booked.`, phase: 'offering'}), needsCalendar: false, commit: null};
}

export function bookingResult(visit, result) {
 const service = SERVICES[result.serviceKey || visit.commit?.serviceKey || visit.memory?.service];
 const purpose = result.purpose || visit.commit?.purpose || visit.memory?.purpose;
 const notification = {sender: 'yelp', ghlAutomations: false, status: 'not-requested'};
 if (result.status === 'created' && result.appointmentId) {
  const appointment = {id: result.appointmentId, calendarId: result.calendarId || visitCalendar(service, purpose).calendarId, service: service.name, purpose, start: result.start, end: result.end, timezone: ZONE, leadId: result.leadId || '', contactId: result.contactId || ''};
  const reply = `You're booked for a ${service.name} ${kindLabel(purpose)} on ${formatWhen(result.start)}.`;
  return {reply, handoff: false, nextActor: 'lux', handoffReason: '', memory: visit.memory, schedule: {needed: false, booked: true, missing: [], declined: visit.schedule?.declined || {phone: false, email: false}, detail: `${reply} Appointment ${result.appointmentId}.`, phase: 'booked', appointment, notification, at: result.start}, commit: null};
 }
 if (result.status === 'uncertain') {
  const detail = 'GoHighLevel did not confirm whether the appointment was created. Check that calendar before trying again. Nothing was confirmed to the customer.';
  return {reply: "I couldn't confirm whether that time was booked. A person will check the calendar before anyone tries again.", handoff: true, nextActor: 'lux', handoffReason: detail, memory: visit.memory, schedule: {...visit.schedule, needed: true, booked: false, phase: 'uncertain', detail, appointment: null, notification}, commit: null};
 }
 const reason = result.reason || result.error || 'The calendar rejected that time.';
 const detail = `Scheduling failed: ${reason} No appointment has been booked.`;
 return {reply: "I couldn't book that time. A person at the shop will finish scheduling.", handoff: true, nextActor: 'lux', handoffReason: detail, memory: {...visit.memory, offers: []}, schedule: {...visit.schedule, needed: true, booked: false, phase: 'failed', detail, appointment: null, notification}, commit: null};
}

export function calendarsForBooking(service, purpose = '') {
 if (!service) return [];
 if (service.pool === 'tint') return [SERVICES.tint, SERVICES.tintSpecial];
 if (purpose === 'consultation' && (service.key === 'ppf' || service.key === 'vinyl')) return [SERVICES.custom];
 return [service];
}
export function bookingCalendarReason(service, calendar, purpose = '') {
 if (purpose === 'consultation' && (service.key === 'ppf' || service.key === 'vinyl') && calendar.key === 'custom') return 'consultation calendar';
 if (calendar.key === service.key) return 'selected service';
 if (service.pool === 'tint' && calendar.pool === 'tint') return 'shares tint capacity';
 return 'required for this booking';
}
export function lockKeys(service, purpose, start) {
 if (service.pool === 'tint') return ['pool:tint'];
 if (service.key === 'ppf' && purpose === 'drop_off') return ['calendar:ppf', `ppf-day:${parts(new Date(start)).date}`];
 if (purpose === 'consultation' && (service.key === 'ppf' || service.key === 'vinyl')) return ['calendar:custom'];
 if (service.key === 'ppf') return ['calendar:ppf'];
 return [`calendar:${service.key}`];
}

function rankSlots(slots, preference, now) {
 const minutes = preference?.minutes ?? 12 * 60;
 const target = preference?.date ? zonedTimeToUtc(+preference.date.slice(0, 4), +preference.date.slice(5, 7), +preference.date.slice(8, 10), Math.floor(minutes / 60), minutes % 60) : now;
 return [...slots].sort((a, b) => Math.abs(Date.parse(a.start) - target.getTime()) - Math.abs(Date.parse(b.start) - target.getTime()));
}
function labeled(slots) {
 return slots.map(slot => ({...slot, label: formatWhen(slot.start)}));
}
function chosenOffer(selection, offers) {
 if (!selection?.accept || !offers?.length) return null;
 if (Number.isInteger(selection.index) && offers[selection.index]) return offers[selection.index];
 if (selection.minutes != null) {
  const found = offers.find(offer => offer.minutes === selection.minutes || parts(new Date(offer.start)).hour * 60 + parts(new Date(offer.start)).minute === selection.minutes);
  if (found) return found;
 }
 return offers.length === 1 ? offers[0] : null;
}

// Structured next step. Customer wording stays with the reply model.
function sameInstant(left, right) {
 const a = Date.parse(left || '');
 const b = Date.parse(right || '');
 return Number.isFinite(a) && a === b;
}
export function bookingAction({serviceKey = '', ambiguousService = false, specialConfirmed = false, preference = null, selection = null, offers = [], knownPhone = '', knownEmail = '', phoneRefused = false, emailRefused = false, ambiguousContact = false, reserve = false, now = new Date(), context = null} = {}) {
 const clock = now instanceof Date ? now : new Date(now);
 const notice = {sender: 'yelp', ghlAutomations: false, status: 'not-requested'};
 const schedule = extra => ({needed: true, booked: false, missing: extra.missing || [], declined: {phone: !!phoneRefused, email: !!emailRefused}, detail: extra.detail, phase: extra.phase, appointment: null, notification: notice, diagnostics: {kind: extra.kind, summary: extra.detail}, configuration: context?.staffChanges || [], mismatches: context?.mismatches || []});
 const step = extra => ({handoff: !!extra.handoff, nextActor: extra.nextActor || 'customer', offers: extra.offers || [], commit: extra.commit || null, appointmentId: '', missing: extra.missing || [], exact: !!extra.exact, day: !!extra.day, expired: !!extra.expired, serviceName: extra.serviceName || '', purposeLabel: extra.purposeLabel || '', type: extra.type, serviceKey: extra.serviceKey || '', purpose: extra.purpose || '', schedule: schedule(extra)});
 if (ambiguousService) return step({type: 'clarify-service', kind: 'ambiguous-information', phase: 'collecting', detail: 'The requested service is ambiguous. No appointment has been booked.'});
 const service = SERVICES[serviceKey];
 if (!service) {
  const declined = phoneRefused || emailRefused;
  return step({type: 'need-service', kind: declined ? 'missing-information' : 'missing-information', phase: 'collecting', detail: declined ? 'Phone or email was declined. Waiting for the service. No appointment has been booked.' : 'Waiting for the service to schedule. No appointment has been booked.'});
 }
 const purpose = service.purpose;
 const purposeLabel = kindLabel(purpose);
 if (service.eligibility && !specialConfirmed) return step({type: 'confirm-special', serviceKey: service.key, purpose, serviceName: service.name, purposeLabel, kind: 'ambiguous-information', phase: 'collecting', detail: 'Waiting for confirmation before using the $199 tint calendar. No appointment has been booked.'});
 const selected = chosenOffer(selection, offers);
 const selectedDate = selected?.start ? parts(new Date(selected.start)).date : '';
 if (dateHasPassed(preference?.date, clock) || dateHasPassed(selectedDate, clock)) return step({type: 'need-time', expired: true, serviceKey: service.key, purpose, serviceName: service.name, purposeLabel, kind: 'missing-information', phase: 'collecting', detail: 'The earlier date has passed. Waiting for a new day. No appointment has been booked.'});
 const outsideHorizon = () => step({type: 'outside-horizon', serviceKey: service.key, purpose, serviceName: service.name, purposeLabel, kind: 'outside-horizon', phase: 'collecting', detail: 'Our calendar only shows openings four weeks ahead. That date is beyond the booking window.'});
 if (selected ? Date.parse(selected.start) > clock.getTime() + HORIZON_MS : beyondBookingWindow(preference?.date, preference?.minutes, clock)) return outsideHorizon();
 const hasTime = !!(preference?.date && Number.isInteger(preference.minutes));
 if (!hasTime && !preference?.date && !selected && !preference?.flexible) return step({type: 'need-time', serviceKey: service.key, purpose, serviceName: service.name, purposeLabel, kind: 'missing-information', phase: 'collecting', detail: `Waiting for a preferred ${purposeLabel} time. No appointment has been booked.`});
 if (phoneRefused || emailRefused) return step({type: 'contact-declined', handoff: true, nextActor: 'lux', serviceKey: service.key, purpose, serviceName: service.name, purposeLabel, kind: 'missing-information', phase: 'failed', detail: 'Phone or email was declined. No appointment has been booked.'});
 const missing = [!knownPhone ? 'phone' : '', !knownEmail ? 'email' : ''].filter(Boolean);
 if (missing.length) {
  const names = missing.map(field => field === 'phone' ? 'phone number' : 'email');
  return step({type: 'need-contact', missing, serviceKey: service.key, purpose, serviceName: service.name, purposeLabel, kind: ambiguousContact ? 'ambiguous-information' : 'missing-information', phase: 'collecting', detail: `Missing ${names.join(' and ')}. No appointment has been booked.`});
 }
 if (!context) return step({type: 'need-calendar', serviceKey: service.key, purpose, serviceName: service.name, purposeLabel, kind: 'missing-information', phase: 'booking', detail: 'Checking the shop calendar. No appointment has been booked.'});
 if (context.error) return step({type: 'calendar-unavailable', handoff: true, nextActor: 'lux', serviceKey: service.key, purpose, serviceName: service.name, purposeLabel, kind: 'ghl-error', phase: 'failed', detail: context.error});
 const slots = openSlots({service, purpose, now: clock, events: context.events || [], exceptions: context.exceptions || {}});
 const requestedDate = selectedDate || preference?.date;
 const requestedDaySlots = requestedDate ? slots.filter(slot => slot.date === requestedDate) : slots;
 const noOpening = () => step({type: 'no-opening', handoff: true, nextActor: 'lux', serviceKey: service.key, purpose, serviceName: service.name, purposeLabel, kind: 'unavailable', phase: 'failed', detail: `${requestedDate ? `No openings on ${requestedDate}.` : 'No opening in the next four weeks.'} No appointment has been booked.`});
 const finishCommit = slot => {
  if (dateHasPassed(parts(new Date(slot.start)).date, clock)) return step({type: 'need-time', expired: true, serviceKey: service.key, purpose, serviceName: service.name, purposeLabel, kind: 'missing-information', phase: 'collecting', detail: 'The earlier date has passed. Waiting for a new day. No appointment has been booked.'});
  const flags = creationFlags({service, purpose, start: slot.start, now: clock});
  if (!flags.allow) return outsideHorizon();
  return step({type: 'commit', nextActor: 'lux', serviceKey: service.key, purpose, serviceName: service.name, purposeLabel, kind: 'missing-information', phase: 'booking', detail: 'The selected time passed the shop rules. No appointment is confirmed until GoHighLevel returns an id.', commit: {serviceKey: service.key, purpose, start: slot.start, end: slot.end, description: `luxPurpose=${purpose}`, ...flags}});
 };
 if (selected) {
  const still = slots.find(slot => sameInstant(slot.start, selected.start));
  if (still) return finishCommit(still);
  const offered = slotAllowed({service, purpose, start: selected.start, now: clock, events: context.events || [], exceptions: context.exceptions || {}});
  if (offered.ok) return finishCommit({start: new Date(selected.start).toISOString(), end: offered.end.toISOString()});
  const local = parts(new Date(selected.start));
  const alternatives = labeled(rankSlots(requestedDaySlots, {date: local.date, minutes: local.hour * 60 + local.minute}, clock).slice(0, 3));
  if (!alternatives.length) return noOpening();
  return step({type: 'offer', exact: false, offers: alternatives, serviceKey: service.key, purpose, serviceName: service.name, purposeLabel, kind: offered.reason === 'conflict' || offered.reason === 'ppf daily drop-off' ? 'occupied' : 'unavailable', phase: 'offering', detail: `The selected time is no longer open. ${alternatives.map(slot => slot.label).join('; ')}. No appointment has been booked.`});
 }
 if (selection?.accept && offers.length > 1) return step({type: 'clarify-offer', offers: labeled(offers), serviceKey: service.key, purpose, serviceName: service.name, purposeLabel, kind: 'ambiguous-information', phase: 'offering', detail: 'More than one time was offered, and the reply did not choose one. No appointment has been booked.'});
 const exact = hasTime ? slots.find(slot => slot.date === preference.date && slot.minutes === preference.minutes) : null;
 if (exact) {
  const one = labeled([exact]);
  if (reserve) return finishCommit(exact);
  return step({type: 'offer', exact: true, offers: one, serviceKey: service.key, purpose, serviceName: service.name, purposeLabel, kind: 'offering', phase: 'offering', detail: `${one[0].label} is open for a ${service.name} ${purposeLabel}. No appointment has been booked.`});
 }
 if (!hasTime && preference?.date) {
  const daySlots = labeled(requestedDaySlots.slice(0, 20));
  if (!daySlots.length) return noOpening();
  return step({type: 'offer', exact: false, day: true, offers: daySlots, serviceKey: service.key, purpose, serviceName: service.name, purposeLabel, kind: 'offering', phase: 'offering', detail: `Open ${purposeLabel} times that day: ${daySlots.map(slot => slot.label).join('; ')}. No appointment has been booked.`});
 }
 const alternatives = labeled(rankSlots(requestedDaySlots, preference, clock).slice(0, 3));
 if (!alternatives.length) return noOpening();
 return step({type: 'offer', exact: false, offers: alternatives, serviceKey: service.key, purpose, serviceName: service.name, purposeLabel, kind: hasTime ? 'unavailable' : 'offering', phase: 'offering', detail: `${hasTime ? 'That time is not open. ' : 'Open times: '}${alternatives.map(slot => slot.label).join('; ')}. No appointment has been booked.`});
}
