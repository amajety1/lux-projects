import test from 'node:test';
import assert from 'node:assert/strict';
import {ANSWER_MODEL, completionBody} from '../chatbot/openai.mjs';

test('astra requests omit temperature and ask for medium reasoning', () => {
 assert.equal(ANSWER_MODEL, 'gpt-6.2-astra');
 const body = completionBody(ANSWER_MODEL, [{role: 'user', content: 'Return JSON'}]);
 assert.equal(body.model, 'gpt-6.2-astra');
 assert.equal(Object.hasOwn(body, 'temperature'), false);
 assert.equal(body.reasoning_effort, 'medium');
 assert.deepEqual(body.response_format, {type: 'json_object'});
});
