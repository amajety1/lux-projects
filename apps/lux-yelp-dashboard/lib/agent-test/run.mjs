import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {BUSINESS, createWorkflow} from '../yelp-agent/workflow.mjs';
import {ghlClient} from '../yelp-agent/ghl-client.mjs';
import {VERSION} from '../yelp-agent/agent.mjs';
import {SERVICES, formatWhen} from '../scheduling.mjs';
import {verifyCreatedAppointment} from '../ghl-booking.mjs';
import {OUTCOMES, createRestrictedTransport, isSyntheticId} from './guard.mjs';
import {ensureAgentTestTable} from './schema.mjs';
import {deleteActivityScope} from '../agent-activity.mjs';

const SESSION_MS = 6 * 60 * 60 * 1000;
const statePrefix = 'LUX_YELP_STATE_V1:';

/**
 * @param {{owner?: string, mode?: string, outcome?: string, now?: Date, label?: string}} [options]
 */
export function createTestSession({owner, mode = 'blocked', outcome = 'success', now = new Date(), label = ''} = {}) {
 const stamp = now.toISOString();
 return {
  id: 'ats' + randomBytes(12).toString('hex'),
  owner: String(owner || ''),
  mode: mode === 'simulated' || mode === 'real' ? mode : 'blocked',
  outcome: OUTCOMES.includes(outcome) ? outcome : 'success',
  label: String(label || '').slice(0, 120),
  leadId: 'simlead' + randomBytes(8).toString('hex'),
  created: stamp,
  expires: new Date(now.getTime() + SESSION_MS).toISOString(),
  values: {},
  attention: null,
  snapshots: [],
  alerts: [],
  overlay: {contacts: {}, notes: {}, appointments: []},
  eventCount: 0,
  turns: [],
 };
}

export function bindSessionStore(state) {
 const values = state.values;
 return {
  async acceptIncoming(event) { values['incoming:' + event.eventId] = structuredClone(event); },
  async listIncoming(lead) {
   return Object.entries(values).filter(([key, value]) => key.startsWith('incoming:') && value?.leadId === lead).map(([, value]) => structuredClone(value));
  },
  async get(key) { return values[key] ? structuredClone(values[key]) : null; },
  async set(key, value) {
   if (String(key).startsWith('follow-up:') || String(key).startsWith('manual-reply:')) throw Error('Production follow-up and manual delivery are blocked in an agent test.');
   values[key] = structuredClone(value);
  },
  async acquire(key, owner) {
   if (values[key]) return false;
   values[key] = {owner, created: new Date().toISOString()};
   return true;
  },
  async release(key, owner) { if (values[key]?.owner === owner) delete values[key]; },
  async transition(key, from, to) {
   if (values[key]?.phase !== from) return false;
   values[key].phase = to;
   return true;
  },
  async completeDraft(key, value) {
   if (!values[key] || values[key].phase !== 'preparing') return false;
   values[key] = structuredClone(value);
   return true;
  },
  async attention() { return state.attention ? structuredClone(state.attention) : null; },
  async saveAttention(_lead, item) { state.attention = structuredClone(item); },
  async snapshot(value) { state.snapshots.push(structuredClone(value)); },
  async resolvePassiveNotice() {},
  async alert(value) {
   state.alerts.push({at: new Date().toISOString(), reason: String(value?.reason || '').slice(0, 300), simulated: true});
   state.attention = {status: 'open', automationEventId: value.eventId, owner: '', history: [{action: 'flagged', account: 'agent-test'}], leadId: value.leadId};
   return {acknowledged: true, conversationId: 'yelp:' + value.leadId, customerMessagesSent: 0};
  },
 };
}

