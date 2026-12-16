import {SCHEMA} from './inbox-schema.mjs';
import {reconcileChats} from './chat-records.mjs';
import {messageActivity, messageTime} from './chat-messages.mjs';
import {automationStatus} from './automation-status.mjs';
import {conversationStatus} from './conversation-status.mjs';
import {isExplicitPause, releaseAccidentalHold} from './yelp-agent/attention-gate.mjs';
import {publicFollowUp} from './yelp-follow-up.mjs';
import {withCustomerIdentity} from './customer-identity.mjs';
import {BUSINESS, DUMMY, hash} from './yelp-reply-policy.mjs';
import {staffSmsBody, staffSmsKey} from './staff-sms.mjs';

const ready = new WeakSet();
const CLOSED = /^Automatic message:\s*[\s\S]*is no longer pursuing this job\.?\s*$/;
const PAGE = 40;
const CHANGE_PAGE = 50;
const SNAPSHOT_GAP = 200;

async function rows(db, sql, ...params) {
 const result = await db.prepare(sql).bind(...params).all();
 return result?.results || [];
}
async function one(db, sql, ...params) {
 return db.prepare(sql).bind(...params).first();
}
async function run(db, sql, ...params) {
 return db.prepare(sql).bind(...params).run();
}

export async function ensureInboxSchema(db) {
 if (!db || ready.has(db)) return;
 const existing = await one(db, "SELECT name FROM sqlite_master WHERE type='trigger' AND name='inbox_guard_check'");
 if (!existing) {
  for (const statement of SCHEMA) await run(db, statement);
 }
 ready.add(db);
}

