import test from 'node:test';
import assert from 'node:assert/strict';
import {ANSWER_MODEL, completionBody, openaiComplete} from '../chatbot/openai.mjs';
import {interpretRequest, replyRequest} from '../lib/conversation-understanding.mjs';
import {classifyReplyFailure} from '../lib/yelp-agent/customer-turn.mjs';

const JSON_WORD = "'messages' must contain the word 'json' in some form, to use 'response_format' of type 'json_object'.";
function transportFor(capture) {
 return async (_url, options) => {
  const body = JSON.parse(options.body);
  capture.push(body);
  const blob = body.messages.map(message => message.content).join('\n');
  if (body.response_format?.type === 'json_object' && !/\bjson\b/i.test(blob)) {
   return {ok: false, status: 400, json: async () => ({error: {message: JSON_WORD}})};
  }
  return {ok: true, status: 200, json: async () => ({choices: [{message: {content: '{"reply":"What day and time works for the consultation?"}'}}]})};
 };
}

test('astra requests omit temperature and ask for medium reasoning', () => {
 assert.equal(ANSWER_MODEL, 'gpt-6.2-astra');
 const body = completionBody(ANSWER_MODEL, [{role: 'user', content: 'Return JSON'}]);
 assert.equal(body.model, 'gpt-6.2-astra');
 assert.equal(Object.hasOwn(body, 'temperature'), false);
 assert.equal(body.reasoning_effort, 'medium');
 assert.deepEqual(body.response_format, {type: 'json_object'});
});

test('the OpenAI adapter rejects json mode until the reply request contains the word json', async () => {
 const rejected = [];
 await assert.rejects(openaiComplete({key: 'test-key', messages: [{role: 'system', content: 'Return {"reply":"..."} and nothing else.'}], transport: transportFor(rejected)}), new RegExp(JSON_WORD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
 assert.equal(classifyReplyFailure(new Error(JSON_WORD)).kind, 'api-rejection');
 assert.equal(classifyReplyFailure(Object.assign(new Error('The operation was aborted due to timeout'), {name: 'TimeoutError'})).kind, 'timeout');
 assert.equal(classifyReplyFailure(new Error('Model did not return JSON')).kind, 'malformed-output');
 assert.equal(classifyReplyFailure(Object.assign(new Error('The reply claims a booking, and no appointment id was returned.'), {replyFailure: 'reply-guard'})).kind, 'reply-guard');
 const sent = [];
 const replyMessages = replyRequest({messages: [{role: 'user', content: 'yes'}], booking: {type: 'need-time', purpose: 'consultation'}});
 const content = await openaiComplete({key: 'test-key', model: ANSWER_MODEL, messages: replyMessages, transport: transportFor(sent)});
 assert.match(content, /consultation/);
 assert.equal(sent[0].response_format.type, 'json_object');
 assert.equal(sent[0].model, 'gpt-6.2-astra');
 assert.match(sent[0].messages.map(message => message.content).join('\n'), /\bjson\b/i);
 const interpret = [];
 await openaiComplete({key: 'test-key', messages: interpretRequest({messages: [{role: 'user', content: 'Vehicle wrapping'}], verified: {}, now: new Date('2026-12-07T16:37:00.000Z')}), transport: transportFor(interpret)});
 assert.equal(interpret.length, 1);
});
