import { answerQuestion } from './answer.mjs';

export async function draftWithNotes({ messages, notes, complete, fingerprint, model, version = 'notes-answer-v1' }) {
 const result = await answerQuestion({ messages, notes, complete });
 const candidate = {
  action: 'reply',
  reply: result.reply,
  handoff: false,
  handoffReason: '',
  understood: {},
  evidence: result.citations.map(item => ({ quote: item.quote, application: item.file, verified: item.verified })),
 };
 return {
  version,
  model,
  fingerprint,
  status: 'awaiting_human_review',
  candidate,
  attempts: [{ candidate, review: { pass: true, failures: [] } }],
  tools: [],
  dispatchAllowed: false,
  citations: result.citations,
 };
}