async function meta(db, key) {
 const row = await one(db, 'SELECT value FROM inbox_meta WHERE key=?', key);
 return row?.value || '';
}
async function setMeta(db, key, value) {
 await run(db, 'INSERT INTO inbox_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, value);
}

function leadOf(value) {
 if (!value || typeof value !== 'object' || typeof value.leadId !== 'string') return '';
 return value.leadId;
}

export function messageIdentity(message, index = 0) {
 const id = message?.eventId || (Array.isArray(message?.eventIds) ? message.eventIds.find(Boolean) : '');
 if (id) return String(id).slice(0, 180);
 return 'anon:' + index;
}

async function digest(text) {
 const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
 return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function activityAt(messages) {
 return messageActivity(messages);
}

function closedConversation(conversation) {
 return conversation?.status === 'Opted out' || (conversation?.messages || []).some(m => m.role === 'user' && CLOSED.test(m.content || ''));
}

function prefixBound(prefix) {
 return [prefix, prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)];
}

async function leadRecords(db, leadId) {
 const indexed = await rows(db, 'SELECT c.key AS key, c.value AS value FROM cache c JOIN cache_lead l ON l.cache_key=c.key WHERE l.lead_id=?', leadId);
 const [messageStart, messageEnd] = prefixBound('yelp-message:' + leadId + ':');
 const [incomingStart, incomingEnd] = prefixBound('agent-incoming:' + leadId + ':');
 const prefixed = [
  ...await rows(db, 'SELECT key, value FROM cache WHERE key=?', 'yelp-thread:' + leadId),
  ...await rows(db, 'SELECT key, value FROM cache WHERE key>=? AND key<?', messageStart, messageEnd),
  ...await rows(db, 'SELECT key, value FROM cache WHERE key>=? AND key<?', incomingStart, incomingEnd),
 ];
 const seen = new Set();
 const records = [];
 for (const row of [...indexed, ...prefixed]) {
  if (seen.has(row.key)) continue;
  seen.add(row.key);
  try {records.push({key: row.key, value: JSON.parse(row.value)});} catch { /* skip damaged rows */ }
 }
 return records;
}

function assemble(leadId, records, attention) {
 const base = records.some(r => r.key.startsWith('yelp-thread:')) ? [] : [{id: 'yelp:' + leadId, leadId, source: leadId === DUMMY ? 'test' : 'live', name: 'Yelp customer', messages: []}];
 const conversation = reconcileChats(base, records).find(c => c.leadId === leadId);
 if (!conversation) return null;
 const identity = records.find(r => r.key === 'yelp-customer:' + leadId)?.value;
 const named = withCustomerIdentity(conversation, identity);
 const jobs = records.filter(r => r.key.startsWith('agent-job:') && r.value?.leadId === leadId).map(r => r.value);
 const failures = new Map(records.filter(r => r.key.startsWith('agent-failure:')).map(r => [r.value.jobKey, r.value]));
 const manuals = records.filter(r => r.key.startsWith('manual-reply:') && r.value?.leadId === leadId).map(r => r.value);
 const follows = records.filter(r => r.key.startsWith('follow-up:') && r.value?.leadId === leadId).map(r => r.value).sort((a, b) => String(a.created || '').localeCompare(String(b.created || '')));
 const latestJob = jobs.slice().sort((a, b) => String(a.created || '').localeCompare(String(b.created || ''))).at(-1) || null;
 const paused = isExplicitPause(attention);
 const activity = conversationStatus({messages: named.messages, jobs: jobs.map(j => ({...j, failure: failures.get(j.key) || null})), manual: manuals, paused});
 const follow = follows.at(-1);
 return {...named, automation: latestJob ? automationStatus(latestJob, latestJob ? failures.get(latestJob.key) : null) : named.automation || null, activity, followUp: publicFollowUp(follow), closed: closedConversation(named), attention: attention || null};
}

export async function loadLeadConversation(db, leadId) {
 if (!db || !leadId) return null;
 await ensureInboxSchema(db);
 const records = await leadRecords(db, leadId);
 const attentionRow = await one(db, 'SELECT value FROM attention_queue WHERE id=?', 'yelp:' + leadId);
 const attention = attentionRow ? JSON.parse(attentionRow.value) : null;
 return assemble(leadId, records, attention);
}

function summaryOf(conversation, activity) {
 const messages = conversation.messages || [];
 const form = messages.find(m => m.role === 'user' && /Question:/.test(m.content || ''));
 const last = messages.at(-1);
 const preview = [form, last].filter(Boolean).filter((m, i, list) => list.indexOf(m) === i);
 const {messages: _messages, attention, ...rest} = conversation;
 const searchText = [rest.customerName, rest.name, rest.phone, rest.email, ...(messages.map(m => m.content))].filter(Boolean).join('\n').slice(0, 4000);
 return {...rest, updated: activity || rest.updated || '', activityAt: activity || '', searchText, preview: last?.content?.slice(0, 180) || '', messageCount: messages.length, messagesLoaded: false, messages: preview, attention: attention ? publicAttention(attention) : null};
}

function publicAttention(item) {
 return {id: item.id, revision: item.revision, status: item.status, reason: item.reason || '', owner: item.owner || '', draft: item.draft || '', botPaused: !!item.botPaused, automationEligible: item.automationEligible, updated: item.updated, history: Array.isArray(item.history) ? item.history.slice(-8) : [], resolution: item.resolution || ''};
}

export function notificationChanges(changes) {
 return (changes || []).filter(Boolean).map(change => ({seq: change.seq, leadId: change.leadId, revision: change.revision, kind: change.kind}));
}

async function projectOnce(db, leadId, kind) {
 const tickRow = await one(db, 'SELECT tick FROM inbox_clock WHERE lead_id=?', leadId);
 const tick = Number(tickRow?.tick || 0);
 const records = await leadRecords(db, leadId);
 const attentionRow = await one(db, 'SELECT value, revision FROM attention_queue WHERE id=?', 'yelp:' + leadId);
 const attention = attentionRow ? JSON.parse(attentionRow.value) : null;
 const conversation = assemble(leadId, records, attention);
 if (!conversation) {
  await run(db, 'DELETE FROM inbox_dirty WHERE lead_id=? AND COALESCE((SELECT tick FROM inbox_clock WHERE lead_id=?),0)=?', leadId, leadId, tick);
  return null;
 }
 const activity = activityAt(conversation.messages);
 const previous = await one(db, 'SELECT revision, activity_at, message_hash, summary_json FROM inbox_summary WHERE lead_id=?', leadId);
 const keptActivity = activity || previous?.activity_at || '';
 const summary = summaryOf(conversation, keptActivity);
 const staffSmsCount = records.filter(r => r.key.startsWith('staff-sms:')).length;
 if (staffSmsCount) summary.staffSmsCount = staffSmsCount;
 const summaryJson = JSON.stringify(summary);
 const messageJson = JSON.stringify(conversation.messages || []);
 const messageHash = await digest(messageJson);
 if (previous && previous.summary_json === summaryJson && previous.message_hash === messageHash && previous.activity_at === keptActivity) {
  const cleared = await run(db, 'DELETE FROM inbox_dirty WHERE lead_id=? AND COALESCE((SELECT tick FROM inbox_clock WHERE lead_id=?),0)=?', leadId, leadId, tick);
  if (!cleared?.meta?.changes) return 'retry';
  return null;
 }
 const revision = Number(previous?.revision || 0) + 1;
 const storedJson = summaryJson;
 const at = new Date().toISOString();
 const statements = [
  db.prepare('INSERT INTO inbox_guard(lead_id,tick) VALUES(?,?) ON CONFLICT(lead_id) DO UPDATE SET tick=excluded.tick').bind(leadId, tick),
  db.prepare(`INSERT INTO inbox_summary(lead_id,conversation_id,source,revision,activity_at,summary_json,message_hash,source_tick) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(lead_id) DO UPDATE SET conversation_id=excluded.conversation_id, source=excluded.source, revision=excluded.revision, activity_at=excluded.activity_at, summary_json=excluded.summary_json, message_hash=excluded.message_hash, source_tick=excluded.source_tick`).bind(leadId, summary.id || ('yelp:' + leadId), summary.source || 'live', revision, keptActivity, storedJson, messageHash, tick),
 ];
 if (!previous || previous.message_hash !== messageHash) {
  statements.push(db.prepare('DELETE FROM inbox_message WHERE lead_id=?').bind(leadId));
  const seen = new Set();
  (conversation.messages || []).forEach((message, index) => {
   let key = messageIdentity(message, index);
   if (seen.has(key)) key = key + ':' + (index + 1);
   seen.add(key);
   const body = {...message, ord: index + 1, messageKey: key};
   statements.push(db.prepare('INSERT INTO inbox_message(lead_id,message_key,ord,at,body_json) VALUES(?,?,?,?,?)').bind(leadId, key, index + 1, messageTime(message) || '', JSON.stringify(body)));
  });
 }
 statements.push(
  db.prepare('INSERT INTO inbox_change(lead_id,revision,kind,at) VALUES(?,?,?,?)').bind(leadId, revision, kind, at),
  db.prepare('DELETE FROM inbox_dirty WHERE lead_id=? AND COALESCE((SELECT tick FROM inbox_clock WHERE lead_id=?),0)=?').bind(leadId, leadId, tick),
  db.prepare('DELETE FROM inbox_guard WHERE lead_id=?').bind(leadId),
 );
 try {await db.batch(statements);} catch (error) {
  if (/stale inbox projection/i.test(String(error?.message || error))) return 'retry';
  throw error;
 }
 const saved = await one(db, 'SELECT seq FROM inbox_change WHERE lead_id=? AND revision=? ORDER BY seq DESC', leadId, revision);
 if (!saved) return 'retry';
 return {seq: saved.seq, leadId, revision, kind};
}

export async function projectLead(db, leadId, kind = 'conversation') {
 await ensureInboxSchema(db);
 for (let attempt = 0; attempt < 3; attempt++) {
  const result = await projectOnce(db, leadId, kind);
  if (result !== 'retry') return result;
 }
 return null;
}

export async function drainDirty(db, limit = 25, kind = 'conversation') {
 await ensureInboxSchema(db);
 const dirty = await rows(db, 'SELECT lead_id FROM inbox_dirty LIMIT ?', limit);
 const changes = [];
 for (const row of dirty) {
  const change = await projectLead(db, row.lead_id, kind);
  if (change) changes.push(change);
 }
 return changes;
}

export async function notifyInbox(env, changes) {
 const body = notificationChanges(changes);
 if (!body.length || !env?.INBOX_EVENTS) return false;
 try {
  const id = env.INBOX_EVENTS.idFromName('lux-inbox');
  await env.INBOX_EVENTS.get(id).fetch('https://inbox.internal/notify', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({changes: body})});
  return true;
 } catch (error) {
  console.error('inbox notify', error instanceof Error ? error.message : 'failed');
  return false;
 }
}

