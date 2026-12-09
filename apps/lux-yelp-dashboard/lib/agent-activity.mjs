import {randomBytes} from 'node:crypto';

export const TRACE_VERSION = 'activity-1';
export const ACTIVITY_KEEP = 40;
export const ACTIVITY_DAYS = 14;
export const ACTIVITY_SQL = [
`CREATE TABLE IF NOT EXISTS agent_activity (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  event_id TEXT NOT NULL,
  at TEXT NOT NULL,
  summary_json TEXT NOT NULL
)`,
`CREATE INDEX IF NOT EXISTS agent_activity_scope ON agent_activity(scope, at)`,
`CREATE INDEX IF NOT EXISTS agent_activity_event ON agent_activity(scope, event_id)`,
`CREATE TABLE IF NOT EXISTS agent_activity_detail (
  id TEXT PRIMARY KEY,
  detail_json TEXT NOT NULL
)`,
];

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE = /(?:\+?1[\s.-]*)?(?:\(\d{3}\)|\d{3})[\s.-]*\d{3}[\s.-]*\d{4}/g;
const SECRET = /(?:bearer|token|api[_-]?key|authorization|secret|password)\s*[:=]?\s*[A-Za-z0-9._~+/-]{8,}/gi;

export function redact(value) {
 return String(value ?? '').replace(SECRET, '[secret]').replace(EMAIL, '[email]').replace(PHONE, '[phone]').slice(0, 500);
}
function allowQuery(path) {
 const query = String(path || '').split('?')[1] || '';
 const kept = new URLSearchParams();
 const source = new URLSearchParams(query);
 for (const key of ['calendarId', 'startTime', 'endTime', 'startDate', 'endDate', 'timezone', 'locationId']) {
  const value = source.get(key);
  if (value) kept.set(key, value.slice(0, 80));
 }
 return kept.toString();
}
function allowBody(body) {
 if (!body || typeof body !== 'object') return {};
 const kept = {};
 for (const key of ['calendarId', 'locationId', 'startTime', 'endTime', 'appointmentStatus', 'toNotify', 'title']) if (body[key] != null) kept[key] = body[key];
 if (typeof body.description === 'string' && /^luxPurpose=/.test(body.description)) kept.description = body.description;
 if (body.contactId) kept.contact = 'present';
 if (body.phone) kept.phone = 'present';
 if (body.email) kept.email = 'present';
 return kept;
}
export function sanitizeRequest(path, method, body) {
 let parsed = body;
 if (typeof body === 'string') {
  try { parsed = JSON.parse(body); }
  catch { parsed = {}; }
 }
 return {method: method || 'GET', route: String(path || '').split('?')[0].slice(0, 180), query: allowQuery(path), body: allowBody(parsed)};
}
function callName(route, method) {
 if (route === '/calendars/events/appointments') return 'Appointment request';
 if (/^\/calendars\/events\/appointments\/[^/]+$/.test(route)) return method === 'PUT' ? 'Appointment cancel' : 'Appointment read';
 if (/\/free-slots$/.test(route)) return 'Free slots';
 if (route === '/calendars/events') return 'Calendar events';
 if (route === '/calendars/schedules/search') return 'Schedule search';
 if (/^\/calendars\/[^/]+$/.test(route)) return 'Calendar';
 if (route === '/contacts/search') return 'Contact search';
 if (/\/notes$/.test(route)) return 'Contact notes';
 if (/\/tasks$/.test(route)) return 'Contact task';
 if (/\/tags$/.test(route)) return 'Contact tags';
 if (/^\/contacts\/?$/.test(route) || /^\/contacts\/[^/]+$/.test(route)) return method === 'GET' ? 'Contact read' : 'Contact write';
 return method + ' ' + route;
}
function errorText(error) {
 if (!error) return '';
 return redact(error.ghlMessage || error.message || error);
}

