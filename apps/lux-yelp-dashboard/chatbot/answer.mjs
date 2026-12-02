import { attachCitations, pricingPrompt } from './context.mjs';

function parseJson(raw) {
 const text = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
 return JSON.parse(text);
}

export async function answerQuestion({ messages, notes, complete }) {
 if (!Array.isArray(messages) || !messages.length || messages.at(-1)?.role !== 'user') throw new Error('Send a customer message.');
 if (messages.some(message => !['user', 'assistant'].includes(message.role) || typeof message.content !== 'string' || !message.content.trim())) throw new Error('Send a customer message.');
 const raw = await complete([{ role: 'system', content: pricingPrompt(notes) }, ...messages.map(({ role, content }) => ({ role, content }))]);
 const parsed = parseJson(raw);
 const reply = typeof parsed?.reply === 'string' ? parsed.reply.trim() : '';
 if (!reply) throw new Error('The model returned an empty reply.');
 return { reply, citations: attachCitations(parsed, notes) };
}
