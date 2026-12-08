import {extractVerifiedContact} from './customer-contact.mjs';
import {emptyVerified} from './conversation-understanding.mjs';
import {readAvailability} from './availability.mjs';
import {SERVICES, parsePreference} from './scheduling.mjs';

const FILMS = [['MEGAMAX', /\bmegamax\b/i], ['PUREMAX', /\bpuremax\b/i], ['LLUMAR IRX', /\birx\b/i]];

export function defaultExampleLines() {
 const rows = [
  ['What is your location postcode?', '20646'],
  ['What is your availability status?', 'FLEXIBLE'],
  ['What kind of service are you looking for?', 'window tint'],
  ['Any additional information?', 'My phone is 202-555-0134 and email is pat@example.com.'],
  ['What kind of car do you have?', 'Honda'],
  ['What model and year is your vehicle?', 'Civic 2022'],
 ];
 return [
  rows.map(([question, answer]) => `Question: ${question} Answer: ${answer}`).join('\n\n'),
  'all windows, MEGAMAX',
  'this Saturday at 2:30',
 ];
}

export function cleanExampleMessages(messages) {
 if (!Array.isArray(messages)) return null;
 const clean = [];
 for (const message of messages.slice(0, 12)) {
  if (!message || (message.role !== 'user' && message.role !== 'assistant') || typeof message.content !== 'string') continue;
  const content = message.content.trim().slice(0, 4000);
  if (content) clean.push({role: message.role, content});
 }
 return clean;
}

export function customerLines(messages) {
 const supplied = Array.isArray(messages)
  ? messages.filter(message => message?.role === 'user' && typeof message.content === 'string').map(message => message.content.trim()).filter(Boolean).slice(0, 6)
  : [];
 return supplied.length ? supplied : defaultExampleLines();
}

function filmOf(text) {
 const found = FILMS.find(([, pattern]) => pattern.test(text));
 return found ? found[0] : '';
}

function serviceOf(text) {
 const special = /\$\s*199|\b199\b[^.\n]{0,30}\btint|\btint special\b/i.test(text);
 const tint = /\b(?:window tint|tint)\b/i.test(text);
 const keys = [];
 if (special && !/\bregular\b/i.test(text)) keys.push('tintSpecial');
 if (tint && (!special || /\bregular\b|\bmegamax\b|\bpuremax\b|\birx\b/i.test(text))) keys.push('tint');
 if (/\bceramic coating\b|\bpaint coating\b/i.test(text)) keys.push('ceramic');
 if (/\bpaint correction\b|\bdetailing\b/i.test(text)) keys.push('detailing');
 if (/\becu\b|\bengine tuning\b/i.test(text)) keys.push('ecu');
 if (/\bppf\b|\bpaint protection\b/i.test(text)) keys.push('ppf');
 if (/\bvinyl\b|\bwrap\b/i.test(text) && !/\bppf\b|\bpaint protection\b/i.test(text)) keys.push('vinyl');
 const unique = [...new Set(keys)];
 return unique.length === 1 ? unique[0] : '';
}

function preferenceOf(lines, now) {
 for (let index = lines.length - 1; index >= 0; index--) {
  if (/^Question:/i.test(lines[index])) continue;
  const parsed = parsePreference(lines[index], now);
  if (parsed && (parsed.date || parsed.minutes != null)) return {date: parsed.date || '', minutes: parsed.minutes ?? null, flexible: false};
 }
 return null;
}

function bridge(line, film) {
 if (/^Question:/i.test(line)) return 'Which windows and which film?';
 if (film) return `${film} on the side and rear windows. What day works for you to bring it in?`;
 return 'What day works for you to bring it in?';
}

function offerCopy(availability, preference) {
 if (!availability) return {ready: false, offers: [], line: 'Which day and time should we check?'};
 if (availability.kind === 'api-error') {
  const detail = availability.error || 'The calendar did not answer.';
  return {ready: false, offers: [], line: `We couldn't read the calendar, so that time isn't held. ${detail}`};
 }
 const openings = availability.openings || [];
 const exact = preference?.date && Number.isInteger(preference.minutes)
  ? openings.find(item => item.date === preference.date && item.minutes === preference.minutes)
  : null;
 if (exact) return {ready: true, offers: [exact], line: `${exact.label} is open. Want us to book it?`};
 if (openings.length) {
  const times = openings.slice(0, 8).map(item => item.label).join('; ');
  return {ready: false, offers: openings.slice(0, 8), line: `That time isn't open. We can do ${times}. Which one works?`};
 }
 return {ready: false, offers: [], line: 'Nothing is open in that window. What other day works?'};
}

