import http from 'node:http';
import {readFileSync} from 'node:fs';
import {pricingPassages} from '../lib/yelp-agent/pricing-source.mjs';
import {draftWithNotes} from '../chatbot/draft.mjs';
import {loadPricingNotes} from '../chatbot/context.mjs';
import {ANSWER_MODEL, openaiComplete} from '../chatbot/openai.mjs';

const pricing = JSON.parse(readFileSync(new URL('../lib/yelp-agent/pricing.json', import.meta.url), 'utf8'));
const html = readFileSync(new URL('../lib/local-agent-lab.html', import.meta.url));
const passages = pricingPassages(pricing);

function inferenceToken() {
 if (process.env.OPENAI_API_KEY?.trim()) return process.env.OPENAI_API_KEY.trim();
 try {
  const text = readFileSync(new URL('../.dev.vars', import.meta.url), 'utf8');
  const line = text.split('\n').find(item => item.startsWith('OPENAI_API_KEY='));
  return line ? line.slice('OPENAI_API_KEY='.length).trim().replace(/^["']|["']$/g, '') : '';
 } catch {
  return '';
 }
}

function send(res, status, body, type) {
 res.writeHead(status, {'content-type': type, 'cache-control': 'no-store'});
 res.end(body);
}

const token = inferenceToken();
const server = http.createServer(async (req, res) => {
 const url = new URL(req.url || '/', 'http://127.0.0.1');
 if (req.method === 'GET' && url.pathname === '/') return send(res, 200, html, 'text/html; charset=utf-8');
 if (req.method === 'GET' && url.pathname === '/api/pricing') {
  return send(res, 200, JSON.stringify({
   file: 'lib/yelp-agent/pricing.json',
   reviewed: 'November 29, 2026',
   characters: pricing.length,
   injected: true,
   modelConnected: Boolean(token),
   passages,
  }), 'application/json; charset=utf-8');
 }
 if (req.method === 'POST' && url.pathname === '/api/ask') {
  try {
   const chunks = [];
   for await (const chunk of req) chunks.push(chunk);
   const raw = Buffer.concat(chunks).toString('utf8');
   if (raw.length > 50000) return send(res, 413, JSON.stringify({error: 'Conversation is too long.'}), 'application/json; charset=utf-8');
   const messages = JSON.parse(raw).messages;
   if (!Array.isArray(messages) || !messages.length || messages.length > 30 || messages.at(-1)?.role !== 'user' || messages.some(message => !['user', 'assistant'].includes(message.role) || typeof message.content !== 'string' || !message.content.trim())) {
    return send(res, 400, JSON.stringify({error: 'Send a customer message.'}), 'application/json; charset=utf-8');
   }
   if (!token) return send(res, 503, JSON.stringify({error: 'OPENAI_API_KEY is not set. The pricing notes are loaded, but the draft model cannot run.'}), 'application/json; charset=utf-8');
   const complete = sent => openaiComplete({key: token, model: process.env.OPENAI_MODEL || ANSWER_MODEL, messages: sent, signal: AbortSignal.timeout(60000)});
   const drafted = await draftWithNotes({messages, notes: loadPricingNotes(), complete, fingerprint: 'local-lab', model: process.env.OPENAI_MODEL || ANSWER_MODEL});
   const result = {answer: drafted.candidate.reply, status: drafted.status, handoff: drafted.candidate.handoff, handoffReason: drafted.candidate.handoffReason, model: drafted.model, dispatchAllowed: false, cited: drafted.citations.map(item => ({quote: item.quote, verified: item.verified, section: item.file, application: item.file}))};
   return send(res, 200, JSON.stringify(result), 'application/json; charset=utf-8');
  } catch (error) {
   return send(res, 400, JSON.stringify({error: error.message || 'Could not draft a reply.'}), 'application/json; charset=utf-8');
  }
 }
 send(res, 404, 'Not found', 'text/plain; charset=utf-8');
});

const port = Number(process.env.PORT || 8787);
server.listen(port, '127.0.0.1', () => {
 console.log(`Lux agent lab at http://127.0.0.1:${port}`);
 console.log(token ? 'Draft model connected.' : 'OPENAI_API_KEY is missing. The pricing notes will load, but drafts will not run.');
});
