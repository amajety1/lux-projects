import {env} from 'cloudflare:workers';
import {fingerprint} from './yelp-agent/agent.mjs';
import {draftWithNotes} from '../chatbot/draft.mjs';
import {ANSWER_MODEL, openaiComplete} from '../chatbot/openai.mjs';
import {pricingNotes} from './pricing-notes';
import pricing from './yelp-agent/pricing.json';
import {OUTCOMES} from './agent-test/guard.mjs';
import {createTestSession, deleteTestSession, loadTestSession, runTestTurn, saveTestSession} from './agent-test/run.mjs';
import {loadActivity, saveActivity} from './agent-activity.mjs';

const json = (data: unknown, status = 200) => Response.json(data, {status, headers: {'Cache-Control': 'no-store'}});
type PreviewUser = {userId: string};
type PreviewBody = {op?: string; sessionId?: string; mode?: string; outcome?: string; text?: string; label?: string; activityId?: string; messages?: {role?: string; content?: string}[]};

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
 const mode = body.mode === 'simulated' ? 'simulated' : 'blocked';
 const outcome = OUTCOMES.includes(String(body.outcome)) ? String(body.outcome) : 'success';
 const db = env.DB!;
 if (body.op === 'reset') {
  await deleteTestSession(db, body.sessionId, user.userId);
  return json({ok: true, customerMessagesSent: 0, crmWrites: 0});
 }
 if (body.op === 'thread' || body.op === 'activity') {
  const state = body.sessionId ? await loadTestSession(db, body.sessionId, user.userId, new Date()) : null;
  if (!state) return json({error: 'That test session expired or belongs to another person. Start a new test.'}, 404);
  if (body.op === 'thread') return json({sessionId: state.id, turns: (state.turns || []).map((turn: {at?: string; eventId?: string; activityId?: string; text?: string; reply?: string}) => ({at: turn.at || '', eventId: turn.eventId || '', activityId: turn.activityId || '', text: turn.text || '', reply: turn.reply || ''}))});
  const detail = await loadActivity(db, {id: String(body.activityId || ''), scope: 'test:' + state.id});
  if (!detail) return json({recorded: false, error: 'No activity was recorded for this reply. Earlier turns were not traced.'}, 404);
  return json(detail);
 }
 const settings = env as unknown as {OPENAI_API_KEY?: string; OPENAI_MODEL?: string; GHL_TOKEN?: string};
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
 if (body.sessionId && !state) return json({error: 'That test session expired or belongs to another person. Start a new test.'}, 404);
 if (!state) state = createTestSession({owner: user.userId, mode, outcome, now, label: typeof body.label === 'string' ? body.label : ''});
 state.mode = mode;
 state.outcome = outcome;
 const model = settings.OPENAI_MODEL || ANSWER_MODEL;
 const started = Date.now();
 const complete = (messages: unknown) => {
  const remaining = 170000 - (Date.now() - started);
  if (remaining <= 0) throw Error('Test model timed out');
  return openaiComplete({key: apiKey, model, messages, signal: AbortSignal.timeout(remaining)});
 };
 const draft = ({messages}: {messages: unknown}) => draftWithNotes({messages, notes: pricingNotes, complete, fingerprint: fingerprint(pricing), model, manualDraft: undefined});
 let report;
 try {
  report = await runTestTurn(state, {text, token: ghlToken, fetchImpl: fetch, complete, draft, pricing, now: () => new Date().toISOString()});
 } catch (error) {
  const message = error instanceof Error ? error.message : 'The test turn stopped.';
  return json({error: message, customerMessagesSent: 0, crmWrites: 0, noRealAppointment: true}, 409);
 }
 await saveTestSession(db, state, now);
 const activity = report.activity;
 delete report.activity;
 if (activity) {
  try { await saveActivity(db, activity); }
  catch (error) { console.error('activity', error instanceof Error ? error.message : 'failed'); }
 }
 return json({
  ...report,
  sessionId: state.id,
  mode: state.mode,
  outcome: state.outcome,
  expires: state.expires,
  label: state.label,
  model,
  elapsedMs: Date.now() - started,
  customerMessagesSent: 0,
  crmWrites: 0,
  result: {status: report.reply ? 'awaiting_human_review' : 'needs_human', version: report.version, candidate: {action: 'reply', reply: report.reply, handoff: !!report.ghlFailure, handoffReason: report.ghlFailure || report.error || ''}},
 });
}