export async function closeInboxSession(env, session) {
 if (!session || !env?.INBOX_EVENTS) return;
 try {
  const id = env.INBOX_EVENTS.idFromName('lux-inbox');
  await env.INBOX_EVENTS.get(id).fetch('https://inbox.internal/logout', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({session})});
 } catch (error) {
  console.error('inbox logout', error instanceof Error ? error.message : 'failed');
 }
}

export async function publishInbox(env) {
 if (!env?.DB) return [];
 try {
  await ensureInboxSchema(env.DB);
  const changes = await drainDirty(env.DB, 30, 'conversation');
  await notifyInbox(env, changes);
  return changes;
 } catch (error) {
  console.error('inbox publish', error instanceof Error ? error.message : 'failed');
  return [];
 }
}

function parsedSummary(row) {
 const summary = JSON.parse(row.summary_json);
 summary.revision = row.revision;
 summary.updated = row.activity_at || summary.updated || '';
 return summary;
}

export async function listInbox(db, {limit = 40, cursor = '', scope = '', q = ''} = {}) {
 await ensureInboxSchema(db);
 const size = Math.min(Math.max(Number(limit) || 40, 1), 100);
 let activity = '', lead = '';
 if (cursor) {
  const [a, id] = String(cursor).split('\n');
  activity = a || '';
  lead = id || '';
 }
 const term = String(q || '').trim().toLowerCase();
 const cursorRow = await one(db, 'SELECT MAX(seq) AS seq FROM inbox_change');
 const clauses = [];
 const params = [];
 if (scope === 'owned-test') {clauses.push('lead_id=?'); params.push(DUMMY);}
 else {clauses.push('source=?'); params.push('live');}
 if (activity) {clauses.push('(activity_at<? OR (activity_at=? AND lead_id<?))'); params.push(activity, activity, lead);}
 if (term) {clauses.push("instr(lower(summary_json), ?)>0"); params.push(term);}
 const found = await rows(db, `SELECT lead_id, revision, activity_at, summary_json FROM inbox_summary
  WHERE ${clauses.join(' AND ')}
  ORDER BY activity_at DESC, lead_id DESC LIMIT ?`, ...params, size + 1);
 const page = found.slice(0, size);
 const last = page.at(-1);
 const ids = page.map(row => 'yelp:' + row.lead_id);
 const feedback = {};
 if (ids.length) {
  const marks = ids.map(() => '?').join(',');
  const notes = await rows(db, `SELECT id,conversation_id,text,rating,created,reviewer FROM feedback WHERE conversation_id IN (${marks}) ORDER BY created ASC`, ...ids);
  for (const note of notes) (feedback[note.conversation_id] ||= []).push({id: note.id, text: note.text, rating: note.rating, created: note.created, reviewer: note.reviewer});
 }
 return {conversations: page.map(parsedSummary), feedback, next: found.length > size && last ? last.activity_at + '\n' + last.lead_id : '', changeCursor: Number(cursorRow?.seq || 0), updated: await meta(db, 'ghl-import')};
}

