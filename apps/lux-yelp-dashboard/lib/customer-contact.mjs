import {customerName} from './customer-identity.mjs';

export const LUX_PHONE_DIGITS = '5714175722';
export const ASK_BOTH = "What's the best phone number and email for your appointment?";
export const ASK_PHONE = "What's the best phone number for your appointment?";
export const ASK_EMAIL = "What's the best email for your appointment?";
export const CHECK_TIME = "Thanks! Let me check that time for you.";
export const DECLINED_CHECK = "No problem. Let me check that time for you.";
export const CLARIFY_PHONE = "I didn’t catch a usable phone number. What’s the best number for your appointment?";
export const CLARIFY_EMAIL = "I didn’t catch a usable email. What’s the best email for your appointment?";
export const CLARIFY_WHICH = "Which phone number and email should I use for your appointment?";

const BOOKED = /\b(?:booked|appointment is (?:set|confirmed)|you(?:'|’)re all set|reserved|confirmation (?:was|has been|is) sent|i(?:'|’)ve scheduled|we(?:'|’)ve scheduled)\b/i;
const APPOINTMENT = /\b(?:appointment|book(?:ing)?|schedule|scheduling|come in|stop by|drop by|swing by)\b/i;
const WHEN = /\b(?:today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{1,2}(?::\d{2})?\s*(?:am|pm))\b/i;
const WHEN_VERB = /\b(?:come|available|open|slot|time|appointment|book|schedule)\b/i;
const PRICE = /\b(?:how much|price|cost|quote|estimate)\b|\$/i;
const EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE = /(?:\+?1[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}\b/g;
const OTHER_PERSON = /\b(?:wife|husband|girlfriend|boyfriend|fianc[ée]e|son|daughter|kids?|mom|mother|dad|father|friend|dealer|salesperson|mechanic|his|her|their)\b/i;
const REFUSAL = /\b(?:rather not|prefer not|don'?t want to|do not want to|won'?t|will not|not comfortable|no thanks|keep (?:it|this) on yelp)\b/i;
const CONTACT_WORD = /\b(?:phone|number|email|e-mail|cell|mobile|share|give)\b/i;
const FORM = /Question:\s*([\s\S]*?)\s*Answer:\s*([\s\S]*?)(?=\s*Question:|$)/g;

function textOf(value) {
 return typeof value === 'string' ? value.trim() : '';
}
function own(object, key) {
 if (!object || typeof object !== 'object') return '';
 return textOf(object[key]);
}
function nested(event, key) {
 return own(event, key) || own(event?.user, key) || own(event?.lead, key) || own(event?.lead?.user, key) || own(event?.project, key);
}

export function upstreamContactFields(event) {
 const groups = {
  name: ['customerName', 'user_display_name', 'userDisplayName', 'display_name', 'displayName'],
  phone: ['customerPhone', 'phone', 'phoneNumber', 'consumerPhone'],
  email: ['customerEmail', 'email'],
  relayPhone: ['temporaryPhoneNumber', 'temporary_phone_number'],
  relayEmail: ['temporaryEmailAddress', 'temporary_email_address'],
 };
 const present = {};
 for (const [group, keys] of Object.entries(groups)) present[group] = keys.filter(key => nested(event, key));
 return {
  present,
  missing: Object.entries(present).filter(([, keys]) => !keys.length).map(([group]) => group),
 };
}

export function phoneDigits(value) {
 let digits = String(value || '').replace(/\D/g, '');
 if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
 return digits.length === 10 ? digits : '';
}
export function formatPhone(value) {
 const digits = phoneDigits(value);
 if (!digits || digits === LUX_PHONE_DIGITS) return '';
 return `+1${digits}`;
}
export function formatEmail(value) {
 const email = String(value || '').trim().toLowerCase();
 if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)) return '';
 if (email.endsWith('@messaging.yelp.com') || email.endsWith('@yelp.com')) return '';
 return email;
}
export function relayEmail(value) {
 const email = String(value || '').trim().toLowerCase();
 return /^[a-z0-9._%+-]+@(?:messaging\.yelp\.com|yelp\.com)$/.test(email) ? email : '';
}

export function splitDisplayName(value, leadId = '') {
 const display = customerName(value);
 if (!display || display === leadId) return {display: '', firstName: '', lastName: ''};
 const parts = display.split(' ');
 if (parts.length === 1) return {display, firstName: parts[0], lastName: ''};
 const lastName = parts.pop();
 return {display, firstName: parts.join(' '), lastName};
}

export function isPlaceholderContact(contact, leadId = '') {
 const first = textOf(contact?.firstName);
 const last = textOf(contact?.lastName);
 if (/^Yelp(?:\s+(?:inquiry|customer|lead))?$/i.test(first)) return true;
 if (leadId && (first === leadId || last === leadId)) return true;
 return false;
}

export function wantsAppointment(text) {
 const value = String(text || '');
 if (APPOINTMENT.test(value)) return true;
 if (WHEN.test(value) && WHEN_VERB.test(value)) return true;
 return WHEN.test(value) && /\b(?:window tint|tint|ceramic|detailing|paint correction|ecu|ppf|vinyl|wrap|consultation)\b/i.test(value);
}
export function asksPrice(text) {
 return PRICE.test(String(text || ''));
}
export function claimsBooking(text) {
 return BOOKED.test(String(text || ''));
}

function formPairs(text) {
 return [...String(text || '').matchAll(FORM)].map(match => [match[1].trim(), match[2].trim()]);
}
function preceding(text, index) {
 return text.slice(Math.max(0, index - 70), index);
}
function attributed(prefix) {
 if (OTHER_PERSON.test(prefix)) return 'other';
 if (/\b(?:my|me|myself)\b/i.test(prefix)) return 'customer';
 return '';
}

export function readPhoneCandidates(text, {asked = false} = {}) {
 const source = String(text || '');
 const found = [];
 let shopNumber = false;
 for (const match of source.matchAll(PHONE)) {
  const formatted = formatPhone(match[0]);
  if (!formatted) {if (phoneDigits(match[0]) === LUX_PHONE_DIGITS) shopNumber = true; continue;}
  const who = attributed(preceding(source, match.index));
  found.push({phone: formatted, who});
 }
 const customer = found.filter(item => item.who !== 'other');
 const others = found.filter(item => item.who === 'other');
 if (others.length && !customer.length) return {phone: '', rejected: 'other', ambiguous: false};
 if (!customer.length && shopNumber) return {phone: '', rejected: '', ambiguous: true};
 if (customer.length > 1 && new Set(customer.map(item => item.phone)).size > 1) return {phone: '', rejected: '', ambiguous: true};
 if (customer.length === 1 && (customer[0].who === 'customer' || asked || source.trim() === customer[0].phone.replace('+1', '').replace(/(\d{3})(\d{3})(\d{4})/, '$1-$2-$3') || /^\s*\+?1?[\d\s().-]{10,}\s*$/.test(source))) return {phone: customer[0].phone, rejected: '', ambiguous: false};
 if (customer.length === 1 && customer[0].who === '') return {phone: '', rejected: '', ambiguous: true};
 return {phone: '', rejected: '', ambiguous: false};
}

export function readEmailCandidates(text) {
 const source = String(text || '');
 const found = [...source.matchAll(EMAIL)].map(match => formatEmail(match[0]) || relayEmail(match[0])).filter(Boolean);
 const personal = found.filter(email => !relayEmail(email));
 const spoken = /\b[a-z0-9._%+-]+\s+at\s+[a-z0-9.-]+\s+dot\s+[a-z]{2,}\b/i.test(source);
 if (spoken || (personal.length > 1 && new Set(personal).size > 1)) return {email: '', relay: found.find(relayEmail) || '', ambiguous: true};
 return {email: personal[0] || '', relay: found.find(relayEmail) || '', ambiguous: false};
}

function explicitRefusal(text) {
 const value = String(text || '');
 if (/\b(?:no phone|no email|keep (?:it|this) on yelp)\b/i.test(value)) return true;
 return REFUSAL.test(value) && CONTACT_WORD.test(value);
}

function fieldFromForm(pairs, pattern) {
 const row = pairs.find(([question]) => pattern.test(question));
 return row ? row[1] : '';
}

export function extractVerifiedContact({event = {}, messages = [], asked = {}} = {}) {
 const pairs = [...(messages || []), {role: 'user', content: textOf(event.original)}, {role: 'user', content: textOf(event.text)}].filter(message => message?.role === 'user').flatMap(message => formPairs(message.content));
 const displayName = splitDisplayName([
  event.customerName, event.user_display_name, event.userDisplayName, event.display_name, event.displayName, event.user?.display_name, event.lead?.user?.display_name,
 ].map(textOf).find(value => customerName(value) && value !== event.leadId) || '', event.leadId || '');
 const rawFormPhone = fieldFromForm(pairs, /phone|mobile|cell/i);
 const rawFormEmail = fieldFromForm(pairs, /e-?mail/i);
 const formPhone = formatPhone(rawFormPhone);
 const formEmail = formatEmail(rawFormEmail);
 let ambiguous = !!((rawFormPhone && !formPhone) || (rawFormEmail && !formEmail && !relayEmail(rawFormEmail)));
 const directPhone = formatPhone(nested(event, 'customerPhone') || nested(event, 'phone') || nested(event, 'phoneNumber') || nested(event, 'consumerPhone'));
 const directEmail = formatEmail(nested(event, 'customerEmail') || nested(event, 'email'));
 const relayPhone = formatPhone(nested(event, 'temporaryPhoneNumber') || nested(event, 'temporary_phone_number'));
 const relayMail = relayEmail(nested(event, 'temporaryEmailAddress') || nested(event, 'temporary_email_address'));
 let phone = directPhone || formPhone || '';
 let email = directEmail || formEmail || '';
 let phoneSource = phone ? (directPhone ? 'yelp' : 'form') : '';
 let emailSource = email ? (directEmail ? 'yelp' : 'form') : '';
 let rejected = '';
 for (const message of messages || []) {
  if (message?.role !== 'user') continue;
  const phones = readPhoneCandidates(message.content, {asked: asked.phone});
  const emails = readEmailCandidates(message.content);
  if (phones.ambiguous || emails.ambiguous) ambiguous = true;
  if (phones.rejected === 'other') rejected = 'other';
  if (!phone && phones.phone && !phones.ambiguous) {phone = phones.phone; phoneSource = 'chat';}
  if (!email && emails.email && !emails.ambiguous) {email = emails.email; emailSource = 'chat';}
  if (!relayMail && emails.relay) emailSource = emailSource || 'yelp-relay';
 }
 if (!phone && relayPhone && !rejected) {phone = relayPhone; phoneSource = 'yelp-relay';}
 if (!email && relayMail) {email = relayMail; emailSource = 'yelp-relay';}
 return {displayName, phone, email, phoneSource, emailSource, ambiguous, rejectedOther: rejected === 'other'};
}

export function contactPatch(contact, incoming, leadId = '', options = {}) {
 const currentPhone = formatPhone(contact?.phone);
 const currentEmail = formatEmail(contact?.email) || relayEmail(contact?.email);
 const patch = {};
 const conflicts = [];
 const name = incoming.displayName || splitDisplayName('', leadId);
 if (name.display && isPlaceholderContact(contact, leadId)) {
  patch.firstName = name.firstName || 'Yelp customer';
  if (name.lastName) patch.lastName = name.lastName;
  else if (textOf(contact?.lastName)) patch.lastName = '';
 }
 if (incoming.phone) {
  if (!currentPhone) patch.phone = incoming.phone;
  else if (currentPhone !== incoming.phone && options.replacePhone) patch.phone = incoming.phone;
  else if (currentPhone !== incoming.phone) conflicts.push({field: 'phone', kept: currentPhone});
 }
 if (incoming.email) {
  if (!currentEmail) patch.email = incoming.email;
  else if (currentEmail !== incoming.email && options.replaceEmail) patch.email = incoming.email;
  else if (currentEmail !== incoming.email) conflicts.push({field: 'email', kept: currentEmail});
 }
 if (patch.firstName && patch.firstName === textOf(contact?.firstName)) delete patch.firstName;
 if (patch.lastName === textOf(contact?.lastName)) delete patch.lastName;
 return {patch, conflicts, contactId: contact?.id || ''};
}

export function createContactBody({leadId, locationId, tags, profile}) {
 const name = profile.displayName.display ? profile.displayName : {firstName: 'Yelp customer', lastName: ''};
 const body = {locationId, firstName: name.firstName || 'Yelp customer', source: 'Yelp', type: 'lead', tags};
 if (name.lastName) body.lastName = name.lastName;
 if (profile.phone && !profile.conflicts.some(item => item.field === 'phone')) body.phone = profile.phone;
 if (profile.email && !profile.conflicts.some(item => item.field === 'email')) body.email = profile.email;
 if (body.firstName === leadId) body.firstName = 'Yelp customer';
 if (body.lastName === leadId) delete body.lastName;
 return body;
}

export function previewContactCorrection(contact, {displayName, leadId, phone = '', email = ''} = {}) {
 const name = splitDisplayName(displayName, leadId);
 const decision = contactPatch(contact, {displayName: name, phone: formatPhone(phone), email: formatEmail(email) || relayEmail(email)}, leadId);
 return {
  contactId: contact?.id || '',
  leadId,
  current: {firstName: contact?.firstName || '', lastName: contact?.lastName || '', phone: contact?.phone || '', email: contact?.email || '', dnd: contact?.dnd},
  patch: decision.patch,
  conflicts: decision.conflicts,
  preserved: ['id', 'notes', 'appointments', 'dnd', 'communication preferences'],
  booked: false,
 };
}

function missingFields({phone, email, memory}) {
 const missing = [];
 if (!phone && !memory.phoneDeclined) missing.push('phone');
 if (!email && !memory.emailDeclined) missing.push('email');
 return missing;
}
function scheduleDetail(missing, memory) {
 const declined = [memory.phoneDeclined ? 'phone number declined' : '', memory.emailDeclined ? 'email declined' : ''].filter(Boolean);
 const absent = missing.map(field => field === 'phone' ? 'phone number' : 'email');
 const parts = [];
 if (absent.length) parts.push(`Missing ${absent.join(' and ')}.`);
 if (declined.length) parts.push(`${declined.join(' and ')}.`);
 parts.push('No appointment has been booked.');
 return parts.join(' ');
}

export function planAppointment({event = {}, messages = [], contact = {}, memory = {}, blocked = {}} = {}) {
 const remembered = {phoneDeclined: !!memory.phoneDeclined, emailDeclined: !!memory.emailDeclined, askedPhone: !!memory.askedPhone, askedEmail: !!memory.askedEmail};
 const extracted = extractVerifiedContact({event, messages, asked: {phone: remembered.askedPhone, email: remembered.askedEmail}});
 if (blocked.phone) extracted.phone = '';
 if (blocked.email) extracted.email = '';
 if (blocked.phone || blocked.email) extracted.ambiguous = true;
 const knownPhone = formatPhone(contact.phone) || extracted.phone;
 const knownEmail = formatEmail(contact.email) || relayEmail(contact.email) || extracted.email;
 const latest = [...(messages || [])].reverse().find(message => message?.role === 'user');
 const latestText = latest?.content || event.text || '';
 const appointment = (messages || []).some(message => message?.role === 'user' && wantsAppointment(message.content)) || wantsAppointment(event.text) || wantsAppointment(event.original);
 const refused = explicitRefusal(latestText);
 if (refused && remembered.askedPhone && !knownPhone) remembered.phoneDeclined = true;
 if (refused && remembered.askedEmail && !knownEmail) remembered.emailDeclined = true;
 if (refused && !remembered.askedPhone && !remembered.askedEmail && /\bphone|number|cell|mobile\b/i.test(latestText)) remembered.phoneDeclined = true;
 if (refused && !remembered.askedPhone && !remembered.askedEmail && /\be-?mail\b/i.test(latestText)) remembered.emailDeclined = true;
 const missing = appointment ? missingFields({phone: knownPhone, email: knownEmail, memory: remembered}) : [];
 let reply = '';
 let handoff = false;
 let nextActor = 'customer';
 if (appointment && extracted.ambiguous) {
  reply = !knownPhone && !knownEmail ? CLARIFY_WHICH : !knownPhone ? CLARIFY_PHONE : CLARIFY_EMAIL;
  remembered.askedPhone = !knownPhone;
  remembered.askedEmail = !knownEmail;
 } else if (appointment && missing.length === 2) {
  reply = ASK_BOTH;
  remembered.askedPhone = true;
  remembered.askedEmail = true;
 } else if (appointment && missing[0] === 'phone') {
  reply = ASK_PHONE;
  remembered.askedPhone = true;
 } else if (appointment && missing[0] === 'email') {
  reply = ASK_EMAIL;
  remembered.askedEmail = true;
 } else if (appointment && (remembered.phoneDeclined || remembered.emailDeclined)) {
  reply = DECLINED_CHECK;
  handoff = true;
  nextActor = 'lux';
 } else if (appointment) {
  reply = CHECK_TIME;
  handoff = true;
  nextActor = 'lux';
 }
 if (claimsBooking(reply)) throw Error('Appointment collection cannot confirm a booking');
 const schedule = appointment ? {needed: true, missing, declined: {phone: remembered.phoneDeclined, email: remembered.emailDeclined}, detail: scheduleDetail(missing, remembered), booked: false, at: ''} : null;
 return {appointment, reply, handoff, nextActor, asksPrice: asksPrice(latestText), extracted, knownPhone, knownEmail, memory: remembered, schedule, conflicts: [], booked: false};
}

export function appointmentDraft(plan, drafted) {
 if (!plan.appointment) return drafted;
 if (plan.scheduler) {
  const scripted = plan.reply || '';
  if (plan.asksPrice && drafted?.candidate?.reply && !claimsBooking(drafted.candidate.reply)) {
   const reply = drafted.candidate.reply.includes(scripted) ? drafted.candidate.reply : `${drafted.candidate.reply}\n\n${scripted}`;
   if (!claimsBooking(reply) || plan.scheduleBooked) return {...drafted, candidate: {...drafted.candidate, reply, handoff: plan.handoff, handoffReason: plan.handoffReason || '', nextActor: plan.nextActor}};
  }
  return {status: 'awaiting_human_review', candidate: {action: 'reply', reply: scripted, handoff: plan.handoff, handoffReason: plan.handoffReason || (plan.handoff ? 'Needs to schedule. No appointment was booked.' : ''), nextActor: plan.nextActor, understood: {}, evidence: []}, attempts: [{review: {pass: true, failures: [], evidence: 'appointment-booking'}}]};
 }
 if (plan.asksPrice && drafted?.candidate?.reply && !claimsBooking(drafted.candidate.reply)) {
  const reply = drafted.candidate.reply.includes(plan.reply) ? drafted.candidate.reply : `${drafted.candidate.reply}\n\n${plan.reply}`;
  if (!claimsBooking(reply)) return {...drafted, candidate: {...drafted.candidate, reply, handoff: plan.handoff, handoffReason: plan.handoff ? 'Needs to schedule. No appointment was booked.' : '', nextActor: plan.nextActor}};
 }
 return {status: 'awaiting_human_review', candidate: {action: 'reply', reply: plan.reply, handoff: plan.handoff, handoffReason: plan.handoff ? 'Needs to schedule. No appointment was booked.' : '', nextActor: plan.nextActor, understood: {}, evidence: []}, attempts: [{review: {pass: true, failures: [], evidence: 'appointment-contact'}}]};
}
