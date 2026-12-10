import {SERVICES, bookingAction, bookingResult, dateHasPassed, formatWhen, parts, zonedTimeToUtc} from '../scheduling.mjs';
import {applyUnderstanding, emptyVerified, interpretRequest, parseModelJson, replyGuard, replyRequest, toolResult} from '../conversation-understanding.mjs';
import {asksJobDuration, defersJobDuration} from '../job-duration.mjs';

const notice = {sender: 'yelp', ghlAutomations: false, status: 'not-requested'};

function resultOf(reply, action) {
 const handoff = !!reply.handoff;
 return {status: 'awaiting_human_review', candidate: {action: 'reply', reply: reply.reply, handoff, handoffReason: reply.handoffReason || action.schedule?.diagnostics?.summary || action.schedule?.detail || '', nextActor: reply.nextActor || action.nextActor || 'customer', understood: {}, evidence: []}, attempts: [{review: {pass: true, failures: [], evidence: 'scheduling-model'}}]};
}
function failedSchedule(summary) {
 return {needed: true, booked: false, phase: 'failed', detail: summary, diagnostics: {kind: 'interpretation-failed', summary}, missing: [], declined: {phone: false, email: false}, appointment: null, notification: notice};
}
async function approvedPrice(draft, input) {
 if (!draft) return '';
 try {
  const drafted = await draft(input);
  if (drafted?.status === 'awaiting_human_review' && drafted.attempts?.at(-1)?.review?.pass === true && drafted.candidate?.reply) return drafted.candidate.reply;
 } catch { /* a scheduling reply can still be sent without a price */ }
 return '';
}
export function classifyReplyFailure(error) {
 const message = error instanceof Error ? error.message : String(error || 'Reply generation failed');
 const name = error?.name || '';
 if (error?.replyFailure === 'malformed-output' || error?.replyFailure === 'reply-guard') return {kind: error.replyFailure, summary: message};
 if (name === 'AbortError' || name === 'TimeoutError' || /timeout|deadline exceeded|aborted/i.test(message)) return {kind: 'timeout', summary: message};
 if (/did not return JSON|Unexpected token|not valid JSON|without a reply/i.test(message) || error instanceof SyntaxError) return {kind: 'malformed-output', summary: message};
 return {kind: 'api-rejection', summary: message};
}
async function readReply(complete, messages) {
 let raw;
 try { raw = await complete(messages); }
 catch (error) { throw error; }
 let parsed;
 try { parsed = parseModelJson(raw); }
 catch (error) {
  const failed = new Error(error instanceof Error ? error.message : 'Model did not return JSON');
  failed.replyFailure = 'malformed-output';
  throw failed;
 }
 const reply = String(parsed?.reply || '').trim();
 if (!reply) {
  const failed = new Error('The model JSON did not include a reply.');
  failed.replyFailure = 'malformed-output';
  throw failed;
 }
 return reply;
}
function continuation(action, extra) {
 if (extra.appointmentId) return extra.purpose ? `You're booked for a ${extra.purpose} on ${extra.when || 'that time'}.` : `You're booked for ${extra.when || 'that time'}.`;
 if (action.type === 'need-time' && action.expired) return `That day has already passed. What day works for the ${action.purposeLabel || 'visit'}?`;
 if (action.type === 'need-time') return `What day works for the ${action.purposeLabel || 'visit'}?`;
 if (action.type === 'need-contact') {
  const missing = action.missing || [];
  if (missing.includes('phone') && missing.includes('email')) return "What's a good phone number and email?";
  if (missing.includes('phone')) return "What's a good number?";
  return "What's a good email?";
 }
 if (action.type === 'need-service') return 'What are you looking to get done? Tint, ceramic, detailing, ECU, PPF, or vinyl?';
 if (action.type === 'confirm-special') return 'Did you want the $199 tint special, or regular tint?';
 if (action.type === 'clarify-service') return 'Which one did you want?';
 if (action.type === 'clarify-offer' && action.offers?.length) return `Which of these did you want: ${action.offers.map(offer => offer.label).join('; ')}?`;
 if (action.type === 'offer' && action.offers?.length) {
  const times = action.offers.map(offer => offer.label).join('; ');
  if (action.exact) return `${times} is open. Want us to book it?`;
  if (action.day) return `We can do ${times}. Any of those work?`;
  return `That one's taken. We can do ${times}.`;
 }
 if (action.type === 'availability' && action.offers?.length) {
  const times = action.offers.map(offer => offer.label).join(', ');
  const more = action.schedule?.availability?.more ? ' We can pull more if you want.' : '';
  return `We can do ${times}.${more} Any of those work?`;
 }
 if (action.type === 'availability-empty') return `Nothing open on ${windowText(action.schedule?.availability?.searched)}.`;
 if (action.type === 'availability-error') return "We couldn't pull the calendar, so we don't know what's open. The lookup failed. That's not a full day.";
 if (action.type === 'availability-clarify') return action.schedule?.availability?.clarification || 'Which day?';
 if (action.type === 'calendar-unavailable') return "We can't see the calendar right now, so we haven't held a time.";
 if (action.type === 'failed' || action.type === 'uncertain' || action.type === 'unavailable' || action.type === 'no-opening' || action.type === 'contact-declined') return action.schedule?.detail || "That didn't book. Nothing is held.";
 return '';
}
export function fallbackReply(action, extra = {}) {
 return continuation(action, extra);
}
function deniesConfirmation(text) {
 return /don(?:'|’)t have that appointment confirmed/i.test(String(text || ''));
}
async function safeReply(complete, messages, action, extra) {
 const booking = toolResult(action, extra);
 const request = replyRequest({messages, booking, priceDraft: extra.priceDraft || ''});
 const guard = text => replyGuard(text, {appointmentId: extra.appointmentId || '', availability: booking.availability, photoMissing: (messages || []).some(message => message.photoMissing)});
 let reply = '';
 let failure = null;
 try { reply = await readReply(complete, request); }
 catch (error) { failure = classifyReplyFailure(error); }
 const durationAsk = asksJobDuration([...(messages || [])].reverse().find(message => message.role === 'user')?.content || '');
 if (!failure && durationAsk && defersJobDuration(reply)) failure = {kind: 'reply-guard', summary: 'They asked how long the work takes. Answer with the job duration range already in these instructions. Do not say you will check with the installer or get back to them.'};
 if (!failure) {
  const problem = guard(reply);
  if (problem) failure = {kind: 'reply-guard', summary: problem};
 }
 if (failure && failure.kind !== 'timeout') {
  try {
   const rewritten = await readReply(complete, [...request, {role: 'assistant', content: reply || '(empty)'}, {role: 'user', content: `Rewrite the customer reply as one JSON object. Answer only the latest message, like someone at the shop texting. Say we, not I. Do not restate the vehicle, film, price, coverage, exclusions, or contact details unless that fact changed, the customer asked, or it is the missing detail. ${failure.summary} appointmentId is ${extra.appointmentId || 'absent'}.`}]);
   const problem = guard(rewritten);
   if (!problem && !deniesConfirmation(rewritten)) return {reply: rewritten, failure: null, handoff: !!action.handoff, nextActor: action.nextActor || 'customer', handoffReason: action.schedule?.diagnostics?.summary || '', source: 'rewrite', trigger: ''};
   reply = rewritten;
   failure = {kind: 'reply-guard', summary: problem || 'The reply denied the appointment without using the tool result.'};
  } catch (error) {
   const next = classifyReplyFailure(error);
   if (failure.kind !== 'api-rejection') failure = next;
  }
 }
 const grounded = continuation(action, extra);
 if (!failure && !(grounded && deniesConfirmation(reply))) return {reply, handoff: !!action.handoff, nextActor: action.nextActor || 'customer', handoffReason: action.schedule?.diagnostics?.summary || '', source: 'model', trigger: ''};
 if (!failure) failure = {kind: 'reply-guard', summary: 'The reply denied the appointment without using the tool result.'};
 if (grounded) return {reply: grounded, failure, handoff: !!action.handoff, nextActor: action.nextActor || 'customer', handoffReason: failure.summary, source: 'fallback', trigger: failure.summary || ''};
 return {reply: 'I don’t have that appointment confirmed.', failure, handoff: true, nextActor: 'lux', handoffReason: failure.summary, source: 'fallback', trigger: failure.summary || ''};
}
function settle(action, result) {
 const original = result || {};
 const normalized = original.status === 'busy' ? {...original, status: 'uncertain', priorStatus: 'busy', reason: original.reason || 'Another booking for this calendar is already in progress.'} : {...original, priorStatus: original.status || ''};
 if (normalized.status === 'awaiting-approval') {
  const detail = 'The slot passed the shop rules. No appointment is created until the dashboard confirms the real test booking.';
  return {...action, type: 'awaiting-approval', appointmentId: '', handoff: false, nextActor: 'customer', schedule: {...action.schedule, needed: true, booked: false, phase: 'awaiting-approval', detail, preview: normalized.preview || null, pendingKey: normalized.pendingKey || '', commitResult: normalized, diagnostics: {kind: 'awaiting-approval', summary: detail}, appointment: null}};
 }
 if (normalized.status === 'unavailable' || normalized.status === 'rejected') {
  const detail = `${normalized.reason || 'That time is not available.'} No appointment has been booked.`;
  return {...action, type: 'unavailable', appointmentId: '', handoff: false, nextActor: 'customer', schedule: {...action.schedule, needed: true, booked: false, phase: 'offering', detail, commitResult: normalized, diagnostics: {kind: 'unavailable', summary: detail}, appointment: null}};
 }
 const settled = bookingResult({memory: {}, schedule: action.schedule, commit: action.commit}, normalized);
 const kind = normalized.status === 'created' && normalized.appointmentId ? 'booked' : 'ghl-error';
 return {...action, type: settled.schedule?.phase || 'failed', appointmentId: normalized.appointmentId || '', handoff: settled.handoff, nextActor: settled.nextActor, offers: settled.schedule?.booked ? [] : action.offers, schedule: {...settled.schedule, commitResult: normalized, diagnostics: {kind, summary: settled.schedule?.detail || normalized.reason || ''}}};
}

export async function handleCustomerTurn({complete, draft, pricing, reviewComplete, messages, verified, now, eventFacts, resolveContact, loadSchedule, loadAvailability, commit, wantsPrice = false, activity = null}) {
 const clock = now instanceof Date ? now : new Date(now);
 const prior = verified || emptyVerified();
 let understanding;
 try { understanding = applyUnderstanding(parseModelJson(await complete(interpretRequest({messages, verified: prior, now: clock}))), {messages, verified: prior, eventFacts}); }
 catch (error) {
  activity?.caught('interpret', error);
  understanding = {ok: false, scheduling: false, asksPrice: false, verified: prior, selection: null, availability: null, phoneCorrected: false, emailCorrected: false, diagnostics: {kind: 'interpretation-failed', summary: 'The conversation interpreter did not return usable JSON.'}, ambiguousContact: false};
 }
 if (understanding.ok) confirmOfferedSlot(understanding, prior);
 traceUnderstanding(activity, understanding);
 if (understanding.ok && understanding.availability?.intent === 'browse' && !understanding.selection) return answerAvailability({complete, draft, pricing, reviewComplete, messages, understanding, prior, clock, loadAvailability, wantsPrice, activity});
 const linked = await resolveContact({verified: understanding.verified, displayName: understanding.verified.name, replacePhone: understanding.phoneCorrected, replaceEmail: understanding.emailCorrected, previousPhone: prior.phone || '', previousEmail: prior.email || ''});
 const knownPhone = understanding.verified.phone || '';
 const knownEmail = understanding.verified.email || '';
 const scheduling = !!(understanding.scheduling || (understanding.ambiguousContact && (understanding.scheduling || prior.service || prior.preference)));
 if (!understanding.ok && !prior.service && !prior.preference) return forgetPassedDate(draftTurn(activity, linked.contact, understanding, 'The interpreter could not schedule this turn. No appointment request was attempted.'), clock);
 if (understanding.ok && !scheduling) return forgetPassedDate(draftTurn(activity, linked.contact, understanding, 'This turn was a quote or question. No appointment request was attempted.'), clock);
 if (!understanding.ok) {
  const action = {type: 'interpretation-failed', handoff: true, nextActor: 'lux', missing: [], offers: [], schedule: failedSchedule(understanding.diagnostics.summary)};
  traceBooking(activity, action, null);
  const reply = await safeReply(complete, messages, action, {knownPhone, knownEmail, appointmentId: ''});
  recordReplyFailure(action, reply);
  traceReply(activity, reply);
  return {useDraft: false, contact: linked.contact, verified: understanding.verified, schedule: action.schedule, result: resultOf(reply, action), diagnostics: action.schedule.diagnostics, scheduling: true};
 }
 const fields = {serviceKey: understanding.verified.serviceAmbiguous ? '' : understanding.verified.service, ambiguousService: !!understanding.verified.serviceAmbiguous, specialConfirmed: !!understanding.verified.specialConfirmed, preference: understanding.verified.preference, selection: understanding.selection, offers: understanding.verified.offers || [], reserve: !!understanding.reserve, knownPhone, knownEmail, phoneRefused: !!understanding.verified.phoneRefused, emailRefused: !!understanding.verified.emailRefused, ambiguousContact: !!understanding.ambiguousContact && (!knownPhone || !knownEmail), now: clock};
 let action = bookingAction({...fields, context: null});
 if (action.type === 'need-calendar') {
  const moment = bookingMoment(fields);
  let context = await readBookingCalendar(loadSchedule, {serviceKey: fields.serviceKey, purpose: action.purpose, start: moment.start, span: moment.span});
  action = applyCalendar(fields, context);
  if (!context?.error && moment.span === 'slot' && (action.type === 'no-opening' || (action.type === 'offer' && !action.exact))) {
   context = await readBookingCalendar(loadSchedule, {serviceKey: fields.serviceKey, purpose: action.purpose, start: moment.start, span: 'horizon'});
   action = applyCalendar(fields, context);
  }
 }
 if (understanding.ambiguousContact && action.type === 'need-contact' && action.schedule) {
  const detail = `${understanding.diagnostics.summary} No appointment has been booked.`;
  action.schedule.detail = detail;
  action.schedule.diagnostics = {kind: 'ambiguous-information', summary: detail};
 }
 if (linked.noted && action.schedule) action.schedule.identityConflict = {reason: linked.noted.reason || '', phoneContactId: linked.noted.phoneContactId || '', emailContactId: linked.noted.emailContactId || '', otherContactId: linked.noted.otherId || ''};
 if (action.type === 'commit') {
  const committed = await commit({...action.commit, mismatches: action.schedule?.mismatches || []});
  action = settle(action, committed);
  if (committed?.status === 'unavailable') {
   const wider = await readBookingCalendar(loadSchedule, {serviceKey: fields.serviceKey, purpose: action.purpose, start: action.commit?.start || '', span: 'horizon'});
   if (wider.error) action = applyCalendar(fields, wider);
   else {
    const again = bookingAction({...fields, reserve: false, context: wider});
    if (again.type !== 'commit') action = again;
   }
  }
 }
 if (action.type !== 'commit' && action.offers?.length) understanding.verified.offers = action.offers;
 traceBooking(activity, action, action.schedule?.commitResult || null);
 if (action.serviceKey) understanding.verified.service = action.serviceKey;
 const priceDraft = understanding.asksPrice || wantsPrice ? await approvedPrice(draft, {messages, pricing, complete, reviewComplete}) : '';
 const bookedAt = action.schedule?.appointment?.start;
 const reply = await safeReply(complete, messages, action, {knownPhone, knownEmail, phoneRefused: understanding.verified.phoneRefused, emailRefused: understanding.verified.emailRefused, priceDraft, appointmentId: action.appointmentId || '', purpose: action.purposeLabel || '', when: bookedAt ? formatWhen(bookedAt) : ''});
 recordReplyFailure(action, reply);
 traceReply(activity, reply);
 forgetPassedDate({verified: understanding.verified}, clock);
 return {useDraft: false, contact: linked.contact, verified: understanding.verified, schedule: action.schedule, result: resultOf(reply, action), diagnostics: action.schedule?.diagnostics || understanding.diagnostics, scheduling: true};
}
function forgetPassedDate(result, clock) {
 const verified = result?.verified;
 if (!verified) return result;
 const offerPast = (verified.offers || []).some(offer => offer?.start && dateHasPassed(parts(new Date(offer.start)).date, clock));
 if (dateHasPassed(verified.preference?.date, clock) || offerPast) {
  verified.preference = null;
  verified.offers = [];
 }
 return result;
}
function bookingMoment(fields) {
 const offers = fields.offers || [];
 const selection = fields.selection;
 let selected = null;
 if (selection?.accept && offers.length) {
  if (Number.isInteger(selection.index) && offers[selection.index]) selected = offers[selection.index];
  else if (selection.minutes != null) selected = offers.find(offer => offer.minutes === selection.minutes) || (offers.length === 1 ? offers[0] : null);
  else if (offers.length === 1) selected = offers[0];
 }
 if (selected?.start) return {start: selected.start, span: 'slot'};
 const preference = fields.preference;
 if (preference?.date && Number.isInteger(preference.minutes)) {
  const [year, month, day] = preference.date.split('-').map(Number);
  return {start: zonedTimeToUtc(year, month, day, Math.floor(preference.minutes / 60), preference.minutes % 60).toISOString(), span: 'slot'};
 }
 if (preference?.date) {
  const [year, month, day] = preference.date.split('-').map(Number);
  return {start: zonedTimeToUtc(year, month, day, 12, 0).toISOString(), span: 'day'};
 }
 return {start: '', span: 'horizon'};
}
async function readBookingCalendar(loadSchedule, request) {
 try { return await loadSchedule(request); }
 catch (error) { return {error: error instanceof Error ? error.message : 'Calendar read failed', checks: []}; }
}
function applyCalendar(fields, context) {
 const action = bookingAction({...fields, context});
 if (action.schedule) {
  action.schedule.configuration = context?.staffChanges || [];
  action.schedule.mismatches = context?.mismatches || [];
  action.schedule.checks = context?.checks || [];
 }
 return action;
}
function samePreference(left, right) {
 return (left?.date || '') === (right?.date || '') && (left?.minutes ?? null) === (right?.minutes ?? null);
}
function confirmOfferedSlot(understanding, prior) {
 const offers = understanding.verified.offers || [];
 const preferenceChanged = !samePreference(prior.preference, understanding.verified.preference);
 const contactChanged = understanding.phoneCorrected || understanding.emailCorrected || (prior.phone || '') !== (understanding.verified.phone || '') || (prior.email || '') !== (understanding.verified.email || '');
 const askedToBook = understanding.availability?.intent === 'book' || understanding.selection?.accept === true;
 const confirming = !preferenceChanged && !contactChanged && (askedToBook || (understanding.scheduling && understanding.availability?.intent !== 'browse' && !understanding.asksPrice && offers.length === 1));
 if (!confirming) return;
 understanding.reserve = true;
 if (understanding.selection || !offers.length) return;
 understanding.selection = offers.length === 1
  ? {accept: true, index: 0, minutes: Number.isInteger(offers[0].minutes) ? offers[0].minutes : null}
  : {accept: true, index: null, minutes: null};
 understanding.scheduling = true;
}
function windowText(windows) {
 return (windows || []).map(item => item.date).filter(Boolean).join(', ') || 'that window';
}
function availabilitySchedule(result, detail) {
 return {needed: true, booked: false, phase: 'browsing', detail, diagnostics: {kind: result.kind || 'availability', summary: detail}, missing: [], declined: {phone: false, email: false}, appointment: null, notification: notice, availability: {queried: !!result.queried, kind: result.kind || '', clarification: result.clarification || '', error: result.error || '', note: result.note || '', searched: result.searched || [], openings: (result.openings || []).map(item => ({label: item.label, start: item.start, minutes: item.minutes})), more: !!result.more, partial: !!result.partial, calls: result.calls || [], exception: result.exception || '', timezone: result.timezone || 'America/New_York', at: result.at || ''}};
}
async function answerAvailability({complete, draft, pricing, reviewComplete, messages, understanding, prior, clock, loadAvailability, wantsPrice, activity}) {
 if (typeof loadAvailability !== 'function') throw Error('Availability lookup is not configured');
 let result;
 try { result = await loadAvailability({query: understanding.availability, saved: prior.availabilityCache || null, savedService: understanding.verified.service || prior.service || '', now: clock}); }
 catch (error) { result = {ok: false, queried: true, kind: 'api-error', error: error instanceof Error ? error.message : 'Calendar read failed', openings: [], calls: [], searched: [], timezone: 'America/New_York', at: new Date().toISOString()}; }
 if (result.query?.service) understanding.verified.service = result.query.service;
 if (result.query && (result.all || result.fromCache)) understanding.verified.availabilityCache = {query: result.query, openings: result.all || [], shown: result.shown || 0, partial: !!result.partial, exception: result.exception || '', lookup: result.lookup || null};
 if (result.openings?.length) understanding.verified.offers = result.openings.map(item => ({start: item.start, end: item.end, label: item.label, date: item.date, minutes: item.minutes}));
 const type = result.kind === 'clarify' ? 'availability-clarify' : result.kind === 'api-error' ? 'availability-error' : result.kind === 'empty' ? 'availability-empty' : 'availability';
 const service = SERVICES[result.query?.service];
 const detail = result.clarification || result.error || (result.openings?.length ? `Open times: ${result.openings.map(item => item.label).join('; ')}.` : `Nothing is open in ${windowText(result.searched)}.`);
 const action = {type, handoff: false, nextActor: 'customer', offers: result.openings || [], missing: [], serviceName: service?.name || '', purposeLabel: result.query?.purpose === 'consultation' ? 'consultation' : 'drop-off', schedule: availabilitySchedule(result, detail)};
 traceBooking(activity, action, null);
 activity?.step({name: 'Availability', kind: 'availability', outcome: result.kind === 'api-error' ? 'failed' : result.queried ? 'read' : 'not-attempted', booking: 'not-attempted', transport: result.queried ? 'live' : 'none', httpStatus: null, durationMs: 0, result: result.lookup?.outcomeText || result.kind || '', reason: result.clarification || '', error: result.error || '', request: {service: result.query?.service || '', purpose: result.query?.purpose || '', windows: (result.searched || []).slice(0, 4), ...(result.lookup ? {lookup: result.lookup} : {})}});
 const priceDraft = understanding.asksPrice || wantsPrice ? await approvedPrice(draft, {messages, pricing, complete, reviewComplete}) : '';
 const reply = await safeReply(complete, messages, action, {knownPhone: understanding.verified.phone || '', knownEmail: understanding.verified.email || '', priceDraft, appointmentId: ''});
 recordReplyFailure(action, reply);
 traceReply(activity, reply);
 return {useDraft: false, availabilityOnly: true, contact: null, verified: understanding.verified, schedule: action.schedule, result: resultOf(reply, action), diagnostics: action.schedule.diagnostics, scheduling: false};
}
function recordReplyFailure(action, reply) {
 if (!reply?.failure || !action?.schedule) return;
 action.schedule.replyFailure = {kind: reply.failure.kind, summary: reply.failure.summary};
}
function traceUnderstanding(activity, understanding) {
 if (!activity) return;
 const verified = understanding?.verified || {};
 const preference = verified.preference || {};
 activity.understand({ok: !!understanding?.ok, intent: understanding?.availability?.intent || (understanding?.scheduling ? 'schedule' : 'none'), service: verified.service || '', date: preference.date || '', minutes: Number.isInteger(preference.minutes) ? preference.minutes : null, phonePresent: !!verified.phone, emailPresent: !!verified.email, selection: !!understanding?.selection?.accept, reserve: !!understanding?.reserve});
}
function traceReply(activity, reply) {
 activity?.reply({source: reply?.source || 'model', trigger: reply?.trigger || ''});
 activity?.step({name: 'Customer reply', kind: 'reply', outcome: reply?.source === 'fallback' ? 'fallback' : 'model', booking: 'not-attempted', transport: 'none', result: reply?.source === 'fallback' ? 'Fallback reply' : reply?.source === 'rewrite' ? 'Model rewrite' : reply?.source === 'draft' ? 'Pricing draft' : 'Model reply', reason: reply?.trigger || '', request: {}});
}
function draftTurn(activity, contact, understanding, reason) {
 traceBooking(activity, {type: 'draft', schedule: {detail: reason}}, null);
 activity?.reply({source: 'draft', trigger: reason});
 activity?.step({name: 'Customer reply', kind: 'reply', outcome: 'model', booking: 'not-attempted', transport: 'none', result: 'Pricing draft', reason, request: {}});
 return {useDraft: true, contact, verified: understanding.verified, diagnostics: understanding.diagnostics, scheduling: false};
}
function traceBooking(activity, action, explicit) {
 if (!activity) return;
 const result = explicit || action?.schedule?.commitResult || null;
 if (!result) {
  activity.step({name: 'Booking', kind: 'booking', outcome: 'not-attempted', booking: 'not-attempted', transport: 'none', freshRequest: false, result: 'Stopped before an appointment request', reason: `${action?.type || 'stop'}: ${action?.schedule?.detail || 'No appointment request was attempted.'}`, request: {service: action?.serviceKey || '', start: action?.commit?.start || ''}});
  return;
 }
 if (result.status === 'awaiting-approval') {
  activity.step({name: 'Booking', kind: 'booking', outcome: 'awaiting-approval', booking: 'not-attempted', transport: 'none', freshRequest: false, result: 'Awaiting approval. No appointment was created.', reason: 'The slot was checked. Chat text cannot authorize the write.', request: {service: result.serviceKey || action?.serviceKey || '', purpose: result.purpose || '', start: result.start || '', calendarId: result.preview?.calendarId || result.calendarId || ''}});
  return;
 }
 if (result.status === 'uncertain') {
  activity.step({name: 'Booking', kind: 'booking', outcome: 'uncertain', booking: 'uncertain', transport: 'live', freshRequest: false, result: 'Uncertain. Reconcile before another appointment request.', reason: result.reason || result.error || '', error: result.error || result.reason || '', request: {service: result.serviceKey || '', purpose: result.purpose || '', start: result.start || '', appointmentId: result.heldId || result.appointmentId || ''}});
  return;
 }
 const prior = result.priorStatus || result.status;
 const stopped = !result.duplicate && ['unavailable', 'busy', 'rejected'].includes(prior);
 if (stopped) {
  activity.step({name: 'Booking', kind: 'booking', outcome: result.status === 'rejected' ? 'blocked' : 'not-attempted', booking: 'not-attempted', transport: 'none', freshRequest: false, result: 'Stopped before an appointment request', reason: result.reason || result.error || result.status, error: result.error || '', request: {service: result.serviceKey || action?.serviceKey || '', start: result.start || action?.commit?.start || ''}});
  return;
 }
 const synthetic = /^simappt[a-f0-9]{16}$/.test(String(result.appointmentId || ''));
 const blocked = /write blocked|blocked for this test/i.test(String(result.error || result.reason || ''));
 const created = result.status === 'created' && !!result.appointmentId;
 const booking = blocked ? 'blocked' : created ? (synthetic ? 'simulated' : 'created') : 'failed';
 const notSent = result.attempted === false;
 activity.step({name: 'Booking', kind: 'booking', outcome: result.verified ? 'verified' : result.duplicate ? 'not-attempted' : booking, booking, transport: synthetic || booking === 'simulated' ? 'simulated' : created ? 'live' : 'none', freshRequest: !result.duplicate && !notSent, repeatedStored: !!result.duplicate, result: result.verified ? `Verified in GoHighLevel. Appointment ${result.appointmentId}.` : result.duplicate ? `No new appointment request. A stored ${booking === 'simulated' ? 'simulated success' : booking === 'created' ? 'booking' : 'result'} was reused.` : notSent ? 'Appointment creation was not attempted.' : booking === 'simulated' ? `Simulated successfully. Appointment ${result.appointmentId} was stored for this test. No GoHighLevel appointment was created.` : booking === 'created' ? `GoHighLevel returned appointment ${result.appointmentId}. Read-back is separate from this response.` : booking === 'blocked' ? 'Blocked. No appointment was created.' : 'Failed. No appointment was booked.', reason: result.duplicate ? `Stored status: ${result.status || 'created'}` : (result.error || result.reason || ''), error: result.error || result.reason || '', request: {service: result.serviceKey || action?.serviceKey || '', start: result.start || action?.commit?.start || '', purpose: result.purpose || action?.purpose || '', appointmentId: result.appointmentId || '', checks: result.checks || action?.schedule?.checks || []}});
}