async function cachedByKey(db, keys) {
 const result = new Map();
 const unique = [...new Set(keys)];
 for (let i = 0; i < unique.length; i += 90) {
  const batch = unique.slice(i, i + 90);
  const found = await rows(db, `SELECT key, value FROM cache WHERE key IN (${batch.map(() => '?').join(',')})`, ...batch);
  for (const row of found) {
   try {result.set(row.key, JSON.parse(row.value));} catch { /* skip damaged rows */ }
  }
 }
 return result;
}

async function withStaffSms(db, leadId, messages) {
 const replies = messages.map(message => message.role === 'assistant'
  ? [...new Set([message.eventId, ...(message.eventIds || [])])].filter(id => id?.startsWith('reply:')).map(id => id.slice(6))
  : []);
 const events = [...new Set(replies.flat())];
 const receiptKeys = new Map(events.map(id => [id, staffSmsKey(leadId, id)]));
 const receipts = await cachedByKey(db, [...receiptKeys.values()]);
 const notes = new Map();
 const olderJobs = new Map();
 for (const [id, key] of receiptKeys) {
  const receipt = receipts.get(key);
  if (!receipt || !['accepted', 'failed', 'uncertain'].includes(receipt.status)) continue;
  notes.set(id, {status: receipt.status, message: receipt.message || '', ...(receipt.message ? {at: receipt.at} : {})});
  if (!receipt.message) olderJobs.set(id, 'agent-job:' + hash(JSON.stringify([BUSINESS, leadId, id])));
 }
 const jobs = await cachedByKey(db, [...olderJobs.values()]);
 for (const [id, key] of olderJobs) {
  const job = jobs.get(key);
  if (job?.leadId === leadId && job.eventId === id) notes.get(id).message = staffSmsBody(leadId, job.staffQuestion);
 }
 return messages.map((message, index) => {
  const staffSms = replies[index].map(id => notes.get(id)).filter(Boolean);
  return staffSms.length ? {...message, staffSms} : message;
 });
}

