import {env} from 'cloudflare:workers';
import {VERSION, fingerprint} from './yelp-agent/agent.mjs';
import {draftWithNotes} from '../chatbot/draft.mjs';
import {ANSWER_MODEL, openaiComplete} from '../chatbot/openai.mjs';
import {searchLuxWebsite} from '../chatbot/website-search.mjs';
import {pricingNotes} from './pricing-notes';
import pricing from './yelp-agent/pricing.json';
import {OUTCOMES, createRestrictedTransport} from './agent-test/guard.mjs';
import {createTestSession, deleteTestSession, loadTestSession, runTestTurn, saveTestSession, transportMode} from './agent-test/run.mjs';
import {cleanExampleMessages, loadBookingExample, sessionHistory} from './booking-example.mjs';
import {REAL_BOOKING_DISCLOSURE, approveTestBooking, cancelTestBooking, ensureTestBookingTable, listTestBookings, saveAwaitingBooking, saveChatBooking} from './agent-test/bookings.mjs';
import {ghlClient} from './yelp-agent/ghl-client.mjs';
import {createActivity, loadActivity, recordGhlCall, saveActivity} from './agent-activity.mjs';

const json = (data: unknown, status = 200) => Response.json(data, {status, headers: {'Cache-Control': 'no-store'}});
type PreviewUser = {userId: string};
type PreviewBody = {op?: string; sessionId?: string; mode?: string; outcome?: string; text?: string; label?: string; activityId?: string; pendingKey?: string; bookingId?: string; confirm?: boolean; messages?: {role?: string; content?: string}[]};

function customerText(body: PreviewBody) {
 if (typeof body.text === 'string' && body.text.trim()) return body.text.trim();
 const last = Array.isArray(body.messages) ? body.messages.at(-1) : null;
 return last?.role === 'user' && typeof last.content === 'string' ? last.content.trim() : '';
}

