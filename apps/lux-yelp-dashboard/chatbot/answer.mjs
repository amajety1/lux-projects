import { attachCitations, pricingPrompt } from './context.mjs';

function parseJson(raw) {
 const text = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
 return JSON.parse(text);
}

function customerTurn(message) {
 return !(message.role === 'user' && message.content.startsWith('Staff note:'));
}

function intakeForm(text) {
 return /^Question:/i.test(String(text || '').trim()) && /\bAnswer:/i.test(text);
}

export function wantsVisit(text) {
 if (intakeForm(text)) return false;
 return /\b(?:come in|drop(?:\s|-)?off|appointment|book(?:ing)?|schedule|tomorrow|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(text);
}

export function asksToBook(reply) {
 return /\b(?:what dates|which dates|what day|what time|dates work|when (?:can|would|do|are|works|is)|drop[- ]?off|come in|set a time|schedule a)\b/i.test(reply);
}

export function withoutBookingAsk(reply) {
 return String(reply || '')
  .replace(/\s*,?\s*and\s+what dates work for you\??/ig, '?')
  .replace(/(?:^|(?<=[.?!]\s))[^.?!]*\b(?:what dates|which dates|what day|what time|dates work|when (?:can|would|do|are|works|is)|drop[- ]?off|come in|set a time|schedule a)\b[^.?!]*[.?!]?/gi, '')
  .replace(/\?\./g, '?')
  .replace(/\s{2,}/g, ' ')
  .trim();
}

export async function answerQuestion({ messages, notes, complete }) {
 if (!Array.isArray(messages) || !messages.length) throw new Error('Send a customer message.');
 if (messages.some(message => !['user', 'assistant'].includes(message.role) || typeof message.content !== 'string' || !message.content.trim())) throw new Error('Send a customer message.');
 const latest = messages.filter(customerTurn).at(-1);
 if (!latest || !['user', 'assistant'].includes(latest.role)) throw new Error('Send a customer message.');
 const prompt = pricingPrompt(notes, { followUp: latest.role === 'assistant' });
 const sent = [{ role: 'system', content: prompt }, ...messages.map(({ role, content }) => ({ role, content }))];
 let raw = await complete(sent);
 let parsed = parseJson(raw);
 let reply = typeof parsed?.reply === 'string' ? parsed.reply.trim() : '';
 const customerLatest = messages.filter(message => message.role === 'user' && customerTurn(message)).at(-1);
 if (reply && latest.role === 'user' && !wantsVisit(customerLatest?.content || '') && asksToBook(reply)) {
  raw = await complete([...sent, { role: 'assistant', content: raw }, { role: 'user', content: 'Rewrite the reply. Keep the price. Remove every question about a date, time, drop-off, or coming in. If a service detail is still unknown, ask only about that, such as which windows or which film. Return the same JSON shape.' }]);
  parsed = parseJson(raw);
  reply = typeof parsed?.reply === 'string' ? parsed.reply.trim() : '';
  if (asksToBook(reply)) reply = withoutBookingAsk(reply);
 }
 if (!reply) throw new Error('The model returned an empty reply.');
 const nextActor = parsed?.nextActor === 'lux' || parsed?.nextActor === 'customer' ? parsed.nextActor : '';
 return { reply, citations: attachCitations(parsed, notes), nextActor };
}