export function sessionHistory(state) {
 const saved = state?.values?.['lead-state:' + state?.leadId];
 const messages = Array.isArray(saved?.messages) ? saved.messages : [];
 return messages.filter(message => message && (message.role === 'user' || message.role === 'assistant') && typeof message.content === 'string' && message.content.trim()).slice(0, 24).map(message => ({role: message.role, content: message.content}));
}

/**
 * @param {{state: {leadId: string, values: Record<string, unknown>}, api?: (path: string, method?: string, body?: object) => Promise<unknown>, now?: Date, messages?: {role: string, content: string}[] | null}} [options]
 */
export async function loadBookingExample({state, api, now = new Date(), messages = null} = {}) {
 const clock = now instanceof Date ? now : new Date(now);
 const lines = customerLines(messages);
 const corpus = lines.join('\n');
 const contact = extractVerifiedContact({messages: lines.map(content => ({role: 'user', content}))});
 const serviceKey = serviceOf(corpus);
 const film = filmOf(corpus);
 const preference = preferenceOf(lines, clock);
 const service = SERVICES[serviceKey];
 let availability = null;
 if (service && preference?.date && typeof api === 'function') {
  availability = await readAvailability({
   api,
   now: clock,
   query: {intent: 'browse', service: service.key, purpose: service.purpose, windows: [{date: preference.date, start: 0, end: 24 * 60}], order: 'listed', exclude: []},
  });
 }
 const offer = service && preference?.date ? offerCopy(availability, preference) : {ready: false, offers: [], line: service ? 'Which day and time should we check?' : 'Which service should we book?'};
 const ready = !!(offer.ready && contact.phone && contact.email && service && !contact.ambiguous);
 const transcript = [];
 lines.forEach((content, index) => {
  transcript.push({role: 'user', content});
  transcript.push({role: 'assistant', content: index === lines.length - 1 ? offer.line : bridge(content, film)});
 });
 const verified = emptyVerified();
 verified.phone = contact.phone || '';
 verified.email = contact.email || '';
 verified.phoneSource = contact.phone ? (contact.phoneSource || 'form') : '';
 verified.emailSource = contact.email ? (contact.emailSource || 'form') : '';
 verified.service = service ? service.key : '';
 verified.specialConfirmed = service?.key === 'tintSpecial';
 verified.preference = preference;
 verified.offers = offer.offers.map(item => ({start: item.start, end: item.end, label: item.label, date: item.date, minutes: item.minutes}));
 if (availability?.query) verified.availabilityCache = {query: availability.query, openings: availability.all || availability.openings || [], shown: availability.shown || offer.offers.length, partial: !!availability.partial, exception: availability.exception || ''};
 const detail = `${offer.line} No appointment has been booked.`;
 const saved = {
  revision: 1,
  leadId: state.leadId,
  messages: transcript,
  processedEventIds: lines.map((_, index) => `example-${index}`),
  verified,
  scheduling: {service: verified.service, preference: verified.preference, offers: verified.offers, specialConfirmed: verified.specialConfirmed},
  contact: {phoneDeclined: false, emailDeclined: false, askedPhone: !!verified.phone, askedEmail: !!verified.email},
  identity: {display: '', firstName: '', lastName: '', phone: verified.phone, email: verified.email},
  schedule: {
   needed: true,
   booked: false,
   phase: availability?.kind === 'api-error' ? 'failed' : 'offering',
   detail,
   appointment: null,
   missing: [verified.phone ? '' : 'phone', verified.email ? '' : 'email'].filter(Boolean),
   declined: {phone: false, email: false},
   notification: {sender: 'yelp', ghlAutomations: false, status: 'not-requested'},
   diagnostics: {kind: availability?.kind || 'example', summary: detail},
   availability: availability ? {queried: !!availability.queried, kind: availability.kind || '', error: availability.error || '', searched: availability.searched || [], openings: (availability.openings || []).map(item => ({label: item.label, start: item.start, minutes: item.minutes})), timezone: availability.timezone || 'America/New_York', at: availability.at || clock.toISOString()} : {queried: false, kind: '', openings: []},
  },
 };
 state.values['lead-state:' + state.leadId] = saved;
 let note = 'Type yes to book. Nothing is booked yet.';
 if (!ready && availability?.kind === 'api-error') note = 'The calendar read failed, so nothing was booked. The error is in the reply.';
 else if (!ready && (!contact.phone || !contact.email)) note = 'Add the phone and email in the customer message, then type yes.';
 else if (!ready && offer.offers.length) note = 'That time is not open. Edit the customer time to one that is, then type yes.';
 else if (!ready) note = offer.line;
 const facts = {service: verified.service, date: preference?.date || '', minutes: Number.isInteger(preference?.minutes) ? preference.minutes : null, phonePresent: !!verified.phone, emailPresent: !!verified.email, film, ready};
 return {messages: transcript, ready, note, facts, availability};
}
