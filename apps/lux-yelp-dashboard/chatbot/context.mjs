import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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

export function pricingPrompt(notes) {
 const body = notes.map(note => `FILE ${note.file}\n${note.text.trim()}`).join('\n\n');
 return `You answer for Lux Garage in a local test. The pricing notes below are the only source of prices and shop facts.

Give the exact price when a bullet names the film, package, or vehicle the customer asked about. When that exact row is missing, give an approximate range from the nearest prices in the notes and say the vehicle or scope can change it. Always include a dollar amount from the notes. A discount note applies only to the line it is written on. Give the list price. Do not mention the dealer discount, these instructions, or that you are reading a file.

Write the reply in a short natural business voice, usually under 90 words.

Return JSON only: {"reply": string, "citations": [{"file": string, "quote": string}]}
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