export async function readThread(db, conversationId, before = 0) {
 await ensureInboxSchema(db);
 const leadId = String(conversationId || '').startsWith('yelp:') ? conversationId.slice(5) : conversationId;
 if (!leadId) return null;
 const summary = await one(db, 'SELECT revision, activity_at, summary_json FROM inbox_summary WHERE lead_id=?', leadId);
 if (!summary) return null;
 const start = Number(before) || 0;
 const messages = start
  ? await rows(db, 'SELECT ord, body_json FROM inbox_message WHERE lead_id=? AND ord<? ORDER BY ord DESC LIMIT ?', leadId, start, PAGE)
  : await rows(db, 'SELECT ord, body_json FROM inbox_message WHERE lead_id=? ORDER BY ord DESC LIMIT ?', leadId, PAGE);
 const ordered = messages.slice().reverse().map(row => JSON.parse(row.body_json));
 const oldest = ordered[0]?.ord || 0;
 const older = oldest ? await one(db, 'SELECT 1 AS ok FROM inbox_message WHERE lead_id=? AND ord<? LIMIT 1', leadId, oldest) : null;
 const jobs = await rows(db, `SELECT c.value AS value FROM manual_reply_open m JOIN cache c ON c.key=m.cache_key WHERE m.lead_id=? ORDER BY m.updated DESC LIMIT 20`, leadId);
 const notes = await rows(db, 'SELECT id,text,rating,created,reviewer FROM feedback WHERE conversation_id=? ORDER BY created ASC', 'yelp:' + leadId);
 return {conversation: parsedSummary(summary), messages: await withStaffSms(db, leadId, ordered), hasOlder: !!older, oldestOrd: oldest, jobs: jobs.map(row => JSON.parse(row.value)), feedback: notes};
}

