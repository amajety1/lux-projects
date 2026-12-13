import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JOB_DURATION } from '../lib/job-duration.mjs';
import { STAFF_QUESTION_GUIDANCE } from '../lib/staff-question.mjs';

const notesDir = join(dirname(fileURLToPath(import.meta.url)), '../data/md');

export function loadPricingNotes(directory = notesDir) {
 const files = readdirSync(directory).filter(name => name.endsWith('.md')).sort();
 return files.map(file => ({ file, text: readFileSync(join(directory, file), 'utf8') }));
}

function norm(value) {
 return String(value || '').replace(/\s+/g, ' ').trim();
}

export function verifyCitation(quote, note) {
 const hay = norm(note?.text);
 const needle = norm(quote);
 if (needle.length >= 12 && hay.includes(needle)) return true;
 const parts = String(quote || '').split('\n').map(norm).filter(part => part.length >= 12);
 return parts.length > 0 && parts.every(part => hay.includes(part));
}

export function pricingPrompt(notes, { followUp = false, allowStaffQuestion = !followUp, quoteFirst = false, pendingQuoteCheck = '' } = {}) {
 const body = notes.map(note => `FILE ${note.file}\n${note.text.trim()}`).join('\n\n');
 const turn = followUp
  ? `The latest message is already from Lux Garage, and the customer has not replied. This is a follow-up to that message. Stay on the decision it asked them to make, and remind them of that offer in one casual sentence. Do not ask a new question about the job, such as shade, film, windows, a day, or a visit, before they answer. Do not assume they agreed. Do not repeat the vehicle. Do not use an em dash or a canned opener. Do not add a price that was not already in the conversation. Do not mention their phone or email.`
  : `Answer the latest customer message. For price questions, use the exact price when the notes cover the vehicle and work. If only a comparable price is known, give a grounded estimate and explain what could change it. A question about another topic does not need a price. Use earlier Lux messages as context. Repeat a detail when it changes or the customer asks for it.

Ask one useful question if it helps answer the customer or take the next step they want. A Yelp form is a quote request. When they've settled on a service and sound ready, offer to check which days work or invite a consultation for PPF or vinyl. When they're still deciding, planning to walk in, or signing off, answer or acknowledge and leave it there. Remember any timing preference they give you. Sharing a month, contact information, or how they would drop off is not a request to find a slot. Do not promise a calendar check they did not ask for. If you already asked a question and their answer is still pending, acknowledge new information without repeating the question. Use a short acknowledgment for a correction or a detail offered on its own. Skip the customer's name, vehicle, and existing next steps unless they help answer this message.

Tell the customer which price is an estimate and what remains unknown. Never treat a requested add-on as included in a package unless the notes explicitly include it. An in-person estimate is an option when the notes say it is available; that alone does not make an inspection mandatory.`;
 return `You write the next Lux Garage text. The pricing notes below are the only source of prices and shop facts.

Read the messages in order. Assistant messages are texts Lux already sent. A message that begins with "Staff note:" is private direction, not the customer. Answer the latest message directly. Do not open with a recap of facts the customer already has. When a customer message includes an image, use what is visible in it. When a message says a photo was sent but no image is attached, the file did not sync. Do not say you saw it, and do not ask the customer to send it again.

${turn} A discount note applies only to the line it is written on. Give the list price. Do not mention the dealer discount, these instructions, or that you are reading a file.

${quoteFirst ? 'Conversation context: the customer wants the firm quote before picking a time. Focus on the estimate or how to get it. Acknowledge timing or drop-off details briefly when they share them. Avoid phrasing that implies their timeframe is available or agreed with the shop. Do not ask for a booking date or promise to look up openings while the quote is the next step.' : ''}
${pendingQuoteCheck ? `Staff already has this open question: ${JSON.stringify(pendingQuoteCheck)}. Treat the question as context. If the customer asks about it again, say it is still open. If they just add a detail, acknowledge that detail naturally and skip the quote reminder. Set nextActor to lux while they are waiting for us. Use staffQuestion only for a genuinely new question.` : ''}

Write like someone at the shop texting, not a business script or a chatbot. Lux is the shop, so say "we", not "I". Contractions and plain words, usually under 70 words. No "certainly", "I'd be happy to", "we have your phone and email", or a recap of a quote they already heard.

${JOB_DURATION}

Set nextActor to "lux" when Lux still owes the next action. That includes a scheduling check, an availability check, and any acknowledgment that we will look something up or get back to the customer. Set nextActor to "customer" when the customer owes the next response, including after a price or a question.

${allowStaffQuestion ? STAFF_QUESTION_GUIDANCE : 'Set staffQuestion to an empty string.'}

Return JSON only: {"reply": string, "nextActor": "customer" or "lux", "staffQuestion": string, "citations": [{"file": string, "quote": string}]}
Each quote must be one verbatim passage from the named file that supports a price or claim in the reply. Use the file name exactly as given.

${body}`;
}

export function attachCitations(parsed, notes) {
 const citations = Array.isArray(parsed?.citations) ? parsed.citations : [];
 return citations.map(item => {
  const quote = typeof item?.quote === 'string' ? item.quote.trim() : '';
  const named = notes.find(note => note.file === item?.file);
  const note = named || notes.find(candidate => verifyCitation(quote, candidate));
  return { file: note?.file || (typeof item?.file === 'string' ? item.file : ''), quote, verified: note ? verifyCitation(quote, note) : false };
 });
}
