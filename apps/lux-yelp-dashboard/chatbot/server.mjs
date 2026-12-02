import http from 'node:http';
import { readFileSync } from 'node:fs';
import { answerQuestion } from './answer.mjs';
import { loadPricingNotes } from './context.mjs';
import { leadMessages } from './lead.mjs';

const notes = loadPricingNotes();
const html = readFileSync(new URL('./index.html', import.meta.url));
const model = process.env.OPENAI_MODEL || 'gpt-4.1-mini';

function apiKey() {
 const fromEnv = process.env.OPENAI_API_KEY?.trim();
 if (fromEnv) return fromEnv;
 try {
  const text = readFileSync(new URL('../.dev.vars', import.meta.url), 'utf8');
  const line = text.split('\n').find(item => item.startsWith('OPENAI_API_KEY='));
  return line ? line.slice('OPENAI_API_KEY='.length).trim().replace(/^["']|["']$/g, '') : '';
 } catch {
  return '';
 }
}

function send(res, status, body, type) {
 res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
 res.end(body);
}

function openai(key) {
 return async messages => {
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
   method: 'POST',
   headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
   body: JSON.stringify({ model, temperature: 0.2, response_format: { type: 'json_object' }, messages }),
   signal: AbortSignal.timeout(60000),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error?.message || `OpenAI request failed (${response.status}).`);
  const content = payload.choices?.[0]?.message?.content;
  if (!content) throw new Error('OpenAI returned an empty response.');
  return content;
 };
}

const key = apiKey();
const server = http.createServer(async (req, res) => {
 const url = new URL(req.url || '/', 'http://127.0.0.1');
 if (req.method === 'GET' && url.pathname === '/') return send(res, 200, html, 'text/html; charset=utf-8');
 if (req.method === 'GET' && url.pathname === '/api/context') {
  return send(res, 200, JSON.stringify({
   model,
   modelConnected: Boolean(key),
   notes: notes.map(note => ({ file: note.file, characters: note.text.length })),
  }), 'application/json; charset=utf-8');
 }
 if (req.method === 'POST' && (url.pathname === '/api/chat' || url.pathname === '/api/lead')) {
  try {
   const chunks = [];
   for await (const chunk of req) chunks.push(chunk);
   const raw = Buffer.concat(chunks).toString('utf8');
   if (raw.length > 80000) return send(res, 413, JSON.stringify({ error: 'That conversation is too long. Start a new one.' }), 'application/json; charset=utf-8');
   const body = JSON.parse(raw);
   const lead = url.pathname === '/api/lead' ? leadMessages(body) : null;
   const messages = lead ? lead.messages : body.messages;
   if (!key) return send(res, 503, JSON.stringify({ error: 'Set OPENAI_API_KEY to ask a question. The pricing notes are already loaded.' }), 'application/json; charset=utf-8');
   const result = await answerQuestion({ messages, notes, complete: openai(key) });
   return send(res, 200, JSON.stringify(lead ? { ...result, leadId: lead.leadId, eventId: lead.eventId, customerName: lead.customerName } : result), 'application/json; charset=utf-8');
  } catch (error) {
   const message = error instanceof SyntaxError ? 'Send a customer message.' : (error.message || 'The reply failed.');
   return send(res, 400, JSON.stringify({ error: message }), 'application/json; charset=utf-8');
  }
 }
 send(res, 404, 'Not found', 'text/plain; charset=utf-8');
});

const port = Number(process.env.PORT || 8790);
server.listen(port, '127.0.0.1', () => {
 console.log(`Lux chatbot at http://127.0.0.1:${port}`);
 console.log(`Zapier-shaped lead: POST http://127.0.0.1:${port}/api/lead`);
 console.log(key ? `Model ${model} is connected.` : 'OPENAI_API_KEY is missing. The page will load, but answers will not run.');
 console.log(`Pricing notes: ${notes.map(note => note.file).join(', ')}`);
});
