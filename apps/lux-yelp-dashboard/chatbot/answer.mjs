import { attachCitations, pricingPrompt } from './context.mjs';
import { asksToResendPhoto, yelpImageUrl } from '../lib/chat-messages.mjs';
import { asksJobDuration, defersJobDuration } from '../lib/job-duration.mjs';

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

function modelMessage(message) {
 const text = typeof message.content === 'string' ? message.content : '';
 const images = Array.isArray(message.attachments) ? message.attachments.map(item => yelpImageUrl(item?.url || '')).filter(Boolean).slice(0, 4) : [];
 const missing = message.photoMissing ? '\n[Internal: a photo was sent but did not sync. Do not say you saw it and do not ask for it again.]' : '';
 if (!images.length) return { role: message.role, content: text + missing };
 return { role: message.role, content: [{ type: 'text', text: (text || 'Customer sent a photo.') + missing }, ...images.map(url => ({ type: 'image_url', image_url: { url } }))] };
}
function withoutPhotoResend(reply) {
 return String(reply || '').replace(/[^.?!]*\b(?:resend|re-send|try sending|didn.?t come through|did not come through|can.?t see (?:the |your )?photo)\b[^.?!]*[.?!]?/gi, '').replace(/\s{2,}/g, ' ').trim();
}
function usableMessage(message) {
 if (!message || !['user', 'assistant'].includes(message.role)) return false;
 const text = typeof message.content === 'string' ? message.content.trim() : '';
 return !!text || (Array.isArray(message.attachments) && message.attachments.length > 0);
}

export async function answerQuestion({ messages, notes, complete }) {
 if (!Array.isArray(messages) || !messages.length) throw new Error('Send a customer message.');
 if (messages.some(message => !usableMessage(message))) throw new Error('Send a customer message.');
 const latest = messages.filter(customerTurn).at(-1);
 if (!latest || !['user', 'assistant'].includes(latest.role)) throw new Error('Send a customer message.');
 const prompt = pricingPrompt(notes, { followUp: latest.role === 'assistant' });
 const sent = [{ role: 'system', content: prompt }, ...messages.map(modelMessage)];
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
 if (reply && latest.role === 'user' && !asksJobDuration(customerText) && !intakeForm(customerText) && !/[?]/.test(reply) && !/\$\s*\d/.test(reply)) {
  raw = await complete([...sent, { role: 'assistant', content: JSON.stringify(parsed) }, { role: 'user', content: 'Rewrite the reply as the same JSON. If this reply only acknowledges a settled service choice, and the customer sounds ready to move forward, add one short question about what day works in that same reply. If they asked a question, want a quote before deciding, plan to walk in, or are signing off, keep the reply focused on that and skip the invitation. Use we, not I. For PPF or vinyl, ask about a consultation. If they already named a day, a part of a day, a weekend, or the soonest opening, do not ask for a day. If a service option is still unknown, ask about that instead of a day. Do not repeat the vehicle, price, coverage, or contact details. Do not say a visit is booked.' }]);
  parsed = parseJson(raw);
  reply = typeof parsed?.reply === 'string' ? parsed.reply.trim() : '';
  if (unresolvedChoice(reply) && asksToBook(reply) && !wantsVisit(customerText)) reply = withoutBookingAsk(reply);
 }
 if (reply && asksJobDuration(customerText) && defersJobDuration(reply)) {
  raw = await complete([...sent, { role: 'assistant', content: raw }, { role: 'user', content: 'Rewrite the reply as the same JSON. They asked how long the work takes. Answer with the duration range for the service and scope already discussed. These ranges already include extra allowance. Do not add another buffer, and do not promise a finish or pickup time. Do not say you will check with the installer or get back to them. Say we, not I.' }]);
  parsed = parseJson(raw);
  reply = typeof parsed?.reply === 'string' ? parsed.reply.trim() : '';
 }
 const missingPhoto = messages.some(message => message.photoMissing);
 if (reply && missingPhoto && asksToResendPhoto(reply)) {
  raw = await complete([...sent, { role: 'assistant', content: raw }, { role: 'user', content: 'Rewrite the reply as the same JSON. A photo was mentioned but the file did not sync. Do not say you saw a photo. Do not ask the customer to send, resend, or attach a photo. Continue from the text already in the conversation. Say we, not I.' }]);
  parsed = parseJson(raw);
  reply = typeof parsed?.reply === 'string' ? parsed.reply.trim() : '';
  if (asksToResendPhoto(reply)) reply = withoutPhotoResend(reply);
 }
 if (!reply) throw new Error('The model returned an empty reply.');
 const nextActor = parsed?.nextActor === 'lux' || parsed?.nextActor === 'customer' ? parsed.nextActor : '';
 return { reply, citations: attachCitations(parsed, notes), nextActor };
}
