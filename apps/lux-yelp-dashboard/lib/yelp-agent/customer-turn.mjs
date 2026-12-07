import {bookingAction, bookingResult} from '../scheduling.mjs';
import {applyUnderstanding, emptyVerified, interpretRequest, parseModelJson, replyGuard, replyRequest, toolResult} from '../conversation-understanding.mjs';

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
 if (extra.appointmentId) return `Your ${extra.purpose || 'appointment'} is booked as appointment ${extra.appointmentId}. That is the reserved time, not a promise the work will be finished that day. This Yelp chat is the confirmation.`;
 if (action.type === 'need-time') return `What day and time works for the ${action.purposeLabel || 'visit'}?`;
 if (action.type === 'need-contact') {
  const missing = action.missing || [];
  if (missing.includes('phone') && missing.includes('email')) return "What's the best phone number and email for the appointment?";
  if (missing.includes('phone')) return "What's the best phone number for the appointment?";
  return "What's the best email for the appointment?";
 }
 if (action.type === 'need-service') return 'Which service should I schedule: window tint, ceramic coating, detailing, ECU tuning, PPF, or vinyl?';
 if (action.type === 'confirm-special') return 'Do you want the $199 tint special, or regular window tint?';
 if (action.type === 'clarify-service') return 'Which service should I schedule?';
 if (action.type === 'clarify-offer' && action.offers?.length) return `Which of these times should I use: ${action.offers.map(offer => offer.label).join('; ')}?`;
 if (action.type === 'offer' && action.offers?.length) {
  const times = action.offers.map(offer => offer.label).join('; ');
  return action.exact ? `${times} is open for a ${action.serviceName} ${action.purposeLabel}. Should I book that?` : `That time isn't open. I can do ${times}. Which works?`;
 }
 if (action.type === 'contact-conflict') return "That phone and email are on two different customer records, so I didn't combine them. Which record should I use?";
 if (action.type === 'calendar-unavailable') return "I can't read the shop calendar right now, so I have not offered a time.";
 return '';
}
async function safeReply(complete, messages, action, extra) {
 const booking = toolResult(action, extra);
 const request = replyRequest({messages, booking, priceDraft: extra.priceDraft || ''});
 let reply = '';
 let failure = null;
 try { reply = await readReply(complete, request); }
 catch (error) { failure = classifyReplyFailure(error); }
 if (!failure) {
  const problem = replyGuard(reply, {appointmentId: extra.appointmentId || ''});
  if (problem) failure = {kind: 'reply-guard', summary: problem};
 }
 if (failure && failure.kind !== 'timeout') {
  try {
   const rewritten = await readReply(complete, [...request, {role: 'assistant', content: reply || '(empty)'}, {role: 'user', content: `Rewrite the customer reply as one JSON object. ${failure.summary} appointmentId is ${extra.appointmentId || 'absent'}.`}]);
   const problem = replyGuard(rewritten, {appointmentId: extra.appointmentId || ''});
   if (!problem) return {reply: rewritten, failure: null, handoff: !!action.handoff, nextActor: action.nextActor || 'customer', handoffReason: action.schedule?.diagnostics?.summary || ''};
   reply = rewritten;
   failure = {kind: 'reply-guard', summary: problem};
  } catch (error) {
   const next = classifyReplyFailure(error);
   if (failure.kind !== 'api-rejection') failure = next;
  }
 }
 if (!failure) return {reply, handoff: !!action.handoff, nextActor: action.nextActor || 'customer', handoffReason: action.schedule?.diagnostics?.summary || ''};
 const grounded = continuation(action, extra);
 if (grounded) return {reply: grounded, failure, handoff: !!action.handoff, nextActor: action.nextActor || 'customer', handoffReason: failure.summary};
 return {reply: 'I don’t have that appointment confirmed.', failure, handoff: true, nextActor: 'lux', handoffReason: failure.summary};
}
function settle(action, result) {
 const normalized = result?.status === 'busy' ? {...result, status: 'uncertain', reason: result.reason || 'Another booking for this calendar is already in progress.'} : (result || {});
 if (normalized.status === 'unavailable' || normalized.status === 'rejected') {
  const detail = `${normalized.reason || 'That time is not available.'} No appointment has been booked.`;
  return {...action, type: 'unavailable', appointmentId: '', handoff: false, nextActor: 'customer', schedule: {...action.schedule, needed: true, booked: false, phase: 'offering', detail, diagnostics: {kind: 'unavailable', summary: detail}, appointment: null}};
 }
 const settled = bookingResult({memory: {}, schedule: action.schedule, commit: action.commit}, normalized);
 const kind = normalized.status === 'created' && normalized.appointmentId ? 'booked' : 'ghl-error';
 return {...action, type: settled.schedule?.phase || 'failed', appointmentId: normalized.appointmentId || '', handoff: settled.handoff, nextActor: settled.nextActor, offers: settled.schedule?.booked ? [] : action.offers, schedule: {...settled.schedule, diagnostics: {kind, summary: settled.schedule?.detail || normalized.reason || ''}}};
}