export async function readChanges(db, after, limit = CHANGE_PAGE) {
 await ensureInboxSchema(db);
 const cursor = Math.max(0, Number(after) || 0);
 const gap = await one(db, 'SELECT seq FROM inbox_change WHERE seq>? ORDER BY seq LIMIT 1 OFFSET ?', cursor, SNAPSHOT_GAP - 1);
 if (gap) {
  const page = await listInbox(db, {limit: 40});
  return {expired: true, cursor: page.changeCursor, changes: [], conversations: page.conversations, feedback: page.feedback};
 }
 const found = await rows(db, 'SELECT seq, lead_id, revision, kind FROM inbox_change WHERE seq>? ORDER BY seq LIMIT ?', cursor, limit);
 const conversations = [];
 const seen = new Set();
 for (const row of found) {
  if (seen.has(row.lead_id)) continue;
  seen.add(row.lead_id);
  const summary = await one(db, 'SELECT revision, activity_at, summary_json FROM inbox_summary WHERE lead_id=?', row.lead_id);
  if (summary) conversations.push(parsedSummary(summary));
 }
 return {expired: false, cursor: found.length ? found.at(-1).seq : cursor, changes: notificationChanges(found.map(row => ({seq: row.seq, leadId: row.lead_id, revision: row.revision, kind: row.kind}))), conversations};
}

export async function pendingReplies(db) {
 await ensureInboxSchema(db);
 const open = await rows(db, `SELECT c.value AS value FROM manual_reply_open m JOIN cache c ON c.key=m.cache_key WHERE m.status IN ('queued','sending','uncertain','failed') ORDER BY m.updated DESC LIMIT 100`);
 return open.map(row => JSON.parse(row.value));
}

export async function connectionView(env) {
 const settings = env || {};
 const send = settings.YELP_REPLY_MODE === 'live' && settings.YELP_INBOUND_CONNECTED === 'true';
 return {connected: send, inboundConnected: settings.YELP_INBOUND_CONNECTED === 'true', mode: settings.YELP_REPLY_MODE || 'disconnected', dashboard: 'events'};
}

export async function markImported(db, at) {
 await ensureInboxSchema(db);
 await setMeta(db, 'ghl-import', at);
}

async function indexCacheRow(db, key, value) {
 let parsed;
 try {parsed = JSON.parse(value);} catch {return;}
 const leadId = leadOf(parsed);
 if (leadId) {
  await run(db, 'INSERT INTO cache_lead(lead_id,cache_key) VALUES(?,?) ON CONFLICT(lead_id,cache_key) DO NOTHING', leadId, key);
  await run(db, 'INSERT INTO inbox_clock(lead_id,tick) VALUES(?,0) ON CONFLICT(lead_id) DO NOTHING', leadId);
  await run(db, 'INSERT INTO inbox_dirty(lead_id) VALUES(?) ON CONFLICT(lead_id) DO NOTHING', leadId);
 }
 if (key.startsWith('follow-up:') && ['scheduled', 'queued', 'sending', 'uncertain'].includes(parsed.status)) {
  await run(db, 'INSERT INTO follow_up_open(cache_key,lead_id,status,due_at,updated) VALUES(?,?,?,?,?) ON CONFLICT(cache_key) DO UPDATE SET status=excluded.status, due_at=excluded.due_at, updated=excluded.updated', key, parsed.leadId, parsed.status, parsed.dueAt || null, parsed.updated || null);
 }
 if (key.startsWith('manual-reply:') && parsed.status) {
  await run(db, 'INSERT INTO manual_reply_open(cache_key,lead_id,status,updated) VALUES(?,?,?,?) ON CONFLICT(cache_key) DO UPDATE SET status=excluded.status, updated=excluded.updated', key, parsed.leadId, parsed.status, parsed.updated || null);
 }
}

export async function migrateAccidentalHolds(db, now = new Date().toISOString()) {
 if (await meta(db, 'holds') === 'done') return 0;
 const queue = await rows(db, 'SELECT id, value, revision FROM attention_queue');
 let released = 0;
 for (const row of queue) {
  const item = JSON.parse(row.value);
  const next = releaseAccidentalHold(item, now);
  if (!next) continue;
  const saved = await run(db, 'UPDATE attention_queue SET value=?, revision=? WHERE id=? AND CAST(revision AS INTEGER)=?', JSON.stringify(next), String(next.revision), item.id, row.revision);
  if (saved?.meta?.changes) released += 1;
 }
 await setMeta(db, 'holds', 'done');
 return released;
}

