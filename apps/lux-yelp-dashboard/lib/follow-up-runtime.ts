import {messageWrites} from './chat-store';
import {ANSWER_MODEL, openaiComplete} from '../chatbot/openai.mjs';
import {deliveryText, isExplicitPause} from './yelp-agent/attention-gate.mjs';
import {BUSINESS, DUMMY, hash} from './yelp-reply-policy.mjs';
import {buildFollowUpRecord, decideClaim, followUpRequest, freshConfirmation, isClosedConversation, publicFollowUp, pumpFollowUps, receiptAllowed} from './yelp-follow-up.mjs';
import {actionableFollowUps} from './inbox-feed.mjs';

type Db = {prepare: (sql: string) => any; batch: (statements: any[]) => Promise<unknown>};
const json = (value: unknown, status = 200) => Response.json(value, {status, headers: {'Cache-Control': 'no-store'}});

async function readValue(db: Db, key: string) {
 const row = await db.prepare('SELECT value FROM cache WHERE key=?').bind(key).first<{value: string}>();
 return row ? JSON.parse(row.value) : null;
}
async function readAttention(db: Db, leadId: string) {
 const row = await db.prepare('SELECT value FROM attention_queue WHERE id=?').bind('yelp:' + leadId).first<{value: string}>();
 return row ? JSON.parse(row.value) : null;
}
async function listRecords(db: Db, now?: string) {
 if (now) {
  try {return await actionableFollowUps(db, now);} catch (error) {if (!/no such table/i.test(String((error as Error)?.message || error))) throw error;}
 }
 const rows = await db.prepare("SELECT value FROM cache WHERE key LIKE 'follow-up:%'").all<{value: string}>();
 return rows.results.map((row: {value: string}) => JSON.parse(row.value));
}
async function casRecord(db: Db, record: any, from: string, patch: any) {
 const next = {...record, ...patch};
 const result = await db.prepare("UPDATE cache SET value=? WHERE key=? AND json_extract(value,'$.status')=?").bind(JSON.stringify(next), record.id, from).run();
 return result.meta.changes ? next : null;
}
async function contextFor(db: Db, record: any) {
 const thread = await readValue(db, 'yelp-thread:' + record.leadId);
 const attention = await readAttention(db, record.leadId);
 const closed = isClosedConversation(thread);
 return {messages: thread?.messages || [], paused: isExplicitPause(attention) || thread?.status === 'Bot paused', stopped: closed, closed};
}

export async function cancelLeadFollowUps(db: Db, leadId: string, now: string, reason: string, exceptId = '') {
 const rows = await db.prepare("SELECT key,value FROM cache WHERE key LIKE 'follow-up:%' AND json_extract(value,'$.leadId')=?").bind(leadId).all<{key: string; value: string}>();
 const statements = [];
 for (const row of rows.results) {
  if (exceptId && row.key === exceptId) continue;
  const record = JSON.parse(row.value);
  if (!['scheduled', 'queued'].includes(record.status)) continue;
  const next = {...record, status: 'cancelled', cancelReason: reason, cancelledAt: now, updated: now};
  statements.push(db.prepare("UPDATE cache SET value=? WHERE key=? AND json_extract(value,'$.status') IN ('scheduled','queued')").bind(JSON.stringify(next), row.key));
 }
 if (statements.length) await db.batch(statements);
}

export async function scheduleConfirmedFollowUp(db: Db, input: any) {
 if (!input?.leadId || !input.sourceId || !Number.isFinite(Date.parse(input.confirmedAt || ''))) return null;
 if (input.sourceKind === 'follow-up') return null;
 const thread = await readValue(db, 'yelp-thread:' + input.leadId);
 const attention = await readAttention(db, input.leadId);
 const closed = isClosedConversation(thread);
 const record = buildFollowUpRecord({...input, paused: isExplicitPause(attention) || thread?.status === 'Bot paused', stopped: closed, closed, enabled: true, now: input.confirmedAt});
 const existing = await readValue(db, record.id);
 if (existing) return existing;
 await cancelLeadFollowUps(db, input.leadId, input.confirmedAt, 'superseded', record.id);
 await db.prepare('INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING').bind(record.id, JSON.stringify(record)).run();
 return record;
}

