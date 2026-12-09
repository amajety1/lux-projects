import {BUSINESS, DUMMY, hash} from './yelp-reply-policy.mjs';
import {deliveryText} from './yelp-agent/attention-gate.mjs';

const SIX_HOURS = 6 * 60 * 60 * 1000;
const CLAIM_WINDOW = 5 * 60 * 1000;
const SENDING_GRACE = 10 * 60 * 1000;
const UNCERTAIN_GRACE = 15 * 60 * 1000;
const ZONE = 'America/New_York';
const ACK = /\b(?:let me check|i['’]?ll check|we['’]?ll check|let me look|i['’]?ll look|we['’]?ll look|get back to you|check (?:that|on that|our schedule|availability|the schedule|with)|i['’]?ll confirm|we['’]?ll confirm)\b/i;

export function nyParts(date) {
 const parts = new Intl.DateTimeFormat('en-US', {timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'}).formatToParts(date);
 const get = type => Number(parts.find(part => part.type === type).value);
 let hour = get('hour');
 if (hour === 24) hour = 0;
 return {year: get('year'), month: get('month'), day: get('day'), hour, minute: get('minute'), second: get('second')};
}

function offsetMs(utcMs) {
 const parts = nyParts(new Date(utcMs));
 return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - utcMs;
}

export function zonedToUtc(year, month, day, hour, minute, second = 0) {
 let utc = Date.UTC(year, month - 1, day, hour, minute, second);
 for (let i = 0; i < 4; i++) {
  const next = Date.UTC(year, month - 1, day, hour, minute, second) - offsetMs(utc);
  if (next === utc) break;
  utc = next;
 }
 return utc;
}

function addCivilDays(year, month, day, days) {
 const date = new Date(Date.UTC(year, month - 1, day + days));
 return {year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate()};
}

export function inSendWindow(instant) {
 const date = instant instanceof Date ? instant : new Date(instant);
 if (!Number.isFinite(date.getTime())) return false;
 const {hour} = nyParts(date);
 return hour >= 9 && hour < 20;
}

export function nextTenAm(instant) {
 const date = instant instanceof Date ? instant : new Date(instant);
 const parts = nyParts(date);
 const civil = parts.hour < 10 ? parts : addCivilDays(parts.year, parts.month, parts.day, 1);
 return new Date(zonedToUtc(civil.year, civil.month, civil.day, 10, 0, 0)).toISOString();
}

export function freshConfirmation(confirmedAt, receivedAt, maxLagMs = 2 * 60 * 60 * 1000) {
 const sent = Date.parse(confirmedAt || '');
 const received = Date.parse(receivedAt || '');
 if (!Number.isFinite(sent)) return Number.isFinite(received) ? new Date(received).toISOString() : '';
 if (Number.isFinite(received) && received - sent > maxLagMs) return '';
 return new Date(sent).toISOString();
}

export function followUpDue(confirmedAt) {
 const start = Date.parse(confirmedAt);
 if (!Number.isFinite(start)) throw new Error('Invalid confirmation time');
 const deadline = new Date(start + SIX_HOURS);
 if (inSendWindow(deadline)) return deadline.toISOString();
 return nextTenAm(deadline);
}

export function nextPermittedSend(now) {
 const instant = new Date(now);
 if (inSendWindow(instant)) return instant.toISOString();
 return nextTenAm(instant);
}

export function isClosedConversation(thread) {
 if (!thread) return false;
 if (thread.status === 'Opted out') return true;
 return (thread.messages || []).some(message => message.role === 'user' && /^Automatic message:\s*[\s\S]*is no longer pursuing this job\.?\s*$/.test(message.content || ''));
}

export function obligationFor({obligation, nextActor, handoff, text, sourceKind} = {}) {
 if (sourceKind === 'follow-up') return {obligation: 'lux', reason: 'follow-up-reply'};
 if (obligation === 'lux' || obligation === 'customer') return {obligation, reason: obligation === 'lux' ? 'lux-owes-action' : 'waiting-on-customer'};
 if (nextActor === 'lux' || handoff === true || ACK.test(String(text || ''))) return {obligation: 'lux', reason: handoff === true && nextActor !== 'lux' && !ACK.test(String(text || '')) ? 'internal-follow-up' : 'lux-owes-action'};
 return {obligation: 'customer', reason: 'waiting-on-customer'};
}

export function planFollowUp(input) {
 const decision = obligationFor(input);
 if (input.enabled === false) return {status: 'cancelled', cancelReason: 'before-rollout', obligation: decision.obligation, dueAt: null};
 if (input.sourceKind === 'follow-up') return {status: 'cancelled', cancelReason: 'follow-up-reply', obligation: 'lux', dueAt: null};
 if (input.paused) return {status: 'cancelled', cancelReason: 'paused', obligation: decision.obligation, dueAt: null};
 if (input.stopped || input.closed) return {status: 'cancelled', cancelReason: 'closed', obligation: decision.obligation, dueAt: null};
 if (decision.obligation === 'lux') return {status: 'cancelled', cancelReason: decision.reason === 'internal-follow-up' ? 'internal-follow-up' : 'lux-owes-action', obligation: 'lux', dueAt: null};
 return {status: 'scheduled', cancelReason: '', obligation: 'customer', dueAt: followUpDue(input.confirmedAt)};
}

export function buildFollowUpRecord(input) {
 const plan = planFollowUp(input);
 const sourceId = String(input.sourceId || '');
 return {
  id: 'follow-up:' + hash(input.leadId + '\n' + sourceId),
  leadId: input.leadId,
  conversationId: 'yelp:' + input.leadId,
  contactId: input.contactId || '',
  sourceId,
  sourceKind: input.sourceKind,
  sourceSentAt: input.confirmedAt,
  obligation: plan.obligation,
  status: plan.status,
  dueAt: plan.dueAt,
  cancelReason: plan.cancelReason,
  created: input.now || input.confirmedAt,
  updated: input.now || input.confirmedAt,
  text: '',
  error: '',
  attempts: 0,
 };
}

function stamp(message) {
 const value = message?.at || message?.sentAt || message?.receivedAt || '';
 const time = Date.parse(value);
 return Number.isFinite(time) ? time : NaN;
}

export function customerResponded(messages, confirmedAt) {
 const start = Date.parse(confirmedAt);
 return (messages || []).some(message => message.role === 'user' && stamp(message) > start);
}

export function newerLuxMessage(messages, confirmedAt) {
 const start = Date.parse(confirmedAt);
 return (messages || []).some(message => message.role === 'assistant' && stamp(message) > start);
}

export function liveBlock(record, ctx) {
 if (ctx.paused) return 'paused';
 if (ctx.stopped || ctx.closed) return 'closed';
 if (record.obligation === 'lux') return 'lux-owes-action';
 if (customerResponded(ctx.messages, record.sourceSentAt)) return 'customer-replied';
 if (newerLuxMessage(ctx.messages, record.sourceSentAt)) return 'superseded';
 return '';
}

function amounts(text) {
 return [...String(text || '').matchAll(/\$\s*(\d[\d,]*(?:\.\d+)?)/g)].map(match => match[1].replace(/,/g, ''));
}
export function acceptableFollowUp(text, messages) {
 const reply = String(text || '').trim();
 if (reply.length < 2 || reply.length > 400) return '';
 if (/[—–]/.test(reply)) return '';
 if (/\bdiscount\b|\bpercent off\b|\b% off\b/i.test(reply)) return '';
 if (/\b(?:available|availability|appointment|reserved|booked)\b/i.test(reply)) return '';
 if (/\b(?:today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b[^.]{0,40}\b(?:at|@)\s*\d/i.test(reply)) return '';
 if (/\b(?:we(?:'|’)ll call|i(?:'|’)ll call)\b/i.test(reply)) return '';
 const known = new Set((messages || []).flatMap(message => amounts(typeof message === 'string' ? message : message?.content)));
 if (amounts(reply).some(amount => !known.has(amount))) return '';
 return reply;
}

export function parseFollowUp(raw, messages) {
 const text = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
 const parsed = JSON.parse(text);
 return acceptableFollowUp(parsed?.reply, messages);
}

export function followUpRequest(messages) {
 const conversation = (messages || []).filter(message => message && (message.role === 'user' || message.role === 'assistant') && typeof message.content === 'string').slice(-12).map(message => ({role: message.role, content: message.content.slice(0, 1500)}));
 return [
  {role: 'system', content: 'You write one short Lux Garage text. Lux already replied and the customer has not answered. Stay on the decision in that latest Lux message. Remind them of that offer in one casual sentence and ask if it still works. Do not ask about a different detail, such as shade, film, windows, a day, or a visit, before they answer. Do not assume they agreed. Do not repeat the vehicle. Do not use an em dash or a canned opener. Do not add a price, discount, or time that is not already in the conversation. Do not say this message is automatic. Say we, not I. Return JSON only: {"reply": string}'},
  {role: 'user', content: JSON.stringify({conversation})},
 ];
}

function age(record, now) {
 return Date.parse(now) - Date.parse(record.updated || record.created || 0);
}

export function findEcho(record, messages) {
 if (!record?.text) return null;
 const start = Date.parse(record.updated || record.created || 0) - 10 * 60 * 1000;
 return (messages || []).find(message => message.role === 'assistant' && deliveryText(message.content) === deliveryText(record.text) && stamp(message) >= start) || null;
}

export function classify(record, ctx, now) {
 if (!record || record.status === 'sent' || record.status === 'cancelled' || record.status === 'failed') return {action: 'skip'};
 const echo = ctx.echo || findEcho(record, ctx.messages);
 if (echo && ['queued', 'sending', 'uncertain'].includes(record.status)) return {action: 'reconcile-sent', echoAt: typeof echo === 'object' ? (echo.at || echo.sentAt || echo.receivedAt || now) : (ctx.echoAt || now)};
 if (record.status === 'uncertain') {
  if (age(record, now) >= UNCERTAIN_GRACE) return {action: 'fail', error: 'Delivery was not confirmed. It was not sent again.'};
  return {action: 'wait'};
 }
 if (record.status === 'sending') {
  if (age(record, now) >= SENDING_GRACE) return {action: 'mark-uncertain'};
  return {action: 'wait'};
 }
 if (record.status === 'queued') {
  const reason = liveBlock(record, ctx);
  if (reason) return {action: 'cancel', reason};
  if (age(record, now) > CLAIM_WINDOW) return {action: 'mark-uncertain'};
  return {action: 'wait'};
 }
 if (record.status !== 'scheduled') return {action: 'skip'};
 const reason = liveBlock(record, ctx);
 if (reason) return {action: 'cancel', reason};
 if (Date.parse(record.dueAt) > Date.parse(now)) return {action: 'wait'};
 if (!inSendWindow(now)) return {action: 'defer', dueAt: nextPermittedSend(now)};
 return {action: 'send'};
}

export function decideClaim(record, ctx, now) {
 if (record.status === 'sent') return {action: 'duplicate'};
 if (record.status !== 'queued') return {action: 'reject', error: 'Follow-up is not waiting to send.'};
 if (age(record, now) > CLAIM_WINDOW) return {action: 'reject', error: 'Follow-up claim expired.'};
 const reason = liveBlock(record, ctx);
 if (reason) return {action: 'cancel', reason};
 if (!inSendWindow(now)) return {action: 'defer', dueAt: nextPermittedSend(now)};
 return {action: 'release'};
}

export function receiptAllowed(record, body) {
 return !!record && ['sending', 'uncertain', 'failed'].includes(record.status) && body?.businessId === BUSINESS && body?.leadId === record.leadId && body?.replyHash === record.replyHash && (body?.yelpSuccess === true || body?.yelpSuccess === 'true');
}

export function publicFollowUp(record) {
 if (!record) return null;
 return {id: record.id, conversationId: record.conversationId, status: record.status, dueAt: record.dueAt || null, sentAt: record.sentAt || null, updated: record.updated, error: record.error || '', cancelReason: record.cancelReason || '', obligation: record.obligation || ''};
}

export function staleScheduleIds(records) {
 const newest = new Map();
 for (const record of records || []) {
  if (record?.status !== 'scheduled') continue;
  const prev = newest.get(record.leadId);
  const created = String(record.created || '');
  if (!prev || created > prev.created || (created === prev.created && String(record.id) > prev.id)) newest.set(record.leadId, {id: record.id, created});
 }
 return (records || []).filter(record => record?.status === 'scheduled' && newest.get(record.leadId)?.id !== record.id).map(record => record.id);
}

export async function pumpFollowUps({list, loadContext, cas, complete, deliver, now, mode = 'live', limit = 5, token = () => crypto.randomUUID() + crypto.randomUUID()}) {
 const clock = now();
 const records = await list();
 const stale = new Set(staleScheduleIds(records));
 let started = 0;
 const results = [];
 for (const record of records) {
  if (stale.has(record.id) && record.status === 'scheduled') {
   const saved = await cas(record, 'scheduled', {status: 'cancelled', cancelReason: 'superseded', cancelledAt: clock, updated: clock});
   results.push({id: record.id, action: saved ? 'cancel' : 'lost', reason: 'superseded'});
   continue;
  }
  if (record.status === 'scheduled' && started >= limit) continue;
  if (record.status === 'sent' || record.status === 'cancelled' || record.status === 'failed') {results.push({id: record.id, action: 'skip'}); continue;}
  if (record.status === 'scheduled' && Date.parse(record.dueAt) > Date.parse(clock)) {results.push({id: record.id, action: 'wait'}); continue;}
  const ctx = await loadContext(record);
  const decision = classify(record, ctx, clock);
  if (decision.action === 'wait' || decision.action === 'skip') {results.push({id: record.id, action: decision.action}); continue;}
  if (decision.action === 'defer') {
   const saved = await cas(record, record.status, {dueAt: decision.dueAt, updated: clock, error: ''});
   results.push({id: record.id, action: saved ? 'defer' : 'lost', dueAt: decision.dueAt});
   continue;
  }
  if (decision.action === 'cancel') {
   const saved = await cas(record, record.status, {status: 'cancelled', cancelReason: decision.reason, cancelledAt: clock, updated: clock});
   results.push({id: record.id, action: saved ? 'cancel' : 'lost', reason: decision.reason});
   continue;
  }
  if (decision.action === 'reconcile-sent') {
   const saved = await cas(record, record.status, {status: 'sent', sentAt: decision.echoAt || clock, updated: clock, error: ''});
   results.push({id: record.id, action: saved ? 'reconciled' : 'lost'});
   continue;
  }
  if (decision.action === 'fail') {
   const saved = await cas(record, record.status, {status: 'failed', error: decision.error, updated: clock});
   results.push({id: record.id, action: saved ? 'failed' : 'lost'});
   continue;
  }
  if (decision.action === 'mark-uncertain') {
   const saved = await cas(record, record.status, {status: 'uncertain', error: 'Delivery was not confirmed. It was not sent again.', updated: clock});
   results.push({id: record.id, action: saved ? 'uncertain' : 'lost'});
   continue;
  }
  if (decision.action !== 'send') continue;
  if (mode !== 'live' && record.leadId !== DUMMY) {results.push({id: record.id, action: 'skipped-test'}); continue;}
  started += 1;
  let text = acceptableFollowUp(record.text, ctx.messages);
  let attempts = Number(record.attempts) || 0;
  if (!text) {
   try {text = parseFollowUp(await complete(followUpRequest(ctx.messages)), ctx.messages);} catch {text = '';}
   attempts += 1;
   if (!text) {
    const failed = attempts >= 3;
    await cas(record, 'scheduled', failed ? {status: 'failed', attempts, error: 'A follow-up could not be written without inventing a price or a time.', updated: clock} : {attempts, error: 'Follow-up draft was rejected and will be tried again.', updated: clock});
    results.push({id: record.id, action: failed ? 'failed' : 'retry-draft'});
    continue;
   }
  }
  const claimToken = token();
  const claimed = await cas(record, 'scheduled', {status: 'queued', text, replyHash: hash(text), claimHash: hash(claimToken), attempts, updated: clock, error: ''});
  if (!claimed) {results.push({id: record.id, action: 'lost'}); continue;}
  let outcome = 'uncertain';
  try {
   const accepted = await deliver({...claimed, claimToken});
   if (accepted === true) outcome = 'queued';
   else if (accepted === 'rejected') outcome = 'rejected';
  } catch {outcome = 'uncertain';}
  if (outcome === 'rejected') {
   const sends = (Number(record.sendAttempts) || 0) + 1;
   const failed = sends >= 3;
   await cas(claimed, 'queued', failed ? {status: 'failed', sendAttempts: sends, error: 'Sending connection did not accept. It was not sent again.', updated: clock} : {status: 'scheduled', sendAttempts: sends, error: 'Sending connection did not accept. It will be tried again.', updated: clock});
   results.push({id: record.id, action: failed ? 'failed' : 'retry'});
   continue;
  }
  if (outcome !== 'queued') await cas(claimed, 'queued', {status: 'uncertain', error: 'Sending connection did not acknowledge. It was not sent again.', updated: clock});
  results.push({id: record.id, action: outcome === 'queued' ? 'queued' : 'uncertain'});
 }
 return results;
}