export function createActivity({scope, eventId, agentVersion, at, deployment = ''}) {
 const id = 'act' + randomBytes(12).toString('hex');
 const stamp = at || new Date().toISOString();
 const state = {understood: null, reply: null, steps: [], caught: false};
 const push = step => {
  state.steps.push(step);
  if (state.steps.length > 80) state.steps.splice(0, state.steps.length - 80);
 };
 return {
  id,
  understand(value = {}) {
   const minutes = Number.isInteger(value.minutes) ? value.minutes : null;
   state.understood = {
    ok: !!value.ok,
    intent: String(value.intent || 'none').slice(0, 40),
    service: String(value.service || '').slice(0, 40),
    date: String(value.date || '').slice(0, 20),
    minutes,
    phonePresent: !!value.phonePresent,
    emailPresent: !!value.emailPresent,
    selection: !!value.selection,
    reserve: !!value.reserve,
   };
  },
  step(value = {}) {
   push({
    at: value.at || new Date().toISOString(),
    name: String(value.name || 'step').slice(0, 80),
    kind: String(value.kind || 'step').slice(0, 40),
    outcome: String(value.outcome || 'not-attempted').slice(0, 40),
    booking: String(value.booking || 'not-attempted').slice(0, 40),
    transport: String(value.transport || 'none').slice(0, 40),
    httpStatus: Number.isInteger(value.httpStatus) ? value.httpStatus : null,
    durationMs: Number.isFinite(value.durationMs) ? Math.max(0, Math.round(value.durationMs)) : 0,
    freshRequest: !!value.freshRequest,
    repeatedStored: !!value.repeatedStored,
    result: redact(value.result || ''),
    reason: redact(value.reason || ''),
    error: redact(value.error || ''),
    request: value.request && typeof value.request === 'object' ? value.request : {},
   });
  },
  reply(value = {}) {
   state.reply = {source: String(value.source || 'model').slice(0, 40), trigger: redact(value.trigger || '')};
  },
  caught(where, error) {
   if (state.caught) return;
   state.caught = true;
   this.step({name: where || 'exception', kind: 'exception', outcome: 'failed', booking: 'not-attempted', transport: 'none', result: 'Caught exception', error: errorText(error), request: {where: String(where || '')}});
  },
  early(where, reason) {
   this.step({name: where || 'return', kind: 'stop', outcome: 'not-attempted', booking: 'not-attempted', transport: 'none', result: 'Stopped before an appointment request', reason: reason || '', request: {}});
  },
  export() {
   const booking = [...state.steps].reverse().find(step => step.kind === 'booking') || null;
   const record = {
    id,
    scope: String(scope || '').slice(0, 160),
    eventId: String(eventId || '').slice(0, 220),
    at: stamp,
    agentVersion: String(agentVersion || '').slice(0, 80),
    traceVersion: TRACE_VERSION,
    deployment: String(deployment || '').slice(0, 80),
    understood: state.understood,
    reply: state.reply || {source: '', trigger: ''},
    booking: booking?.booking || 'not-attempted',
    steps: state.steps,
   };
   let detail = JSON.stringify(record);
   if (detail.length > 24000) {
    record.steps = record.steps.filter(step => step.kind === 'booking' || step.kind === 'availability' || step.kind === 'appointment-request' || step.kind === 'exception' || step.kind === 'stop' || step.kind === 'reply' || (step.kind === 'ghl' && (step.outcome === 'failed' || step.outcome === 'blocked'))).slice(-20);
    record.truncated = true;
    detail = JSON.stringify(record).slice(0, 24000);
   }
   return record;
  },
 };
}

