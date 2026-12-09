import { yelpImageUrl } from '../lib/chat-messages.mjs';

export const ANSWER_MODEL = 'gpt-6.2-astra';

// GPT-6.2 rejects temperature. Medium is the documented starting effort.
export function completionBody(model, messages) {
 const body = { model, response_format: { type: 'json_object' }, messages };
 if (String(model).startsWith('gpt-6')) body.reasoning_effort = 'medium';
 else body.temperature = 0.2;
 return body;
}

async function inlineCustomerPhotos(messages, imageFetch) {
 const load = imageFetch || fetch;
 const prepared = [];
 for (const message of messages || []) {
  if (!Array.isArray(message?.content)) { prepared.push(message); continue; }
  const content = [];
  for (const part of message.content) {
   const remote = part?.type === 'image_url' ? yelpImageUrl(part.image_url?.url || '') : '';
   if (!remote) { content.push(part); continue; }
   try {
    const response = await load(remote, {signal: AbortSignal.timeout(8000)});
    const type = String(response.headers?.get?.('content-type') || '').split(';')[0].trim().toLowerCase();
    const bytes = response.ok && type.startsWith('image/') && type !== 'image/svg+xml' ? new Uint8Array(await response.arrayBuffer()) : null;
    if (!bytes?.byteLength || bytes.byteLength > 1500000) { content.push({type: 'image_url', image_url: {url: remote}}); continue; }
    content.push({type: 'image_url', image_url: {url: `data:${type};base64,${Buffer.from(bytes).toString('base64')}`}});
   } catch { content.push({type: 'image_url', image_url: {url: remote}}); }
  }
  prepared.push({...message, content});
 }
 return prepared;
}

export async function openaiComplete({ key, model = ANSWER_MODEL, messages, signal, transport = fetch, imageFetch }) {
 if (!key) throw new Error('The AI model is not connected.');
 const prepared = await inlineCustomerPhotos(messages, imageFetch);
 const response = await transport('https://api.openai.com/v1/chat/completions', {
  method: 'POST',
  headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
  body: JSON.stringify(completionBody(model, prepared)),
  signal,
 });
 const payload = await response.json().catch(() => ({}));
 if (!response.ok) throw new Error(payload.error?.message || `OpenAI request failed (${response.status}).`);
 const content = payload.choices?.[0]?.message?.content;
 if (!content) throw new Error('OpenAI returned an empty response.');
 return content;
}