export async function handleCustomerTurn({complete, draft, pricing, reviewComplete, messages, verified, now, eventFacts, resolveContact, loadSchedule, commit, wantsPrice = false}) {
 const clock = now instanceof Date ? now : new Date(now);
 const prior = verified || emptyVerified();
 let understanding;
 try { understanding = applyUnderstanding(parseModelJson(await complete(interpretRequest({messages, verified: prior, now: clock}))), {messages, verified: prior, eventFacts}); }
 catch { understanding = {ok: false, scheduling: false, asksPrice: false, verified: prior, selection: null, phoneCorrected: false, emailCorrected: false, diagnostics: {kind: 'interpretation-failed', summary: 'The conversation interpreter did not return usable JSON.'}, ambiguousContact: false}; }
 const linked = await resolveContact({verified: understanding.verified, displayName: understanding.verified.name, replacePhone: understanding.phoneCorrected, replaceEmail: understanding.emailCorrected, previousPhone: prior.phone || '', previousEmail: prior.email || ''});
 const conflict = linked.conflict ? {summary: `${linked.conflict.reason} Nothing was merged. No appointment has been booked.`, ...linked.conflict} : null;
 const knownPhone = understanding.verified.phone || '';
 const knownEmail = understanding.verified.email || '';
 const scheduling = !!(understanding.scheduling || conflict || (understanding.ambiguousContact && (understanding.scheduling || prior.service || prior.preference)));
 if (!understanding.ok && !prior.service && !prior.preference && !conflict) return {useDraft: true, contact: linked.contact, verified: understanding.verified, diagnostics: understanding.diagnostics, scheduling: false};
 if (understanding.ok && !scheduling) return {useDraft: true, contact: linked.contact, verified: understanding.verified, diagnostics: understanding.diagnostics, scheduling: false};
 if (!understanding.ok) {
  const action = {type: 'interpretation-failed', handoff: true, nextActor: 'lux', missing: [], offers: [], schedule: failedSchedule(understanding.diagnostics.summary)};
  const reply = await safeReply(complete, messages, action, {knownPhone, knownEmail, appointmentId: ''});
  recordReplyFailure(action, reply);
  return {useDraft: false, contact: linked.contact, verified: understanding.verified, schedule: action.schedule, result: resultOf(reply, action), diagnostics: action.schedule.diagnostics, scheduling: true};
 }
 const fields = {serviceKey: understanding.verified.serviceAmbiguous ? '' : understanding.verified.service, ambiguousService: !!understanding.verified.serviceAmbiguous, specialConfirmed: !!understanding.verified.specialConfirmed, preference: understanding.verified.preference, selection: understanding.selection, offers: understanding.verified.offers || [], knownPhone, knownEmail, phoneRefused: !!understanding.verified.phoneRefused, emailRefused: !!understanding.verified.emailRefused, ambiguousContact: !!understanding.ambiguousContact && (!knownPhone || !knownEmail), now: clock};
 let action = bookingAction({...fields, contactConflict: conflict, context: null});
 if (action.type === 'need-calendar') {
  let context;
  try { context = await loadSchedule(); }
  catch (error) { context = {error: error instanceof Error ? error.message : 'Calendar read failed'}; }
  action = bookingAction({...fields, contactConflict: conflict, context});
  if (action.schedule) {
   action.schedule.configuration = context?.staffChanges || [];
   action.schedule.mismatches = context?.mismatches || [];
  }
 }
 if (understanding.ambiguousContact && action.type === 'need-contact' && action.schedule) {
  const detail = `${understanding.diagnostics.summary} No appointment has been booked.`;
  action.schedule.detail = detail;
  action.schedule.diagnostics = {kind: 'ambiguous-information', summary: detail};
 }
 if (conflict && action.schedule) action.schedule.diagnostics = {...action.schedule.diagnostics, kind: 'contact-conflict', phoneContactId: conflict.phoneContactId || '', emailContactId: conflict.emailContactId || '', otherContactId: conflict.otherId || ''};
 if (action.type === 'commit') action = settle(action, await commit({...action.commit, mismatches: action.schedule?.mismatches || []}));
 else if (action.offers?.length) understanding.verified.offers = action.offers;
 if (action.serviceKey) understanding.verified.service = action.serviceKey;
 const priceDraft = understanding.asksPrice || wantsPrice ? await approvedPrice(draft, {messages, pricing, complete, reviewComplete}) : '';
 const reply = await safeReply(complete, messages, action, {knownPhone, knownEmail, phoneRefused: understanding.verified.phoneRefused, emailRefused: understanding.verified.emailRefused, priceDraft, appointmentId: action.appointmentId || '', purpose: action.purposeLabel || ''});
 recordReplyFailure(action, reply);
 return {useDraft: false, contact: linked.contact, verified: understanding.verified, schedule: action.schedule, result: resultOf(reply, action), diagnostics: action.schedule?.diagnostics || understanding.diagnostics, scheduling: true};
}
function recordReplyFailure(action, reply) {
 if (!reply?.failure || !action?.schedule) return;
 action.schedule.diagnostics = {kind: reply.failure.kind, summary: reply.failure.summary};
 action.schedule.detail = [action.schedule.detail, reply.failure.summary].filter(Boolean).join(' ');
}
