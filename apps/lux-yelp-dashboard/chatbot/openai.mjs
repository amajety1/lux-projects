export const ANSWER_MODEL = 'gpt-6.2-astra';

// GPT-6.2 rejects temperature. Medium is the documented starting effort.
export function completionBody(model, messages) {
 const body = { model, response_format: { type: 'json_object' }, messages };
 if (String(model).startsWith('gpt-6')) body.reasoning_effort = 'medium';
 else body.temperature = 0.2;
 return body;
}

export async function openaiComplete({ key, model = ANSWER_MODEL, messages, signal, transport = fetch }) {
 if (!key) throw new Error('The AI model is not connected.');
 const response = await transport('https://api.openai.com/v1/chat/completions', {
  method: 'POST',
  headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
  body: JSON.stringify(completionBody(model, messages)),
  signal,
 });
 const payload = await response.json().catch(() => ({}));
 if (!response.ok) throw new Error(payload.error?.message || `OpenAI request failed (${response.status}).`);
 const content = payload.choices?.[0]?.message?.content;
 if (!content) throw new Error('OpenAI returned an empty response.');
 return content;
}