export async function scheduleAgentDelivery(db: Db, receipt: any) {
 const key = 'agent-job:' + hash(JSON.stringify([BUSINESS, receipt.leadId, receipt.eventId]));
 const job = await readValue(db, key);
 if (!job || job.phase !== 'sent' || !job.sentAt) return null;
 const candidate = job.result?.candidate || {};
 return scheduleConfirmedFollowUp(db, {leadId: job.leadId, contactId: job.contactId, sourceId: key, sourceKind: 'agent', confirmedAt: job.sentAt, text: job.reply, nextActor: candidate.nextActor, handoff: !!candidate.handoff, obligation: job.obligation});
}

export async function scheduleManualDelivery(db: Db, job: any) {
 if (!job || job.status !== 'sent' || !job.sentAt) return null;
 return scheduleConfirmedFollowUp(db, {leadId: job.leadId, contactId: job.contactId, sourceId: job.id, sourceKind: 'manual', confirmedAt: job.sentAt, text: job.text, obligation: job.obligation});
}

export async function scheduleYelpHuman(db: Db, event: any) {
 const confirmedAt = freshConfirmation(event.at, event.receivedAt);
 if (!confirmedAt) return null;
 return scheduleConfirmedFollowUp(db, {leadId: event.leadId, contactId: event.contactId || '', sourceId: 'yelp:' + event.eventId, sourceKind: 'yelp', confirmedAt, text: event.text || ''});
}

export async function reconcileFollowUpEcho(db: Db, leadId: string, text: string, at: string) {
 const rows = await db.prepare("SELECT key,value FROM cache WHERE key LIKE 'follow-up:%' AND json_extract(value,'$.leadId')=?").bind(leadId).all<{key: string; value: string}>();
 for (const row of rows.results) {
  const record = JSON.parse(row.value);
  if (!['queued', 'sending', 'uncertain', 'failed'].includes(record.status)) continue;
  if (!record.text || deliveryText(record.text) !== deliveryText(text)) continue;
  const next = {...record, status: 'sent', sentAt: at, updated: at, error: ''};
  await db.prepare("UPDATE cache SET value=? WHERE key=? AND json_extract(value,'$.status')=?").bind(JSON.stringify(next), row.key, record.status).run();
 }
}

function safeHook(url?: string) {
 try {const target = new URL(url || ''); return target.protocol === 'https:' && target.hostname === 'hooks.zapier.com' && target.pathname.startsWith('/hooks/catch/') && !target.username && !target.password;}
 catch {return false;}
}

export async function runScheduledFollowUps(env: any) {
 const db = env.DB as Db;
 const settings = env as {OPENAI_API_KEY?: string; OPENAI_MODEL?: string; YELP_REPLY_HOOK?: string; YELP_REPLY_MODE?: string; APP_ORIGIN?: string};
 const origin = settings.APP_ORIGIN || 'https://lux-yelp-dashboard.aniketmaj21.workers.dev';
 await pumpFollowUps({
  list: () => listRecords(db, new Date().toISOString()),
  loadContext: (record: any) => contextFor(db, record),
  cas: (record: any, from: string, patch: any) => casRecord(db, record, from, patch),
  complete: async (messages: any) => openaiComplete({key: settings.OPENAI_API_KEY?.trim(), model: settings.OPENAI_MODEL || ANSWER_MODEL, messages, signal: AbortSignal.timeout(45000)}),
  deliver: async (record: any) => {
   if (!safeHook(settings.YELP_REPLY_HOOK) || (settings.YELP_REPLY_MODE !== 'live' && record.leadId !== DUMMY)) return 'rejected';
   const response = await fetch(settings.YELP_REPLY_HOOK!, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({jobId: record.id, claimToken: record.claimToken, claimUrl: origin.replace(/\/$/, '') + '/api/yelp-relay'}), signal: AbortSignal.timeout(12000)});
   return response.ok ? true : 'rejected';
  },
  now: () => new Date().toISOString(),
  mode: settings.YELP_REPLY_MODE || 'test',
 });
}

