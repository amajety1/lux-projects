import { answerQuestion } from './answer.mjs';

export function messagesForDraft(messages, manualDraft) {
 const instructions = manualDraft?.instructions?.trim() || '';
 const currentDraft = manualDraft?.currentDraft?.trim() || '';
 if (!instructions && !currentDraft) return messages;
 const guidance = [
  'Staff note: use this private direction in the next text. The customer did not write it.',
  instructions ? `Instructions: ${instructions}` : '',
  currentDraft ? `Unsent draft to revise, not a message already sent: ${currentDraft}` : '',
 ].filter(Boolean).join('\n');
 return [...messages, { role: 'user', content: guidance }];
}

export async function draftWithNotes({ messages, notes, complete, fingerprint, model, manualDraft, quoteFirst = false, pendingQuoteCheck = '', resolveWebsite = /** @type {ReturnType<typeof import('../lib/yelp-agent/website-reply.mjs').createWebsiteReply>} */ (undefined), version = 'notes-answer-v1' }) {
 const result = await answerQuestion({ messages: messagesForDraft(messages, manualDraft), notes, complete, manual: !!manualDraft, quoteFirst, pendingQuoteCheck, resolveWebsite });
 const candidate = {
  action: 'reply',
  reply: result.reply,
  handoff: false,
  handoffReason: '',
  nextActor: result.nextActor === 'lux' || result.nextActor === 'customer' ? result.nextActor : '',
  staffQuestion: result.staffQuestion,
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