function latestState(state) {
 const overlay = state?.overlay || state || {};
 const notes = Object.values(overlay.notes || {}).flat();
 const parsed = [];
 for (const note of notes) {
  const match = String(note.bodyText || note.body || '').match(/LUX_YELP_STATE_V1:([A-Za-z0-9+/=]+)/);
  if (!match) continue;
  try { parsed.push(JSON.parse(Buffer.from(match[1], 'base64').toString())); }
  catch { /* a malformed session note is omitted from the trace */ }
 }
 const noted = parsed.sort((a, b) => (b.revision || 0) - (a.revision || 0))[0] || null;
 const cached = state?.values?.['lead-state:' + state?.leadId] || null;
 if (cached?.leadId && (!noted || (cached.revision || 0) >= (noted.revision || 0))) return cached;
 return noted;
}
function availabilityReport(saved) {
 const item = saved?.schedule?.availability;
 if (!item) return null;
 return {
  queried: !!item.queried,
  kind: item.kind || '',
  clarification: item.clarification || '',
  error: item.error || '',
  note: item.note || '',
  searched: item.searched || [],
  openings: (item.openings || []).map(slot => ({label: slot.label || '', start: slot.start || '', minutes: slot.minutes})),
  more: !!item.more,
  partial: !!item.partial,
  calls: item.calls || [],
  exception: item.exception || '',
  timezone: item.timezone || '',
  at: item.at || '',
 };
}
function understoodFrom(saved) {
 const verified = saved?.verified || {};
 const name = verified.name || {};
 const preference = verified.preference || null;
 return {
  service: verified.service || '',
  name: name.display || [name.firstName, name.lastName].filter(Boolean).join(' '),
  phone: verified.phone || '',
  email: verified.email || '',
  phoneRefused: !!verified.phoneRefused,
  emailRefused: !!verified.emailRefused,
  preference: preference ? {date: preference.date || '', minutes: preference.minutes ?? null} : null,
  offers: (verified.offers || []).map(offer => ({label: offer.label || '', start: offer.start || ''})),
 };
}
function publicWrite(entry) {
 const payload = entry.purpose === 'notes-write' && typeof entry.payload?.body === 'string' && entry.payload.body.includes(statePrefix)
  ? {...entry.payload, body: statePrefix + '<session state omitted from the trace>'}
  : entry.payload;
 return {method: entry.method, route: entry.route, purpose: entry.purpose, payload, disposition: entry.disposition, message: entry.message, syntheticId: entry.syntheticId || ''};
}
function calendarReport(reads) {
 const calls = reads.filter(read => ['calendar-read', 'schedule-search', 'events-read', 'free-slots-read'].includes(read.purpose));
 const failed = calls.find(call => call.error);
 return {
  queried: calls.length > 0,
  timezone: calls.find(call => call.timezone)?.timezone || '',
  calls,
  error: failed ? failed.error : '',
 };
}
export function describeTransportEntry(entry) {
 if (!entry) return {transport: 'live'};
 if (entry.disposition) {
  const simulated = entry.disposition === 'simulated';
  const blocked = entry.disposition === 'blocked' || entry.disposition === 'rejected';
  const status = Number.isInteger(entry.status) && entry.status > 0 ? entry.status : (simulated || entry.disposition === 'live' ? 200 : 0);
  return {disposition: entry.disposition, transport: simulated ? 'simulated' : blocked ? 'blocked' : 'live', status, error: entry.message || ''};
 }
 const simulated = entry.source === 'simulated';
 return {transport: simulated ? 'simulated' : 'live', status: Number.isInteger(entry.status) ? entry.status : 0, error: entry.error || ''};
}
export function transportMode(trace, cursor) {
 const write = trace.writes.length > cursor.writes ? trace.writes.at(-1) : null;
 const read = trace.reads.length > cursor.reads ? trace.reads.at(-1) : null;
 cursor.writes = trace.writes.length;
 cursor.reads = trace.reads.length;
 return describeTransportEntry(write || read);
}
function jobError(state) {
 const jobs = Object.entries(state.values).filter(([key]) => key.startsWith('agent-job:')).map(([, value]) => value);
 return jobs.sort((a, b) => String(b.created || '').localeCompare(String(a.created || '')))[0]?.error || '';
}