export async function followUpRelay(db: Db, req: Request) {
 if (req.method !== 'POST' || !req.headers.get('content-type')?.startsWith('application/json')) return json({error: 'JSON POST required'}, 405);
 const raw = await req.text();
 if (raw.length > 12000) return json({error: 'Too large'}, 413);
 const input = JSON.parse(raw);
 if (typeof input.jobId !== 'string' || !input.jobId.startsWith('follow-up:')) return json({error: 'Unknown job'}, 400);
 const record = await readValue(db, input.jobId);
 if (!record) return json({error: 'Unknown job'}, 404);
 const token = req.headers.get('authorization')?.replace(/^Bearer /, '') || '';
 const now = new Date().toISOString();
 if (input.op === 'claim') {
  if (hash(token) !== record.claimHash) return json({error: 'Unauthorized'}, 401);
  const ctx = await contextFor(db, record);
  const decision = decideClaim(record, ctx, now);
  if (decision.action === 'duplicate') return json({error: 'Follow-up was already sent.'}, 409);
  if (decision.action === 'cancel') {
   await casRecord(db, record, 'queued', {status: 'cancelled', cancelReason: decision.reason, cancelledAt: now, updated: now});
   return json({error: 'Follow-up cancelled before sending.'}, 409);
  }
  if (decision.action === 'defer') {
   await casRecord(db, record, 'queued', {status: 'scheduled', dueAt: decision.dueAt, updated: now, error: ''});
   return json({error: 'Outside follow-up hours. It will send at the next permitted time.'}, 409);
  }
  if (decision.action !== 'release') return json({error: decision.error || 'Follow-up is not waiting to send.'}, 409);
  const receiptToken = crypto.randomUUID() + crypto.randomUUID();
  const sending = {...record, status: 'sending', receiptHash: hash(receiptToken), updated: now};
  const saved = await casRecord(db, record, 'queued', {status: 'sending', receiptHash: sending.receiptHash, updated: now});
  if (!saved) return json({error: 'Already claimed'}, 409);
  return json({jobId: record.id, businessId: BUSINESS, leadId: record.leadId, reply: record.text, replyHash: record.replyHash, receiptToken, receiptUrl: new URL('/api/yelp-relay', req.url).href});
 }
 if (input.op === 'receipt') {
  if (!record.receiptHash || hash(token) !== record.receiptHash) return json({error: 'Unauthorized'}, 401);
  if (record.status === 'sent') return json({recorded: true, duplicate: true});
  if (!receiptAllowed(record, input)) return json({error: 'Delivery receipt does not match the authorized follow-up.'}, 409);
  const sent = {...record, status: 'sent', sentAt: now, updated: now, error: '', receipt: {yelpSuccess: true, leadId: record.leadId, replyHash: record.replyHash}};
  const saved = await db.prepare("UPDATE cache SET value=? WHERE key=? AND json_extract(value,'$.status')=?").bind(JSON.stringify(sent), record.id, record.status).run();
  if (!saved.meta.changes) {const current = await readValue(db, record.id); return current?.status === 'sent' ? json({recorded: true, duplicate: true}) : json({error: 'Follow-up changed before the receipt was saved.'}, 409);}
  const message = {role: 'assistant', content: record.text, sentAt: now, eventId: 'follow-up:' + record.id, origin: 'follow-up'};
  try {await db.batch([...messageWrites(record.leadId, [message]), db.prepare("UPDATE cache SET value=json_set(value,'$.messages',json_insert(COALESCE(json_extract(value,'$.messages'),json('[]')),'$[#]',json(?)),'$.updated',?) WHERE key=?").bind(JSON.stringify(message), now, 'yelp-thread:' + record.leadId)]);}
  catch (error) {console.error('follow-up transcript', error instanceof Error ? error.message : 'not saved');}
  return json({recorded: true});
 }
 return json({error: 'Unknown operation'}, 400);
}

export async function cancelFollowUpRequest(db: Db, id: string, now: string) {
 if (!id?.startsWith('follow-up:')) return {error: 'Unknown follow-up', status: 400};
 const record = await readValue(db, id);
 if (!record) return {error: 'Follow-up not found', status: 404};
 if (record.status === 'sending') return {error: 'This follow-up is already being delivered.', status: 409};
 if (!['scheduled', 'queued'].includes(record.status)) return {error: 'This follow-up is no longer scheduled.', status: 409};
 const next = {...record, status: 'cancelled', cancelReason: 'operator', cancelledAt: now, updated: now};
 const saved = await casRecord(db, record, record.status, {status: 'cancelled', cancelReason: 'operator', cancelledAt: now, updated: now});
 if (!saved) return {error: 'This follow-up changed. Reload and try again.', status: 409};
 return {followUp: publicFollowUp(next)};
}

export async function latestFollowUps(db: Db) {
 const byLead = new Map<string, any>();
 for (const record of await listRecords(db)) {
  const prev = byLead.get(record.leadId);
  if (!prev || String(record.created || '') > String(prev.created || '')) byLead.set(record.leadId, record);
 }
 return byLead;
}
