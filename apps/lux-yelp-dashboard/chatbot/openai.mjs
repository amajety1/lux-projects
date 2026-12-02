export const ANSWER_MODEL = 'gpt-4.1-mini';

export async function openaiComplete({ key, model = ANSWER_MODEL, messages, signal, transport = fetch }) {
 if (!key) throw new Error('The AI model is not connected.');
 const response = await transport('https://api.openai.com/v1/chat/completions', {
  method: 'POST',
  headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ model, temperature: 0.2, response_format: { type: 'json_object' }, messages }),
  signal,
 });
 const payload = await response.json().catch(() => ({}));
 if (!response.ok) throw new Error(payload.error?.message || `OpenAI request failed (${response.status}).`);
 const content = payload.choices?.[0]?.message?.content;
 if (!content) throw new Error('OpenAI returned an empty response.');
 return content;
}
