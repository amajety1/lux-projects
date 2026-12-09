import test from 'node:test';
import assert from 'node:assert/strict';
import {answerQuestion} from '../chatbot/answer.mjs';
import {openaiComplete} from '../chatbot/openai.mjs';
import {asksToResendPhoto, attachmentsOf, cleanMessage, photoWasSent, yelpImageUrl} from '../lib/chat-messages.mjs';
import {reconcileChats} from '../lib/chat-records.mjs';
import {replyGuard, replyRequest} from '../lib/conversation-understanding.mjs';

const photo = 'https://s3-media0.fl.yelpcdn.com/bphoto/hood.jpg';
const notes = [{file: 'vinyl.md', text: 'A full vinyl wrap is priced from the sheet.'}];

test('Yelp photo fields are kept and other links are not', () => {
 const kept = attachmentsOf({text: "Here's a photo", attachment_url: photo, event_content: {attachments: [{url: 'https://yelp-attachments.s3.amazonaws.com/hood.jpg', mime_type: 'image/jpeg'}]}});
 assert.deepEqual(kept.map(item => item.url), [photo, 'https://yelp-attachments.s3.amazonaws.com/hood.jpg']);
 assert.equal(attachmentsOf({attachments: ['javascript:alert(1)', 'https://evil.test/a.jpg', 'https://yelpcdn.com.evil.test/a.jpg']}).length, 0);
 const missing = cleanMessage({role: 'user', content: "Here's a photo", eventId: 'photo-2'});
 assert.equal(missing.photoMissing, true);
 assert.equal(missing.attachments.length, 0);
 assert.equal(photoWasSent('The car is white.'), false);
 assert.equal(asksToResendPhoto('No need to resend it. We can look in person.'), false);
 assert.equal(asksToResendPhoto('Could you resend the photo?'), true);
 const stored=`https://lux-yelp-dashboard.aniketmaj21.workers.dev/api/customer-photo?id=photo-1&t=${'ab'.repeat(32)}`;
 assert.equal(yelpImageUrl(stored), stored);
 assert.equal(attachmentsOf({attachments:[stored]}).length, 1);
 assert.equal(yelpImageUrl('https://lux-yelp-dashboard.aniketmaj21.workers.dev/api/inbox'), '');
 assert.equal(yelpImageUrl(`https://lux-yelp-dashboard.aniketmaj21.workers.dev/api/customer-photo?id=photo-1&t=${'ab'.repeat(4)}`), '');
});

test('a saved photo event keeps its image and a photo with no file stays flagged', () => {
 const chats = reconcileChats([{leadId: 'LEAD', messages: [{role: 'user', content: "Here's a photo", eventId: 'photo-2', at: '2026-12-09T19:40:00.000Z'}]}], [
  {key: 'agent-incoming:LEAD:photo-1', value: {leadId: 'LEAD', eventId: 'photo-1', text: "Here's a photo", attachment_url: photo, receivedAt: '2026-12-09T19:23:00.000Z'}},
  {key: 'agent-incoming:LEAD:photo-2', value: {leadId: 'LEAD', eventId: 'photo-2', text: "Here's a photo", attachments: [], receivedAt: '2026-12-09T19:40:00.000Z'}},
 ]);
 const messages = chats[0].messages;
 assert.equal(messages.find(message => message.eventId === 'photo-1').attachments[0].url, photo);
 assert.equal(messages.find(message => message.eventId === 'photo-1').photoMissing, undefined);
 assert.equal(messages.find(message => message.eventId === 'photo-2').photoMissing, true);
 assert.equal(messages.find(message => message.eventId === 'photo-2').attachments.length, 0);
});

test('a photo is sent to OpenAI as the image, and a missing photo is not asked for again', async () => {
 const seen = [];
 const complete = async messages => {
  seen.push(messages);
  const last = messages.at(-1);
  const rewrite = last?.role === 'user' && /Do not say you saw/.test(String(last.content || ''));
  if (rewrite) return JSON.stringify({reply: 'We can look at the chipped spot in person and go over the white and light pink.', nextActor: 'customer', citations: []});
  if (JSON.stringify(messages).includes('image_url')) return JSON.stringify({reply: 'We can see the chipped spot on the hood. The white and light pink both work.', nextActor: 'customer', citations: []});
  return JSON.stringify({reply: 'The photo did not come through. Could you resend it?', nextActor: 'customer', citations: []});
 };
 const shown = await answerQuestion({messages: [{role: 'user', content: "Here's a photo", attachments: [{url: photo, type: 'image', name: 'Customer photo'}]}], notes, complete});
 assert.match(shown.reply, /chipped spot|white/);
 const parts = seen[0].flatMap(message => Array.isArray(message.content) ? message.content : []);
 assert.equal(parts.some(part => part.type === 'image_url' && part.image_url.url === photo), true);
 const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
 const sent = [];
 await openaiComplete({
  key: 'test-key',
  messages: seen[0],
  imageFetch: async url => {
   assert.equal(url, photo);
   return {ok: true, headers: {get: () => 'image/jpeg'}, arrayBuffer: async () => bytes.buffer};
  },
  transport: async (_url, options) => {
   sent.push(JSON.parse(options.body));
   return {ok: true, json: async () => ({choices: [{message: {content: '{"reply":"ok"}'}}]})};
  },
 });
 assert.match(JSON.stringify(sent[0].messages), /data:image\/jpeg;base64,/);
 const first = await answerQuestion({messages: [{role: 'user', content: 'The car is white with a chip on the hood.'}, {role: 'user', content: "Here's a photo", photoMissing: true}], notes, complete});
 const second = await answerQuestion({messages: [{role: 'user', content: "Here's a photo", photoMissing: true}, {role: 'assistant', content: first.reply}, {role: 'user', content: "Here's a photo", photoMissing: true}], notes, complete});
 assert.equal(asksToResendPhoto(first.reply), false);
 assert.equal(asksToResendPhoto(second.reply), false);
 assert.doesNotMatch(`${first.reply}\n${second.reply}`, /saw (?:the |your )?photo|can see the photo/i);
});

test('a scheduling reply gets the image and cannot ask for a missing photo', () => {
 const request = replyRequest({messages: [{role: 'user', content: "Here's a photo", attachments: [{url: photo}]}], booking: {type: 'idle'}});
 const user = request.find(message => message.role === 'user');
 assert.equal(user.content.some(part => part.type === 'image_url' && part.image_url.url === photo), true);
 assert.match(replyGuard('Could you resend the photo?', {photoMissing: true}), /did not sync/);
 assert.equal(replyGuard('We can look at that in person.', {photoMissing: true}), '');
});
