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
async function safeReply(complete, messages, action, extra) {
 const booking = toolResult(action, extra);
 let reply = '';
 try { reply = String(parseModelJson(await complete(replyRequest({messages, booking, priceDraft: extra.priceDraft || ''}))).reply || ''); }
 catch { reply = ''; }
 let problem = replyGuard(reply, {appointmentId: extra.appointmentId || ''});
 if (problem) {
  try { reply = String(parseModelJson(await complete([...replyRequest({messages, booking, priceDraft: extra.priceDraft || ''}), {role: 'assistant', content: reply || '(empty)'}, {role: 'user', content: `Rewrite the customer reply. ${problem} appointmentId is ${extra.appointmentId || 'absent'}.`}])).reply || ''); }
  catch { reply = ''; }
  problem = replyGuard(reply, {appointmentId: extra.appointmentId || ''});
 }
 if (!problem) return {reply, handoff: !!action.handoff, nextActor: action.nextActor || 'customer', handoffReason: action.schedule?.diagnostics?.summary || ''};
 if (extra.appointmentId) return {reply: `Your ${extra.purpose || 'appointment'} is booked as appointment ${extra.appointmentId}. That is the reserved time, not a promise the work will be finished that day. This Yelp chat is the confirmation.`, handoff: !!action.handoff, nextActor: 'lux', handoffReason: action.schedule?.diagnostics?.summary || ''};
 return {reply: 'I can’t confirm that appointment yet. A person at the shop will check the calendar.', handoff: true, nextActor: 'lux', handoffReason: problem};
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
 return {useDraft: false, contact: linked.contact, verified: understanding.verified, schedule: action.schedule, result: resultOf(reply, action), diagnostics: action.schedule?.diagnostics || understanding.diagnostics, scheduling: true};
}