function pendingReport(saved) {
 const schedule = saved?.schedule;
 const preview = schedule?.preview;
 if (schedule?.phase !== 'awaiting-approval' || !preview) return null;
 const understood = understoodFrom(saved);
 return {
  pendingKey: schedule.pendingKey || '',
  leadId: saved?.leadId || '',
  contactId: preview.contactId || '',
  contactName: understood.name || '',
  phone: understood.phone || '',
  email: understood.email || '',
  service: preview.service || '',
  calendarId: preview.calendarId || '',
  purpose: preview.purpose || '',
  purposeLabel: preview.purpose === 'consultation' ? 'consultation' : 'drop-off',
  start: preview.start || '',
  end: preview.end || '',
  when: preview.start ? formatWhen(preview.start) : '',
  endWhen: preview.end ? formatWhen(preview.end) : '',
  timezone: preview.timezone || 'America/New_York',
 };
}
async function confirmCreated(state, result, api) {
 if (state.mode !== 'real' || result?.status !== 'created' || !result.appointmentId) return result;
 const check = await verifyCreatedAppointment(api, result);
 const ghlId = result.appointmentId;
 const key = Object.keys(state.values).find(item => item.startsWith('booking:') && state.values[item]?.appointmentId === ghlId) || '';
 const saved = key ? state.values[key] : result;
 state.realBooking = {
  pendingKey: key,
  leadId: saved.leadId || state.leadId,
  contactId: saved.contactId || result.contactId || '',
  calendarId: saved.calendarId || result.calendarId || '',
  service: SERVICES[saved.serviceKey || result.serviceKey]?.name || saved.serviceKey || result.serviceKey || '',
  purpose: saved.purpose || result.purpose || '',
  start: saved.start || result.start || '',
  end: saved.end || result.end || '',
  ghlId,
  verified: !!check.ok,
  error: check.error || '',
  link: check.link || '',
  httpStatus: check.httpStatus || 0,
  durationMs: check.durationMs || 0,
 };
 if (check.ok) return {...result, verified: true, link: check.link || ''};
 const reason = 'The appointment was not verified in GoHighLevel. ' + (check.error || 'The read-back did not match.');
 return {...result, status: 'uncertain', appointmentId: '', verified: false, heldId: ghlId, reason, error: reason};
}
function loadPricing() {
 return JSON.parse(readFileSync(new URL('../yelp-agent/pricing.json', import.meta.url), 'utf8'));
}
/**
 * @param {object} state
 * @param {{text?: string, token?: string, fetchImpl?: typeof fetch, complete?: (messages: unknown) => Promise<string>, draft?: (input: {messages: unknown}) => Promise<unknown>, lookupWebsite?: (question: string) => Promise<Array<{url: string, quote: string}>>, pricing?: string, now?: () => string, pause?: () => Promise<void>, deployment?: string, beforeCommit?: (request: {start?: string}) => Promise<void>}} [options]
 */
