import {fingerprint} from './yelp-agent/agent.mjs';
import {draftWithNotes} from '../chatbot/draft.mjs';
import {ANSWER_MODEL, openaiComplete} from '../chatbot/openai.mjs';
import {draftClosed, prepareDraft, threadRevision} from './agent-draft-policy.mjs';
import {loadLeadConversation} from './inbox-feed.mjs';
// The Worker bundle inlines this JSON. Reading it through import.meta.url throws
// while the API route is loading, so login never runs.
import pricing from './yelp-agent/pricing.json' with { type: 'json' };
const json = (data, status = 200) => Response.json(data, {status, headers: {'Cache-Control': 'no-store'}});

// The inbox and this handler both load the lead through loadLeadConversation.
// The revision the dashboard sends is the last message time, not the snapshot's
// updated field. A later reload uses that same loader and a message-only hash.
export async function runAgentDraft(req, user, db, deps = {}) {
 if (req.method !== 'POST') return json({error: 'Method not allowed'}, 405);
 if (!req.headers.get('content-type')?.startsWith('application/json')) return json({error: 'JSON required'}, 415);
 const raw = await req.text();
 if (raw.length > 16000) return json({error: 'Draft instructions are too long.'}, 413);
 let input;
 try {
  input = JSON.parse(raw);
  if (!input || typeof input.id !== 'string') throw Error();
 } catch { return json({error: 'Invalid draft request.'}, 400); }
 const load = () => input.id.startsWith('yelp:') ? loadLeadConversation(db, input.id.slice(5)) : null;
 const c = await load();
 if (!c) return json({error: 'Yelp conversation not found.'}, 404);
 let prepared;
 try { prepared = prepareDraft(c, input); }
 catch (error) { return json({error: error.message}, 409); }
 const key = String(deps.key || '').trim();
 if (!deps.complete && !key) return json({error: 'The AI model is not connected.'}, 503);
 const model = deps.model || ANSWER_MODEL;
 const bucket = Math.floor(Date.now() / 3600000);
 const limitKey = 'agent-draft-limit:' + user.userId + ':' + bucket;
 const count = await db.prepare("INSERT INTO cache(key,value) VALUES(?,'1') ON CONFLICT(key) DO UPDATE SET value=CAST(CAST(value AS INTEGER)+1 AS TEXT) RETURNING value").bind(limitKey).first();
 if (Number(count?.value) > 60) return json({error: 'The shared account has generated 60 drafts this hour. Please try again next hour.'}, 429);
 const started = Date.now();
 const complete = deps.complete || (messages => {
  const remaining = 170000 - (Date.now() - started);
  if (remaining <= 0) throw Error('Draft generation timed out');
  return openaiComplete({key, model, messages, signal: AbortSignal.timeout(remaining)});
 });
 const result = await draftWithNotes({messages: prepared.messages, notes: deps.notes || [], complete, fingerprint: fingerprint(pricing), model, manualDraft: prepared.manualDraft});
 const latest = await load();
 if (!latest || threadRevision(latest) !== prepared.revision) return json({error: 'A new message arrived while drafting. Refresh the conversation and generate again.'}, 409);
 if (draftClosed(latest)) return json({error: 'This customer has closed the request.'}, 409);
 return json({result, conversationId: c.id, expectedUpdated: prepared.token, messageCount: prepared.messages.length, version: result.version, fingerprint: fingerprint(pricing), model, elapsedMs: Date.now() - started, customerMessagesSent: 0, crmWrites: 0});
}