// Dashboard session checks happen in the route. GHL credentials stay on the
// server. The restricted transport is the only GoHighLevel client for a test
// turn: live reads are allowlisted, and every mutation is intercepted.
export async function agentPreview(req: Request, user: PreviewUser) {
 if (req.method !== 'POST') return json({error: 'Method not allowed'}, 405);
 if (!req.headers.get('content-type')?.startsWith('application/json')) return json({error: 'JSON required'}, 415);
 const raw = await req.text();
 if (raw.length > 50000) return json({error: 'Test conversation is too long. Start a new test.'}, 413);
 let body: PreviewBody;
 try { body = JSON.parse(raw); }
 catch { return json({error: 'Invalid request'}, 400); }
 const mode = body.mode === 'real' ? 'real' : body.mode === 'simulated' ? 'simulated' : 'blocked';
 const outcome = OUTCOMES.includes(String(body.outcome)) ? String(body.outcome) : 'success';
 const db = env.DB!;
 if (body.op === 'reset') {
  await deleteTestSession(db, body.sessionId, user.userId);
  return json({ok: true, customerMessagesSent: 0, crmWrites: 0});
 }
 if (body.op === 'thread' || body.op === 'activity' || body.op === 'bookings') {
  if (body.op === 'bookings') return json({bookings: await listTestBookings(db, user.userId), customerMessagesSent: 0, noRealAppointment: true});
  const state = body.sessionId ? await loadTestSession(db, body.sessionId, user.userId, new Date()) : null;
  if (!state && body.op !== 'bookings') {
   if (body.op === 'thread') return json({error: 'That test session expired or belongs to another person. Start a new test.', bookings: await listTestBookings(db, user.userId)}, 404);
   return json({error: 'That test session expired or belongs to another person. Start a new test.'}, 404);
  }
  if (body.op === 'thread') return json({sessionId: state!.id, mode: state!.mode, turns: (state!.turns || []).map((turn: {at?: string; eventId?: string; activityId?: string; text?: string; reply?: string}) => ({at: turn.at || '', eventId: turn.eventId || '', activityId: turn.activityId || '', text: turn.text || '', reply: turn.reply || ''})), history: sessionHistory(state), exampleReady: !!state!.example && !(state!.turns || []).length, exampleActivityId: state!.example?.activityId || '', exampleNote: state!.example?.note || '', bookings: await listTestBookings(db, user.userId)});
  const detail = await loadActivity(db, {id: String(body.activityId || ''), scope: 'test:' + state!.id});
  if (!detail) return json({recorded: false, error: 'No activity was recorded for this reply. Earlier turns were not traced.'}, 404);
  return json(detail);
 }
 if (body.op === 'approve' || body.op === 'cancel') {
  if (body.confirm !== true) return json({error: body.op === 'cancel' ? 'Cancellation was not confirmed. No appointment was changed.' : 'The appointment was not checked. Nothing new was created.', customerMessagesSent: 0, noRealAppointment: true}, 409);
  const settings = env as unknown as {GHL_TOKEN?: string; CF_VERSION_METADATA?: {id?: string}};
  const ghlToken = settings.GHL_TOKEN?.trim();
  if (!ghlToken) return json({error: 'GoHighLevel is not connected. No appointment was created.', customerMessagesSent: 0, noRealAppointment: true}, 503);
  const loaded = body.sessionId ? await loadTestSession(db, body.sessionId, user.userId, new Date()) : null;
  const state = loaded || {id: '', owner: user.userId, mode: 'real' as const, leadId: '', values: {}, overlay: {contacts: {}, notes: {}, appointments: []}};
  const permit = {appointment: body.op === 'approve', cancelId: '', contactId: ''};
  const transport = createRestrictedTransport({mode: 'real', outcome: 'success', overlay: state.overlay || {contacts: {}, notes: {}, appointments: []}, trace: {reads: [], writes: []}, fetchImpl: fetch, permit});
  const api = ghlClient(ghlToken, transport);
  try {
   const result = body.op === 'cancel'
    ? await cancelTestBooking({db, owner: user.userId, bookingId: String(body.bookingId || ''), api, permit, now: new Date()})
    : await approveTestBooking({db, state, pendingKey: String(body.pendingKey || body.bookingId || ''), api, now: new Date()});
   if (loaded) await saveTestSession(db, loaded, new Date());
   const status = result.booking?.status || '';
   const created = status === 'verified' || status === 'verification-pending';
   return json({...result, customerMessagesSent: 0, noRealAppointment: body.op === 'cancel' ? true : !created, verifiedInGoHighLevel: status === 'verified', realAppointmentCreated: created, notification: REAL_BOOKING_DISCLOSURE, deployment: settings.CF_VERSION_METADATA?.id || ''});
  } catch (error) {
   const message = error instanceof Error ? error.message : 'The booking request stopped.';
   const status = error && typeof error === 'object' && 'status' in error && Number.isInteger(error.status) ? Number(error.status) : 409;
   return json({error: message, customerMessagesSent: 0, noRealAppointment: true, bookings: await listTestBookings(db, user.userId)}, status);
  }
 }
 if (body.op === 'example') {
  if (mode !== 'simulated' && mode !== 'real') return json({error: 'Choose simulation or real booking test. Nothing was booked.', noRealAppointment: true}, 400);
  const exampleSettings = env as unknown as {GHL_TOKEN?: string; CF_VERSION_METADATA?: {id?: string}};
  const exampleToken = exampleSettings.GHL_TOKEN?.trim();
  if (!exampleToken) return json({error: 'GoHighLevel is not connected. No calendar was invented.', customerMessagesSent: 0, noRealAppointment: true}, 503);
  const edited = cleanExampleMessages(body.messages);
  if (edited && !edited.some(message => message.role === 'user')) return json({error: 'The example needs the customer messages. Nothing was booked.', noRealAppointment: true}, 400);
  const now = new Date();
  const existing = body.sessionId ? await loadTestSession(db, body.sessionId, user.userId, now) : null;
  if (edited && body.sessionId && !existing) return json({error: 'That test session expired or belongs to another person. Start a new test.', noRealAppointment: true}, 404);
  if (edited && existing && existing.mode !== mode) return json({error: 'Start over to switch between simulation and a real booking test. No appointment was created.', noRealAppointment: true}, 409);
  if (!edited && existing) await deleteTestSession(db, existing.id, user.userId);
  const state = edited && existing ? existing : createTestSession({owner: user.userId, mode, outcome: 'success', now, label: 'Booking example'});
  state.turns = [];
  state.values = {};
  state.overlay = {contacts: {}, notes: {}, appointments: []};
  state.eventCount = 0;
  state.attention = null;
  state.snapshots = [];
  state.alerts = [];
  const trace = {reads: [] as unknown[], writes: [] as unknown[]};
  const cursor = {reads: 0, writes: 0};
  const transport = createRestrictedTransport({mode, outcome: 'success', overlay: state.overlay, trace, fetchImpl: fetch, permit: {appointment: false, cancelId: '', contactId: ''}});
  const raw = ghlClient(exampleToken, transport);
  const activity = createActivity({scope: 'test:' + state.id, eventId: 'example:' + state.id, agentVersion: VERSION, at: now.toISOString(), deployment: exampleSettings.CF_VERSION_METADATA?.id || ''});
  const api = (path: string, method?: string, payload?: unknown) => recordGhlCall(raw, activity, path, method, payload, () => transportMode(trace, cursor));
  let seeded;
  try { seeded = await loadBookingExample({state, api, now, messages: edited}); }
  catch (error) {
   const message = error instanceof Error ? error.message : 'The example could not check the calendar.';
   return json({error: message, customerMessagesSent: 0, noRealAppointment: true}, 409);
  }
  activity.understand({ok: true, intent: 'book', service: seeded.facts.service, date: seeded.facts.date, minutes: seeded.facts.minutes, phonePresent: seeded.facts.phonePresent, emailPresent: seeded.facts.emailPresent, selection: false, reserve: false});
  activity.step({name: 'Availability', kind: 'availability', outcome: seeded.availability?.kind === 'api-error' ? 'failed' : seeded.availability?.queried ? 'read' : 'not-attempted', booking: 'not-attempted', transport: seeded.availability?.queried ? 'live' : 'none', result: seeded.availability?.kind || 'not-checked', reason: seeded.facts.date || '', error: seeded.availability?.error || ''});
  activity.step({name: 'Booking', kind: 'booking', outcome: 'not-attempted', booking: 'not-attempted', transport: 'none', result: 'Appointment creation was not attempted.', reason: 'The example stops before the customer confirms.'});
  activity.reply({source: 'example'});
  const record = activity.export();
  state.example = {ready: seeded.ready, note: seeded.note, activityId: record.id};
  await saveTestSession(db, state, now);
  try { await saveActivity(db, record); }
  catch (error) { console.error('activity', error instanceof Error ? error.message : 'failed'); }
  return json({sessionId: state.id, mode: state.mode, messages: seeded.messages, ready: seeded.ready, note: seeded.note, activityId: record.id, bookings: await listTestBookings(db, user.userId), customerMessagesSent: 0, noRealAppointment: true});
 }
 const settings = env as unknown as {OPENAI_API_KEY?: string; OPENAI_MODEL?: string; GHL_TOKEN?: string; CF_VERSION_METADATA?: {id?: string}};
 const apiKey = settings.OPENAI_API_KEY?.trim();
 const ghlToken = settings.GHL_TOKEN?.trim();
 if (!apiKey) return json({error: 'The test model is not connected.'}, 503);
 if (!ghlToken) return json({error: 'GoHighLevel is not connected. No calendar was invented.'}, 503);
 const bucket = Math.floor(Date.now() / 3600000);
 const limitKey = 'agent-test-limit:' + user.userId + ':' + bucket;
 const count = await db.prepare("INSERT INTO cache(key,value) VALUES(?,'1') ON CONFLICT(key) DO UPDATE SET value=CAST(CAST(value AS INTEGER)+1 AS TEXT) RETURNING value").bind(limitKey).first<{value: string}>();
 if (Number(count?.value) > 60) return json({error: 'The shared test account has reached 60 replies this hour. Try again next hour.'}, 429);
 const text = customerText(body);
 if (!text || text.length > 8000) return json({error: 'Enter a customer message, up to 8,000 characters.'}, 400);
 const now = new Date();
 let state = body.sessionId ? await loadTestSession(db, body.sessionId, user.userId, now) : null;
 if (body.sessionId && !state) return json({error: 'That test session expired or belongs to another person. Start a new test.', bookings: await listTestBookings(db, user.userId)}, 404);
 if (state && state.mode !== mode) return json({error: 'Start over to switch between simulation and a real booking test. No appointment was created.', noRealAppointment: true}, 409);
 if (!state) state = createTestSession({owner: user.userId, mode, outcome, now, label: typeof body.label === 'string' ? body.label : ''});
 state.outcome = outcome;
 const model = settings.OPENAI_MODEL || ANSWER_MODEL;
 const started = Date.now();
 const complete = (messages: unknown) => {
  const remaining = 170000 - (Date.now() - started);
  if (remaining <= 0) throw Error('Test model timed out');
  return openaiComplete({key: apiKey, model, messages, signal: AbortSignal.timeout(remaining)});
 };
 const draft = ({messages,quoteFirst,pendingQuoteCheck,resolveWebsite}: {messages: unknown; quoteFirst?: boolean; pendingQuoteCheck?: string; resolveWebsite?: ReturnType<typeof import('./yelp-agent/website-reply.mjs').createWebsiteReply>}) => draftWithNotes({messages, notes: pricingNotes, complete, fingerprint: fingerprint(pricing), model, manualDraft: undefined, quoteFirst, pendingQuoteCheck, resolveWebsite});
 const lookupWebsite = (question: string) => searchLuxWebsite({key: apiKey, question});
 let report;
 try {
  report = await runTestTurn(state, {text, token: ghlToken, fetchImpl: fetch, complete, draft, lookupWebsite, pricing, deployment: settings.CF_VERSION_METADATA?.id || '', now: () => new Date().toISOString(), beforeCommit: async (request: {start?: string}) => {
   if (state!.mode !== 'real') return;
   const same = Object.values(state!.values || {}).some((value: {status?: string; start?: string; appointmentId?: string}) => value?.status === 'created' && value.start === request?.start && !!value.appointmentId);
   if (same) return;
   await ensureTestBookingTable(db);
   const open = await db.prepare(`SELECT COUNT(*) AS n FROM agent_test_booking WHERE owner=? AND ghl_id!='' AND status!='canceled'`).bind(user.userId).first<{n: number}>();
   if (Number(open?.n || 0) >= 20) throw Error('Cancel an existing test appointment before creating another. No appointment was created.');
  }});
 } catch (error) {
  const message = error instanceof Error ? error.message : 'The test turn stopped.';
  return json({error: message, customerMessagesSent: 0, crmWrites: 0, noRealAppointment: true}, 409);
 }
 await saveTestSession(db, state, now);
 if (report.pendingBooking) report.pendingBooking.notification = REAL_BOOKING_DISCLOSURE;
 const bookings = report.realBooking?.ghlId ? await saveChatBooking(db, state, report.realBooking, now) : report.pendingBooking ? await saveAwaitingBooking(db, state, report.pendingBooking, now) : await listTestBookings(db, user.userId);
 const activity = report.activity;
 delete report.activity;
 if (activity) {
  try { await saveActivity(db, activity); }
  catch (error) { console.error('activity', error instanceof Error ? error.message : 'failed'); }
 }
 const liveWrites = (report.writes || []).filter((write: {disposition?: string}) => write.disposition === 'live').length;
 return json({
  ...report,
  bookings,
  sessionId: state.id,
  mode: state.mode,
  outcome: state.outcome,
  expires: state.expires,
  label: state.label,
  model,
  elapsedMs: Date.now() - started,
  customerMessagesSent: 0,
  crmWrites: liveWrites,
  deployment: settings.CF_VERSION_METADATA?.id || '',
  result: {status: report.reply ? 'awaiting_human_review' : 'needs_human', version: report.version, candidate: {action: 'reply', reply: report.reply, handoff: !!report.ghlFailure, handoffReason: report.ghlFailure || report.error || ''}},
 });
}