export async function advanceInboxBackfill(db, {keyLimit = 200, rounds = 8} = {}) {
 if (!db) return {done: true, processed: 0};
 await ensureInboxSchema(db);
 if (await meta(db, 'backfill') === 'done') return {done: true, processed: 0};
 let processed = 0;
 const changes = [];
 for (let round = 0; round < rounds; round++) {
  const phase = await meta(db, 'backfill-phase') || 'keys';
  if (phase === 'keys') {
   const cursor = await meta(db, 'backfill-key');
   const batch = await rows(db, 'SELECT key, value FROM cache WHERE key>? ORDER BY key LIMIT ?', cursor, keyLimit);
   for (const row of batch) await indexCacheRow(db, row.key, row.value);
   processed += batch.length;
   if (batch.length) await setMeta(db, 'backfill-key', batch.at(-1).key);
   if (batch.length < keyLimit) await setMeta(db, 'backfill-phase', 'blob');
   else continue;
  }
  if ((await meta(db, 'backfill-phase')) === 'blob') {
   if ((await meta(db, 'backfill-blob')) !== 'done') {
    const blob = await one(db, "SELECT value FROM cache WHERE key='conversations'");
    const conversations = blob ? JSON.parse(blob.value).conversations || [] : [];
    for (const conversation of conversations) {
     if (!conversation?.leadId) continue;
     await run(db, "INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING", 'yelp-thread:' + conversation.leadId, JSON.stringify(conversation));
     await run(db, 'INSERT INTO inbox_dirty(lead_id) VALUES(?) ON CONFLICT(lead_id) DO NOTHING', conversation.leadId);
    }
    await setMeta(db, 'backfill-blob', 'done');
    processed += conversations.length;
   }
   await setMeta(db, 'backfill-phase', 'holds');
  }
  if ((await meta(db, 'backfill-phase')) === 'holds') {
   await migrateAccidentalHolds(db);
   await setMeta(db, 'backfill-phase', 'project');
  }
  const projected = await drainDirty(db, 40, 'backfill');
  changes.push(...projected);
  processed += projected.length;
  const left = await one(db, 'SELECT lead_id FROM inbox_dirty LIMIT 1');
  if (!left) {
   await setMeta(db, 'backfill', 'done');
   return {done: true, processed, changes};
  }
 }
 return {done: false, processed, changes};
}

export async function actionableFollowUps(db, now) {
 await ensureInboxSchema(db);
 const found = await rows(db, `SELECT c.value AS value FROM follow_up_open f JOIN cache c ON c.key=f.cache_key
  WHERE f.status IN ('queued','sending','uncertain')
     OR (f.status='scheduled' AND f.due_at<=?)
     OR (f.status='scheduled' AND f.lead_id IN (
       SELECT lead_id FROM follow_up_open WHERE status IN ('queued','sending','uncertain') OR (status='scheduled' AND due_at<=?)
     ))
  ORDER BY COALESCE(f.due_at, f.updated) LIMIT 80`, now, now);
 return found.map(row => JSON.parse(row.value));
}

export const FOLLOW_UP_SQL = `SELECT c.value AS value FROM follow_up_open f JOIN cache c ON c.key=f.cache_key
  WHERE f.status IN ('queued','sending','uncertain')
     OR (f.status='scheduled' AND f.due_at<=?)
     OR (f.status='scheduled' AND f.lead_id IN (
       SELECT lead_id FROM follow_up_open WHERE status IN ('queued','sending','uncertain') OR (status='scheduled' AND due_at<=?)
     ))
  ORDER BY COALESCE(f.due_at, f.updated) LIMIT 80`;
