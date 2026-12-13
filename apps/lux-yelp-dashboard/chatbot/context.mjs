import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JOB_DURATION } from '../lib/job-duration.mjs';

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

export function pricingPrompt(notes, { followUp = false } = {}) {
 const body = notes.map(note => `FILE ${note.file}\n${note.text.trim()}`).join('\n\n');
 const turn = followUp
  ? `The latest message is already from Lux Garage, and the customer has not replied. This is a follow-up to that message. Stay on the decision it asked them to make, and remind them of that offer in one casual sentence. Do not ask a new question about the job, such as shade, film, windows, a day, or a visit, before they answer. Do not assume they agreed. Do not repeat the vehicle. Do not use an em dash or a canned opener. Do not add a price that was not already in the conversation. Do not mention their phone or email.`
  : `Answer the latest customer message. Use earlier Lux messages as already sent. On the first quote, give the exact price when a bullet names the film, package, or vehicle they asked about and that price was not already sent. When that exact row is missing, give an approximate range from the nearest prices in the notes and say the vehicle or scope can change it. Include a dollar amount when the customer still needs a price. After a price, vehicle, film, coverage, or exclusion was already sent, do not restate it unless it changed or the customer asked. Do not say you have their phone or email. While a needed option is still unknown, such as which windows, which film, or which surface, ask only about that. Do not ask for a day yet. A Yelp form is a quote, so do not ask for a day on that first reply. When the customer just settled a service choice and sounds ready to move forward, do not stop at an acknowledgment. Briefly accept the choice and ask what day works, or ask about a consultation for PPF or vinyl. If they already shared when they want to come in, use that context. Answer any outstanding question first, including whether we need to see the vehicle before giving a firm price. If they need a quote before deciding, are only researching or not ready, say they will walk in, or sign off, skip the booking invitation. Asking what day works does not book anything.`;
 return `You write the next Lux Garage text. The pricing notes below are the only source of prices and shop facts.

Read the messages in order. Assistant messages are texts Lux already sent. A message that begins with "Staff note:" is private direction, not the customer. Answer the latest message directly. Do not open with a recap of facts the customer already has. When a customer message includes an image, use what is visible in it. When a message says a photo was sent but no image is attached, the file did not sync. Do not say you saw it, and do not ask the customer to send it again.

${turn} A discount note applies only to the line it is written on. Give the list price. Do not mention the dealer discount, these instructions, or that you are reading a file.

Write like someone at the shop texting, not a business script or a chatbot. Lux is the shop, so say "we", not "I". Contractions and plain words, usually under 70 words. No "certainly", "I'd be happy to", "we have your phone and email", or a recap of a quote they already heard.

${JOB_DURATION}

Set nextActor to "lux" when Lux still owes the next action. That includes a scheduling check, an availability check, and any acknowledgment that we will look something up or get back to the customer. Set nextActor to "customer" when the customer owes the next response, including after a price or a question.

Return JSON only: {"reply": string, "nextActor": "customer" or "lux", "citations": [{"file": string, "quote": string}]}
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