export async function runTestTurn(state, {text, token, fetchImpl, complete, draft, lookupWebsite, pricing, now = () => new Date().toISOString(), pause = async () => {}, deployment = '', beforeCommit} = {}) {
 if (!state?.leadId?.startsWith('simlead')) throw Error('The test session is missing its synthetic lead.');
 if (!token) throw Error('GoHighLevel is not connected.');
 const trace = {reads: [], writes: []};
 const cursor = {reads: 0, writes: 0};
 const permit = {appointment: state.mode === 'real', cancelId: '', contactId: ''};
 const transport = createRestrictedTransport({mode: state.mode, outcome: state.outcome, overlay: state.overlay, trace, fetchImpl, permit, now});
 const api = ghlClient(token, transport);
 const store = bindSessionStore(state);
 let activityRecord = null;
 const workflow = createWorkflow({api, store, pricing: pricing || loadPricing(), mode: 'production', complete, draft, lookupWebsite, now, pause, activityScope: 'test:' + state.id, activityDeployment: deployment, holdBooking: false, beforeCommit, afterCommit: (result, recorded) => confirmCreated(state, result, recorded), callSource: () => transportMode(trace, cursor), onActivity: record => { activityRecord = record; }});
 const eventId = 'simevent' + String(++state.eventCount) + randomBytes(4).toString('hex');
 const event = {businessId: BUSINESS, leadId: state.leadId, eventId, userType: 'CONSUMER', text: String(text || ''), at: now()};
 let prepared = null;
 let thrown = '';
 try { prepared = await workflow.prepare(event); }
 catch (error) { thrown = error instanceof Error ? error.message : 'The test turn stopped.'; }
 let reply = '';
 let delivery = {yelp: 'not-sent', email: false, sms: false, zapier: false, followUpScheduled: false, simulatedReceipt: false};
 if (prepared && prepared.action !== 'reply' && !thrown) thrown = prepared.reason || 'This turn did not produce a customer reply.';
 if (prepared?.action === 'reply') {
  try {
   const plan = JSON.parse(prepared.plan_json);
   reply = plan.reply || '';
   const authorized = await workflow.authorize(plan.job_key);
   if (authorized.action === 'reply') {
    await workflow.finish({leadId: state.leadId, eventId, contactId: prepared.contact_id, reply: authorized.reply, yelpSuccess: true, yelpMessageId: 'simyelp' + eventId});
    reply = authorized.reply || reply;
    delivery = {yelp: 'simulated', email: false, sms: false, zapier: false, followUpScheduled: false, simulatedReceipt: true};
   } else delivery = {...delivery, yelp: 'not-sent', reason: authorized.reason || 'Send stopped for this turn'};
  } catch (error) {
   thrown = thrown || (error instanceof Error ? error.message : 'The simulated delivery could not be recorded.');
  }
 }
 const saved = latestState(state);
 const schedule = saved?.schedule || null;
 const appointmentId = schedule?.appointment?.id || '';
 const simulatedBooking = isSyntheticId(appointmentId);
 const replyFailure = schedule?.replyFailure || null;
 const storedError = jobError(state);
 const error = /held for internal review/.test(thrown) && storedError ? storedError : thrown;
 const ghlFailure = schedule?.diagnostics?.kind === 'ghl-error' ? (schedule.diagnostics.summary || schedule.detail || '') : (jobError(state) || '');
 const writes = trace.writes.map(publicWrite);
 const reads = trace.reads.map(read => ({...read}));
 const pendingBooking = pendingReport(saved);
 const liveAppointment = writes.some(write => write.purpose === 'appointment-create' && write.disposition === 'live');
 const report = {
  leadId: state.leadId,
  eventId,
  version: VERSION,
  reply,
  simulatedBooking,
  noRealAppointment: !liveAppointment,
  pendingBooking,
  realBooking: state.realBooking || null,
  verifiedInGoHighLevel: !!state.realBooking?.verified,
  simulatedOutcome: simulatedBooking || writes.some(write => write.purpose === 'appointment-create' && write.disposition === 'simulated'),
  understood: understoodFrom(saved),
  availability: availabilityReport(saved),
  calendar: calendarReport(reads),
  reads,
  writes,
  replyFailure,
  ghlFailure: ghlFailure && ghlFailure !== replyFailure?.summary ? ghlFailure : (schedule?.phase === 'failed' || schedule?.phase === 'uncertain' ? schedule.detail || ghlFailure : ghlFailure),
  delivery,
  error,
  evidence: {
   local: ['session store', 'write interception', 'reply generation'],
   liveReads: reads.filter(read => read.source === 'live' || read.source === 'live+simulated').map(read => read.purpose),
   simulatedReads: reads.filter(read => read.source !== 'live').map(read => ({purpose: read.purpose, source: read.source})),
   simulatedWrites: writes.filter(write => write.disposition === 'simulated').map(write => write.route),
   blockedWrites: writes.filter(write => write.disposition === 'blocked').map(write => write.route),
   note: state.mode === 'real'
    ? 'Calendar reads are live. Confirming a selected time in this chat creates the appointment through the same booking function as production, then reads it back before the reply says it is booked. No Yelp message is sent.'
    : 'Live rows are real GoHighLevel reads. Simulated appointment responses are not proof that GoHighLevel accepted a booking. No real appointment exists.',
  },
 };
 state.turns.push({at: now(), eventId, text: String(text || '').slice(0, 4000), reply, activityId: activityRecord?.id || '', simulatedBooking, error});
 if (state.turns.length > 30) state.turns.splice(0, state.turns.length - 30);
 report.activityId = activityRecord?.id || '';
 report.activity = activityRecord;
 return report;
}

export async function saveTestSession(db, state, now = new Date()) {
 await ensureAgentTestTable(db);
 state.expires = new Date(now.getTime() + SESSION_MS).toISOString();
 const body = JSON.stringify(state);
 if (body.length > 1500000) throw Error('This test session is too large. Start a new test.');
 await db.prepare('INSERT INTO agent_test_session(id, owner, expires, state_json) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner, expires=excluded.expires, state_json=excluded.state_json').bind(state.id, state.owner, state.expires, body).run();
}
export async function loadTestSession(db, id, owner, now = new Date()) {
 await ensureAgentTestTable(db);
 await db.prepare('DELETE FROM agent_test_session WHERE expires < ?').bind(now.toISOString()).run();
 if (!/^ats[a-f0-9]{24}$/.test(String(id || ''))) return null;
 const row = await db.prepare('SELECT state_json FROM agent_test_session WHERE id=? AND owner=?').bind(id, owner).first();
 if (!row?.state_json) return null;
 const state = JSON.parse(row.state_json);
 if (!state?.leadId?.startsWith('simlead') || state.owner !== owner) return null;
 return state;
}
export async function deleteTestSession(db, id, owner) {
 await ensureAgentTestTable(db);
 if (!/^ats[a-f0-9]{24}$/.test(String(id || ''))) return;
 await db.prepare('DELETE FROM agent_test_session WHERE id=? AND owner=?').bind(id, owner).run();
 try { await deleteActivityScope(db, 'test:' + id); }
 catch { /* activity storage is separate from the session row */ }
}
