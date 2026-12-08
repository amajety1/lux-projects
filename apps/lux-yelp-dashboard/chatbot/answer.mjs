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

function unresolvedChoice(reply) {
 return /\b(?:which|what)\b[^?\n]{0,48}\b(?:windows|window|film|service|surface|package)\b|\b(?:do you mean|or do you want|front windshield)\b/i.test(reply);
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
 const customerText = customerLatest?.content || '';
 const tooEarly = latest.role === 'user' && asksToBook(reply) && (intakeForm(customerText) || (unresolvedChoice(reply) && !wantsVisit(customerText)));
 if (reply && tooEarly) {
  raw = await complete([...sent, { role: 'assistant', content: raw }, { role: 'user', content: 'Rewrite the reply. Keep the price. Remove every question about a date, time, drop-off, or coming in. If a service detail is still unknown, ask only about that, such as which windows or which film. Return the same JSON shape.' }]);
  parsed = parseJson(raw);
  reply = typeof parsed?.reply === 'string' ? parsed.reply.trim() : '';
  if (asksToBook(reply)) reply = withoutBookingAsk(reply);
 }
 if (reply && latest.role === 'user' && !intakeForm(customerText) && !/[?]/.test(reply) && !/\$\s*\d/.test(reply)) {
  raw = await complete([...sent, { role: 'assistant', content: JSON.stringify(parsed) }, { role: 'user', content: 'Rewrite the reply as the same JSON. If this reply only acknowledges a settled service choice, and the customer is not asking a question or saying they are not ready, add one short question about what day works in that same reply. Use we, not I. For PPF or vinyl, ask about a consultation. If they already named a day, a part of a day, a weekend, or the soonest opening, do not ask for a day. If a service option is still unknown, ask about that instead of a day. Do not repeat the vehicle, price, coverage, or contact details. Do not say a visit is booked.' }]);
  parsed = parseJson(raw);
  reply = typeof parsed?.reply === 'string' ? parsed.reply.trim() : '';
  if (unresolvedChoice(reply) && asksToBook(reply) && !wantsVisit(customerText)) reply = withoutBookingAsk(reply);
 }
 if (!reply) throw new Error('The model returned an empty reply.');
 const nextActor = parsed?.nextActor === 'lux' || parsed?.nextActor === 'customer' ? parsed.nextActor : '';
 return { reply, citations: attachCitations(parsed, notes), nextActor };
}
