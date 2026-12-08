import {commitBooking, normalizeEvent} from '../ghl-booking.mjs';
import {formatWhen, serviceByCalendar} from '../scheduling.mjs';
import {TEST_CONTACT_TAG} from './guard.mjs';
import {bindSessionStore, saveTestSession} from './run.mjs';

export const REAL_BOOKING_DISCLOSURE = 'Appointment notifications are off for this request (toNotify: false). A GoHighLevel calendar workflow or reminder can still send a text or email. This test does not change those workflows or any account setting.';
export const TEST_BOOKING_TABLE = `CREATE TABLE IF NOT EXISTS agent_test_booking (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  session_id TEXT NOT NULL,
  pending_key TEXT NOT NULL,
  lead_id TEXT NOT NULL DEFAULT '',
  ghl_id TEXT NOT NULL DEFAULT '',
  contact_id TEXT NOT NULL,
  calendar_id TEXT NOT NULL,
  service TEXT NOT NULL,
  purpose TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  last_http INTEGER NOT NULL DEFAULT 0,
  last_ms INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
)`;

const KEY = /^booking:[a-f0-9]{64}$/;

function clean(value) {
 return String(value || '').replace(/bearer\s+\S+/ig, '').replace(/\s+/g, ' ').trim().slice(0, 300);
}
function httpError(message, status) {
 const error = new Error(message);
 error.status = status;
 return error;
}
function sameInstant(left, right) {
 const a = Date.parse(left || '');
 const b = Date.parse(right || '');
 return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 60000;
}
function linkFrom(data) {
 const found = [data?.url, data?.appointment?.url, data?.event?.url, data?.appointmentUrl].find(value => typeof value === 'string' && /^https:\/\//.test(value));
 return found || '';
}
function purposeLabel(purpose) {
 return purpose === 'consultation' ? 'consultation' : 'drop-off';
}
export function publicBooking(row) {
 if (!row) return null;
 const link = /^https:\/\//.test(row.link || '') ? row.link : '';
 return {
  id: row.id,
  sessionId: row.session_id,
  ghlId: row.ghl_id || '',
  contactId: row.contact_id || '',
  calendarId: row.calendar_id || '',
  service: row.service || '',
  purpose: row.purpose || '',
  purposeLabel: purposeLabel(row.purpose),
  start: row.start_time || '',
  end: row.end_time || '',
  when: row.start_time ? formatWhen(row.start_time) : '',
  endWhen: row.end_time ? formatWhen(row.end_time) : '',
  timezone: 'America/New_York',
  status: row.status || '',
  detail: row.detail || '',
  link,
  httpStatus: row.last_http || 0,
  durationMs: row.last_ms || 0,
  updatedAt: row.updated_at || '',
  notification: row.status === 'awaiting-approval' ? REAL_BOOKING_DISCLOSURE : '',
 };
}
export async function ensureTestBookingTable(db) {
 await db.prepare(TEST_BOOKING_TABLE).run();
 await db.prepare('CREATE INDEX IF NOT EXISTS agent_test_booking_owner ON agent_test_booking(owner, updated_at)').run();
}
async function readRow(db, id, owner) {
 return db.prepare('SELECT * FROM agent_test_booking WHERE id=? AND owner=?').bind(id, owner).first();
}
async function writeRow(db, row) {
 const detail = clean(row.detail);
 const link = /^https:\/\//.test(row.link || '') ? row.link : '';
 await db.prepare(`INSERT INTO agent_test_booking(id, owner, session_id, pending_key, lead_id, ghl_id, contact_id, calendar_id, service, purpose, start_time, end_time, status, detail, link, last_http, last_ms, updated_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT(id) DO UPDATE SET owner=excluded.owner, session_id=excluded.session_id, pending_key=excluded.pending_key, lead_id=excluded.lead_id, ghl_id=excluded.ghl_id, contact_id=excluded.contact_id, calendar_id=excluded.calendar_id, service=excluded.service, purpose=excluded.purpose, start_time=excluded.start_time, end_time=excluded.end_time, status=excluded.status, detail=excluded.detail, link=excluded.link, last_http=excluded.last_http, last_ms=excluded.last_ms, updated_at=excluded.updated_at`)
  .bind(row.id, row.owner, row.sessionId, row.pendingKey, row.leadId || '', row.ghlId || '', row.contactId || '', row.calendarId || '', row.service || '', row.purpose || '', row.start || '', row.end || '', row.status, detail, link, row.httpStatus || 0, row.durationMs || 0, row.updatedAt).run();
}
function fromPending(state, pending, extra) {
 return {
  id: pending.pendingKey,
  owner: state.owner,
  sessionId: state.id || pending.sessionId || '',
  pendingKey: pending.pendingKey,
  leadId: pending.leadId || '',
  ghlId: extra.ghlId || '',
  contactId: pending.contactId,
  calendarId: pending.calendarId || pending.preview?.calendarId || '',
  service: pending.preview?.service || pending.serviceKey || '',
  purpose: pending.purpose,
  start: pending.start,
  end: pending.end || pending.preview?.end || '',
  status: extra.status,
  detail: extra.detail || '',
  link: extra.link || '',
  httpStatus: extra.httpStatus || 0,
  durationMs: extra.durationMs || 0,
  updatedAt: extra.updatedAt,
 };
}
export async function listTestBookings(db, owner) {
 await ensureTestBookingTable(db);
 const result = await db.prepare('SELECT * FROM agent_test_booking WHERE owner=? ORDER BY updated_at DESC LIMIT 40').bind(owner).all();
 return (result?.results || result || []).map(publicBooking);
}
export async function saveAwaitingBooking(db, state, preview, now = new Date()) {
 if (!preview?.pendingKey || state?.mode !== 'real' || !KEY.test(preview.pendingKey)) return listTestBookings(db, state?.owner || '');
 await ensureTestBookingTable(db);
 const stamp = now.toISOString();
 const current = await readRow(db, preview.pendingKey, state.owner);
 if (current?.ghl_id) return listTestBookings(db, state.owner);
 await writeRow(db, {
  id: preview.pendingKey,
  owner: state.owner,
  sessionId: state.id,
  pendingKey: preview.pendingKey,
  leadId: preview.leadId || '',
  ghlId: '',
  contactId: preview.contactId,
  calendarId: preview.calendarId,
  service: preview.service,
  purpose: preview.purpose,
  start: preview.start,
  end: preview.end,
  status: 'awaiting-approval',
  detail: 'Waiting for Create real test appointment. Chat text did not authorize a write.',
  link: '',
  httpStatus: 0,
  durationMs: 0,
  updatedAt: stamp,
 });
 await db.prepare(`UPDATE agent_test_booking SET status='not-attempted', detail='A later turn replaced this slot. Nothing was created.', updated_at=? WHERE owner=? AND session_id=? AND status='awaiting-approval' AND id!=?`).bind(stamp, state.owner, state.id, preview.pendingKey).run();
 return listTestBookings(db, state.owner);
}
export async function verifyAppointment(api, expected) {
 const started = Date.now();
 let data;
 try { data = await api('/calendars/events/appointments/' + encodeURIComponent(expected.appointmentId)); }
 catch (error) {
  return {ok: false, error: clean(error?.ghlMessage || error?.message || 'The appointment read failed.'), link: '', httpStatus: error?.status || 0, durationMs: Date.now() - started};
 }
 const event = normalizeEvent(data.appointment || data.event || data, expected.calendarId);
 const problems = [];
 if (event.id !== expected.appointmentId) problems.push('id');
 if (event.contactId !== expected.contactId) problems.push('contact');
 if (event.calendarId !== expected.calendarId) problems.push('calendar');
 if (!sameInstant(event.start, expected.start)) problems.push('start');
 if (!sameInstant(event.end, expected.end)) problems.push('end');
 if (String(event.status || '').toLowerCase() !== 'confirmed') problems.push('status');
 return {ok: problems.length === 0, error: problems.length ? `Read back from GoHighLevel but the ${problems.join(', ')} did not match.` : '', link: linkFrom(data), httpStatus: 200, durationMs: Date.now() - started, status: event.status || ''};
}
function durableStore(state, persist) {
 const inner = bindSessionStore(state);
 return {...inner, async set(key, value) {
  await inner.set(key, value);
  if (String(key).startsWith('booking:') && ['pending', 'created', 'uncertain'].includes(value?.status)) await persist();
 }};
}
async function rememberVerified(db, state, pending, result, check, now) {
 const status = check.ok ? 'verified' : 'verification-pending';
 const detail = check.ok ? 'Verified in GoHighLevel.' : `Created; verification pending. ${check.error || 'The appointment was not read back.'}`;
 await writeRow(db, fromPending(state, {...pending, pendingKey: pending.pendingKey || result.pendingKey}, {ghlId: result.appointmentId, status, detail, link: check.link || '', httpStatus: check.httpStatus, durationMs: check.durationMs, updatedAt: now.toISOString()}));
 await saveTestSession(db, state, now);
 return readRow(db, pending.pendingKey, state.owner);
}
function approvalSource(state, pending, existing) {
 const calendarId = pending?.calendarId || pending?.preview?.calendarId || existing?.calendar_id || '';
 const service = serviceByCalendar(calendarId);
 return {
  pendingKey: pending?.pendingKey || existing?.pending_key || pendingKeyOf(existing, pending),
  leadId: pending?.leadId || state?.leadId || existing?.lead_id || '',
  contactId: pending?.contactId || existing?.contact_id || '',
  serviceKey: pending?.serviceKey || service?.key || '',
  purpose: pending?.purpose || existing?.purpose || '',
  start: pending?.start || existing?.start_time || '',
  end: pending?.end || pending?.preview?.end || existing?.end_time || '',
  calendarId,
  preview: pending?.preview || {service: existing?.service || service?.name || '', calendarId, end: existing?.end_time || ''},
  sessionId: state?.id || existing?.session_id || '',
 };
}
function pendingKeyOf(existing, pending) {
 return pending?.pendingKey || existing?.id || '';
}
export async function approveTestBooking({db, state, pendingKey, api, now = new Date()}) {
 if (!state?.owner) throw httpError('That approval is not valid. No appointment was created.', 400);
 if (!KEY.test(String(pendingKey || ''))) throw httpError('That approval is not valid. No appointment was created.', 400);
 await ensureTestBookingTable(db);
 const existing = await readRow(db, pendingKey, state.owner);
 const pending = state.values?.[pendingKey] || null;
 const source = approvalSource(state, pending, existing);
 source.pendingKey = pendingKey;
 if (existing?.ghl_id) {
  const check = await verifyAppointment(api, {appointmentId: existing.ghl_id, contactId: existing.contact_id, calendarId: existing.calendar_id, start: existing.start_time, end: existing.end_time});
  const status = check.ok ? 'verified' : 'verification-pending';
  await writeRow(db, fromPending(state, source, {ghlId: existing.ghl_id, status, detail: check.ok ? 'Verified in GoHighLevel.' : `Created; verification pending. ${check.error}`, link: check.link || existing.link, httpStatus: check.httpStatus, durationMs: check.durationMs, updatedAt: now.toISOString()}));
  return {booking: publicBooking(await readRow(db, pendingKey, state.owner)), bookings: await listTestBookings(db, state.owner)};
 }
 if (state.mode !== 'real') throw httpError('Real booking test is not the active mode. No appointment was created.', 409);
 if (!source.contactId || !source.serviceKey || !source.purpose || !source.start || !source.leadId) throw httpError('Nothing is waiting for approval in this test. No appointment was created.', 409);
 if (!state.values) state.values = {};
 if (!state.values[pendingKey]) state.values[pendingKey] = {status: 'uncertain', pendingKey, leadId: source.leadId, contactId: source.contactId, serviceKey: source.serviceKey, purpose: source.purpose, start: source.start, end: source.end, calendarId: source.calendarId};
 const current = state.values[pendingKey];
 if (existing?.status === 'in-progress' && (!current.status || current.status === 'awaiting-approval' || current.status === 'in-progress')) {
  state.values[pendingKey] = {...current, status: 'uncertain', pendingKey, leadId: source.leadId, contactId: source.contactId, serviceKey: source.serviceKey, purpose: source.purpose, start: source.start, end: source.end, calendarId: source.calendarId};
 }
 const open = await db.prepare(`SELECT COUNT(*) AS n FROM agent_test_booking WHERE owner=? AND ghl_id!='' AND status!='canceled'`).bind(state.owner).first();
 if (Number(open?.n) >= 20) throw httpError('Cancel an existing test appointment before creating another. No appointment was created.', 409);
 const contact = await api('/contacts/' + encodeURIComponent(source.contactId));
 const tags = contact?.contact?.tags || contact?.tags || [];
 if (!tags.includes(TEST_CONTACT_TAG)) throw httpError('That contact is not the designated test contact. No appointment was created.', 409);
 await writeRow(db, fromPending(state, source, {status: 'in-progress', detail: 'Appointment request is in progress.', updatedAt: now.toISOString()}));
 const store = durableStore(state, () => saveTestSession(db, state, now));
 let result;
 try {
  result = await commitBooking({api, store, request: {leadId: source.leadId, contactId: source.contactId, serviceKey: source.serviceKey, purpose: source.purpose, start: source.start, holdUntilApproved: false}, now});
 } catch (error) {
  const saved = state.values?.[pendingKey];
  if (saved?.status === 'created' && saved.appointmentId) {
   const check = await verifyAppointment(api, {appointmentId: saved.appointmentId, contactId: source.contactId, calendarId: source.calendarId, start: source.start, end: source.end});
   const row = await rememberVerified(db, state, source, {appointmentId: saved.appointmentId}, check, now);
   return {booking: publicBooking(row), bookings: await listTestBookings(db, state.owner)};
  }
  await writeRow(db, fromPending(state, source, {status: 'uncertain', detail: `Uncertain. ${clean(error?.message || 'The appointment request stopped before a result.')} Reconcile before trying again.`, updatedAt: now.toISOString()}));
  return {booking: publicBooking(await readRow(db, pendingKey, state.owner)), bookings: await listTestBookings(db, state.owner)};
 }
 if (result?.status === 'busy') return {booking: publicBooking(await readRow(db, pendingKey, state.owner)), bookings: await listTestBookings(db, state.owner)};
 if (result?.status === 'created' && result.appointmentId) {
  await writeRow(db, fromPending(state, source, {ghlId: result.appointmentId, status: 'verification-pending', detail: `Created appointment ${result.appointmentId}. Read-back has not passed.`, updatedAt: now.toISOString()}));
  await saveTestSession(db, state, now);
  const check = await verifyAppointment(api, {appointmentId: result.appointmentId, contactId: source.contactId, calendarId: source.calendarId || result.calendarId, start: result.start || source.start, end: result.end || source.end});
  const row = await rememberVerified(db, state, source, result, check, now);
  return {booking: publicBooking(row), bookings: await listTestBookings(db, state.owner)};
 }
 const failed = result?.status === 'uncertain' ? 'uncertain' : 'failed';
 const detail = result?.status === 'uncertain' ? (result.reason || 'The appointment request timed out and no matching appointment was found.') : (result?.error || result?.reason || 'The appointment was not created.');
 await writeRow(db, fromPending(state, source, {status: failed, detail, updatedAt: now.toISOString()}));
 await saveTestSession(db, state, now);
 return {booking: publicBooking(await readRow(db, pendingKey, state.owner)), bookings: await listTestBookings(db, state.owner)};
}
async function canceledStatus(api, id) {
 const started = Date.now();
 try {
  const data = await api('/calendars/events/appointments/' + encodeURIComponent(id));
  const event = normalizeEvent(data.appointment || data.event || data, '');
  const ok = /^(cancelled|canceled)$/i.test(event.status || '');
  return {ok, error: ok ? '' : `GoHighLevel still reports ${event.status || 'an active status'}.`, link: linkFrom(data), httpStatus: 200, durationMs: Date.now() - started};
 } catch (error) {
  return {ok: false, error: clean(error?.ghlMessage || error?.message || 'The appointment read failed.'), link: '', httpStatus: error?.status || 0, durationMs: Date.now() - started};
 }
}
export async function cancelTestBooking({db, owner, bookingId, api, permit, now = new Date()}) {
 if (!KEY.test(String(bookingId || ''))) throw httpError('That cancel request is not a test appointment. No appointment was changed.', 400);
 await ensureTestBookingTable(db);
 const row = await readRow(db, bookingId, owner);
 if (!row?.ghl_id) throw httpError('That appointment was not created by this test. No appointment was changed.', 404);
 if (row.status === 'canceled') return {booking: publicBooking(row), bookings: await listTestBookings(db, owner)};
 if (permit) permit.cancelId = row.ghl_id;
 const stamp = now.toISOString();
 let putError = '';
 let putStatus = 0;
 const started = Date.now();
 try { await api('/calendars/events/appointments/' + encodeURIComponent(row.ghl_id), 'PUT', {appointmentStatus: 'cancelled'}); }
 catch (error) {
  putError = clean(error?.ghlMessage || error?.message || 'Cancel failed.');
  putStatus = error?.status || 0;
 }
 if (putError) {
  await writeRow(db, {...fromPending({owner, id: row.session_id}, {pendingKey: row.pending_key, contactId: row.contact_id, calendarId: row.calendar_id, purpose: row.purpose, start: row.start_time, end: row.end_time, preview: {service: row.service}}, {ghlId: row.ghl_id, status: 'cancel-failed', detail: `Cancel failed. ${putError}`, link: row.link, httpStatus: putStatus, durationMs: Date.now() - started, updatedAt: stamp})});
  return {booking: publicBooking(await readRow(db, bookingId, owner)), bookings: await listTestBookings(db, owner)};
 }
 const check = await canceledStatus(api, row.ghl_id);
 const status = check.ok ? 'canceled' : 'cancel-failed';
 const detail = check.ok ? 'Canceled in GoHighLevel.' : `Cancel failed. ${check.error}`;
 await writeRow(db, {...fromPending({owner, id: row.session_id}, {pendingKey: row.pending_key, contactId: row.contact_id, calendarId: row.calendar_id, purpose: row.purpose, start: row.start_time, end: row.end_time, preview: {service: row.service}}, {ghlId: row.ghl_id, status, detail, link: check.link || row.link, httpStatus: check.httpStatus, durationMs: check.durationMs, updatedAt: stamp})});
 return {booking: publicBooking(await readRow(db, bookingId, owner)), bookings: await listTestBookings(db, owner)};
}
