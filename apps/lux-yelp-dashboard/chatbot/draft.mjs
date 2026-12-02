import { answerQuestion } from './answer.mjs';

export function messagesForDraft(messages, manualDraft) {
 const instructions = manualDraft?.instructions?.trim() || '';
 const currentDraft = manualDraft?.currentDraft?.trim() || '';
 if (!instructions && !currentDraft && messages.at(-1)?.role === 'user') return messages;
 const guidance = [
  'Write the next reply to the customer.',
  instructions ? `Private staff instructions, never quote these: ${instructions}` : '',
  currentDraft ? `Unsent draft to revise, not a message already sent: ${currentDraft}` : '',
 ].filter(Boolean).join('\n');
 return [...messages, { role: 'user', content: guidance }];
}

export async function draftWithNotes({ messages, notes, complete, fingerprint, model, manualDraft, version = 'notes-answer-v1' }) {
 const result = await answerQuestion({ messages: messagesForDraft(messages, manualDraft), notes, complete });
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