export async function recordGhlCall(api, activity, path, method = 'GET', body, callSource) {
 const started = Date.now();
 const route = String(path || '').split('?')[0];
 let data;
 let error = null;
 try { data = await api(path, method, body); }
 catch (caught) { error = caught; }
 const source = typeof callSource === 'function' ? (callSource() || {}) : {};
 if (!activity) {
  if (error) throw error;
  return data;
 }
 const disposition = source.disposition || '';
 const transport = disposition === 'simulated' ? 'simulated' : disposition === 'blocked' || disposition === 'rejected' ? 'blocked' : (source.transport || 'live');
 const httpStatus = Number.isInteger(error?.status) ? error.status : (Number.isInteger(source.status) ? source.status : (error ? 0 : 200));
 const appointment = (method || 'GET').toUpperCase() === 'POST' && route === '/calendars/events/appointments';
 const failed = !!error || httpStatus >= 400;
 const outcome = disposition === 'blocked' || disposition === 'rejected' ? 'blocked' : failed ? 'failed' : appointment ? 'http-ok' : 'read';
 activity.step({
  name: callName(route, (method || 'GET').toUpperCase()),
  kind: appointment ? 'appointment-request' : 'ghl',
  outcome,
  booking: appointment ? (outcome === 'blocked' ? 'blocked' : failed ? 'failed' : 'not-attempted') : 'not-attempted',
  transport,
  httpStatus,
  durationMs: Date.now() - started,
  freshRequest: appointment && outcome !== 'blocked',
  result: appointment
   ? (outcome === 'blocked' ? 'Appointment request blocked before GoHighLevel accepted it.' : failed ? 'Appointment request failed.' : 'HTTP completed. This is not a booking result.')
   : (failed ? 'Request failed.' : 'Request completed.'),
  error: errorText(error) || redact(source.error || ''),
  request: sanitizeRequest(path, method, body),
 });
 if (error) throw error;
 return data;
}

async function runSql(db, sql, ...params) {
 const statement = db.prepare(sql);
 if (!params.length && typeof statement.run === 'function') return statement.run();
 return statement.bind(...params).run();
}
export async function ensureActivityTable(db) {
 for (const statement of ACTIVITY_SQL) await runSql(db, statement);
}
function rowsOf(result) {
 return result?.results || result || [];
}
export async function saveActivity(db, record) {
 if (!record?.id || !record.scope) return;
 await ensureActivityTable(db);
 const summary = JSON.stringify({booking: record.booking || 'not-attempted', replySource: record.reply?.source || '', steps: (record.steps || []).length, traceVersion: record.traceVersion || TRACE_VERSION});
 await runSql(db, 'INSERT INTO agent_activity(id, scope, event_id, at, summary_json) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET scope=excluded.scope, event_id=excluded.event_id, at=excluded.at, summary_json=excluded.summary_json', record.id, record.scope, record.eventId || '', record.at || new Date().toISOString(), summary);
 await runSql(db, 'INSERT INTO agent_activity_detail(id, detail_json) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET detail_json=excluded.detail_json', record.id, JSON.stringify(record));
 const cutoff = new Date(Date.now() - ACTIVITY_DAYS * 86400000).toISOString();
 const saved = rowsOf(await db.prepare('SELECT id, at FROM agent_activity WHERE scope=? ORDER BY at DESC').bind(record.scope).all());
 const drop = saved.filter((row, index) => row.id !== record.id && (index >= ACTIVITY_KEEP || String(row.at || '') < cutoff)).map(row => row.id);
 for (const id of drop) {
  await runSql(db, 'DELETE FROM agent_activity_detail WHERE id=?', id);
  await runSql(db, 'DELETE FROM agent_activity WHERE id=?', id);
 }
}
export async function loadActivity(db, {id, scope} = {}) {
 await ensureActivityTable(db);
 if (!/^act[a-f0-9]{24}$/.test(String(id || ''))) return null;
 const owner = await db.prepare('SELECT scope FROM agent_activity WHERE id=?').bind(id).first();
 if (!owner || (scope && owner.scope !== scope)) return null;
 const row = await db.prepare('SELECT detail_json FROM agent_activity_detail WHERE id=?').bind(id).first();
 if (!row?.detail_json) return null;
 return JSON.parse(row.detail_json);
}
export async function loadActivityByEvent(db, scope, eventId) {
 await ensureActivityTable(db);
 if (!scope || !eventId) return null;
 const row = await db.prepare('SELECT id FROM agent_activity WHERE scope=? AND event_id=? ORDER BY at DESC LIMIT 1').bind(scope, eventId).first();
 if (!row?.id) return null;
 return loadActivity(db, {id: row.id, scope});
}
export async function deleteActivityScope(db, scope) {
 await ensureActivityTable(db);
 const rows = rowsOf(await db.prepare('SELECT id FROM agent_activity WHERE scope=?').bind(scope).all());
 for (const row of rows) {
  await runSql(db, 'DELETE FROM agent_activity_detail WHERE id=?', row.id);
  await runSql(db, 'DELETE FROM agent_activity WHERE id=?', row.id);
 }
}
