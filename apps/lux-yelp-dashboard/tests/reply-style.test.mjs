import test from 'node:test';
import assert from 'node:assert/strict';
import {replyGuard, replyRequest} from '../lib/conversation-understanding.mjs';
import {pricingPrompt} from '../chatbot/context.mjs';
import {fallbackReply, handleCustomerTurn} from '../lib/yelp-agent/customer-turn.mjs';

const quoteFacts = /\$449|civic|puremax|sunroof|side windows|phone number and email|we have your phone/i;

function leaks(reply) {
 return quoteFacts.test(reply);
}

test('the schedule prompt answers the latest message in the shop voice', () => {
 const prompt = replyRequest({messages: [], booking: {type: 'availability'}}).find(message => message.role === 'system').content;
 assert.match(prompt, /say "we", not "I"/);
 assert.match(prompt, /Say "we can do", not "I can do"/);
 assert.match(prompt, /Tomorrow we can do/);
 assert.doesNotMatch(prompt, /Want me to book|business voice|Acknowledge contact details/);
 assert.match(prompt, /Do not restate them/);
 assert.match(prompt, /unless appointmentId is present/);
 assert.match(prompt, /no appointment was booked/i);
 assert.match(prompt, /You're booked for a consultation Saturday at 2:30/);
 assert.match(prompt, /Do not say this Yelp chat is the confirmation/);
});

test('a later price reply does not recap, and it uses we', () => {
 const first = pricingPrompt([{file: 'tint.md', text: 'Full car $250'}], {followUp: false});
 const later = pricingPrompt([{file: 'tint.md', text: 'Full car $250'}], {followUp: true});
 assert.match(first, /say "we", not "I"/);
 assert.match(first, /do not restate it unless it changed or the customer asked/i);
 assert.match(later, /do not mention their phone or email/i);
 assert.doesNotMatch(later, /Include a dollar amount when the customer still needs a price/);
});

test('the Wednesday conversation adds the new fact and does not recap the quote', () => {
 const times = [
  {label: 'Wednesday, December 9 at 2:00 PM'},
  {label: 'Wednesday, December 9 at 2:30 PM'},
  {label: 'Wednesday, December 9 at 3:00 PM'},
  {label: 'Wednesday, December 9 at 3:30 PM'},
  {label: 'Wednesday, December 9 at 4:00 PM'},
 ];
 const openings = fallbackReply({type: 'availability', offers: times, schedule: {availability: {more: false}}});
 const chosen = fallbackReply({type: 'offer', exact: true, offers: [times[0]]});
 const failed = fallbackReply({type: 'failed', schedule: {detail: 'Scheduling failed: the slot was rejected. No appointment has been booked.'}});
 const booked = fallbackReply({type: 'booked'}, {appointmentId: 'simappt0123456789abcdef', when: 'Wednesday, December 9 at 2:00 PM', purpose: 'drop-off'});
 for (const reply of [openings, chosen, failed, booked]) assert.equal(leaks(reply), false, reply);
 assert.match(openings, /We can do/);
 assert.match(openings, /2:00 PM/);
 assert.match(openings, /4:00 PM/);
 assert.match(openings, /Any of those work/);
 assert.doesNotMatch(openings, /\bI can\b/);
 assert.match(chosen, /2:00 PM is open/);
 assert.match(chosen, /Want us to book it/);
 assert.match(failed, /No appointment has been booked/);
 assert.match(booked, /You're booked for a drop-off on Wednesday, December 9 at 2:00 PM/);
 assert.doesNotMatch(booked, /this chat is the confirmation|Yelp chat|simappt|not a promise/i);
 assert.doesNotMatch(booked, /booked for a window tint|PUREMAX|\$/);
});

test('other turns ask only for the missing piece, in a few different shapes', () => {
 const day = fallbackReply({type: 'need-time', purposeLabel: 'drop-off'});
 const phone = fallbackReply({type: 'need-contact', missing: ['phone']});
 const both = fallbackReply({type: 'need-contact', missing: ['phone', 'email']});
 const taken = fallbackReply({type: 'offer', offers: [{label: 'Thursday at 11:00 AM'}, {label: 'Thursday at 1:00 PM'}]});
 assert.equal(leaks(day) || leaks(phone) || leaks(taken), false);
 assert.doesNotMatch(both, /\$|civic|puremax|sunroof/i);
 assert.match(day, /What day works for the drop-off/);
 assert.match(phone, /number/);
 assert.doesNotMatch(phone, /email/);
 assert.match(both, /phone number and email/);
 assert.match(taken, /We can do Thursday at 11:00 AM/);
 assert.doesNotMatch(taken, /\bI can\b/);
});

test('a grounded conversational reply is kept, and a booking claim without an id is not', async () => {
 const openings = [14, 14.5, 15, 15.5, 16].map(hour => ({label: '', minutes: Math.round(hour * 60), start: '', date: '2026-12-09'}));
 const clocks = ['2:00 PM', '2:30 PM', '3:00 PM', '3:30 PM', '4:00 PM'];
 openings.forEach((item, index) => { item.label = `Wednesday, December 9 at ${clocks[index]}`; });
 const varied = [
  `Tomorrow we can do ${clocks.join(', ')}. Any of those work?`,
  `We've got ${clocks.join(', ')} tomorrow. Which one do you want?`,
 ];
 let turn = 0;
 const result = await handleCustomerTurn({
  messages: [{role: 'user', content: 'Can you check tomorrow?'}],
  now: new Date('2026-12-08T15:00:00.000Z'),
  verified: {phone: '+12025550134', email: 'pat@example.com', service: 'tint', offers: []},
  loadAvailability: async () => ({ok: true, queried: true, kind: 'openings', openings, query: {service: 'tint', purpose: 'drop_off'}, searched: [{date: '2026-12-09'}]}),
  complete: async messages => {
   const system = String(messages[0]?.content || '');
   if (system.includes('LUX_INTERPRET_V1')) return JSON.stringify({availability: {intent: 'browse', service: 'tint', windows: [{date: '2026-12-09'}]}});
   return JSON.stringify({reply: varied[turn++]});
  },
 });
 assert.equal(result.result.candidate.reply, varied[0]);
 assert.equal(leaks(result.result.candidate.reply), false);
 assert.match(replyGuard("You're booked for Wednesday.", {}), /appointment id/);
 const kept = replyGuard(`We can do ${clocks.join(', ')}. We have your phone number and email. The total is $449 for the Civic.`, {availability: {kind: 'openings', openings}});
 assert.equal(kept, '');
});
