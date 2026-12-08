import test from 'node:test';
import assert from 'node:assert/strict';
import {answerQuestion} from '../chatbot/answer.mjs';
import {pricingPrompt} from '../chatbot/context.mjs';
import {interpretRequest} from '../lib/conversation-understanding.mjs';
import {handleCustomerTurn} from '../lib/yelp-agent/customer-turn.mjs';

const notes = [{file: 'tint.md', text: 'PUREMAX Carbon, full car: $250.'}];
const prior = [
 {role: 'user', content: 'Question: What kind of service are you looking for?\nAnswer: window tint\n\nQuestion: What model and year is your vehicle?\nAnswer: Civic 2022'},
 {role: 'assistant', content: 'Full-car tint is $250, $400, or $500 depending on the film. Which windows do you want done?'},
 {role: 'user', content: 'all windows'},
 {role: 'assistant', content: 'Do you mean the sides and back, or do you want the front windshield and any sunroof glass tinted too?'},
 {role: 'user', content: 'sides and back. i dont want front windshield or sunroof'},
 {role: 'assistant', content: 'PUREMAX Carbon is $250, MEGAMAX Nano Ceramic is $400, and LLUMAR IRX Nano Ceramic is $500. Which film would you like?'},
];

test('the quote prompt invites a day only after the choice is settled', () => {
 const prompt = pricingPrompt(notes);
 assert.match(prompt, /do not stop at an acknowledgment/i);
 assert.match(prompt, /ask what day works/i);
 assert.match(prompt, /consultation/i);
 assert.match(prompt, /only researching or not ready/i);
 assert.match(prompt, /does not book anything/i);
 assert.match(prompt, /say "we", not "I"/);
 const interpret = interpretRequest({messages: [], verified: {}, now: new Date('2026-12-08T15:00:00.000Z')})[0].content;
 assert.match(interpret, /not consent to book/);
 assert.match(interpret, /Afternoon is 12:00 to 18:00/);
 assert.match(interpret, /Weekend is the next Saturday/);
 assert.match(interpret, /order earliest/);
 assert.match(interpret, /purpose consultation for PPF and vinyl/);
});

test('a tint form still asks about the service and not a day', async () => {
 const form = 'Question: What kind of service are you looking for?\nAnswer: window tint\n\nQuestion: What model and year is your vehicle?\nAnswer: Civic 2022';
 let calls = 0;
 const result = await answerQuestion({
  messages: [{role: 'user', content: form}],
  notes,
  complete: async () => {
   calls += 1;
   if (calls === 1) return JSON.stringify({reply: 'Full-car tint is $250. Which windows would you like tinted, and what dates work for you?', citations: []});
   return JSON.stringify({reply: 'Full-car tint is $250. Which windows would you like tinted?', citations: []});
  },
 });
 assert.equal(calls, 2);
 assert.match(result.reply, /Which windows/);
 assert.doesNotMatch(result.reply, /what day|dates work|come in/i);
});

test('an open scope question does not also ask for a day', async () => {
 const result = await answerQuestion({
  messages: [...prior.slice(0, 2), {role: 'user', content: 'all windows'}],
  notes,
  complete: async () => JSON.stringify({reply: 'Do you mean the sides and back, or do you want the front windshield too? What day works?', citations: []}),
 });
 assert.match(result.reply, /sides and back/i);
 assert.doesNotMatch(result.reply, /what day/i);
});

test('accepting a film in different words invites a day and does not recap the quote', async () => {
 const accepts = ['magamax', 'yeah the middle one', 'megamax please', 'the $400 film'];
 const invites = [
  'Got it, MEGAMAX it is. What day works to bring it in? We can check openings around that.',
  'MEGAMAX works. What day is good for us to look?',
  'We can do MEGAMAX. What day works for you?',
  'MEGAMAX it is. What day should we look at?',
 ];
 for (const [index, text] of accepts.entries()) {
  let calls = 0;
  const result = await answerQuestion({
   messages: [...prior, {role: 'user', content: text}],
   notes,
   complete: async () => {
    calls += 1;
    if (calls === 1) return JSON.stringify({reply: 'Got it, MEGAMAX it is.', citations: []});
    return JSON.stringify({reply: invites[index], citations: []});
   },
  });
  assert.equal(calls, 2, text);
  assert.match(result.reply, /what day/i);
  assert.match(result.reply, /\b(?:we|us)\b/i);
  assert.doesNotMatch(result.reply, /\$250|civic|phone number|sunroof|booked/i);
 }
});

test('a research question and a not-ready reply do not get another booking invitation', async () => {
 const research = await answerQuestion({
  messages: [...prior, {role: 'assistant', content: 'Got it, MEGAMAX it is. What day works to bring it in?'}, {role: 'user', content: 'how long does that film last?'}],
  notes,
  complete: async () => JSON.stringify({reply: 'Usually several years, and it depends on the car.', citations: []}),
 });
 assert.match(research.reply, /several years/i);
 assert.doesNotMatch(research.reply, /what day|come in|book/i);
 const waiting = await answerQuestion({
  messages: [...prior, {role: 'assistant', content: 'Got it, MEGAMAX it is. What day works to bring it in?'}, {role: 'user', content: 'not ready yet, just researching'}],
  notes,
  complete: async sent => {
   const last = sent.at(-1).content;
   if (/settled service choice/i.test(last)) return JSON.stringify({reply: 'No problem. We can look at a day whenever you want.', citations: []});
   return JSON.stringify({reply: 'No problem.', citations: []});
  },
 });
 assert.match(waiting.reply, /No problem/);
 assert.doesNotMatch(waiting.reply, /what day works/i);
});

test('a settled consultation asks for a consultation day', async () => {
 const result = await answerQuestion({
  messages: [
   {role: 'user', content: 'How much is a full front PPF on a Civic?'},
   {role: 'assistant', content: 'A coupe-sized full front is a rough $2000–$2500 comparison. Want us to look at your car in person?'},
   {role: 'user', content: 'yes lets do the full front'},
  ],
  notes,
  complete: async sent => {
   const last = sent.at(-1).content;
   if (/settled service choice/i.test(last)) return JSON.stringify({reply: 'Full front it is. What day works for a consultation?', citations: []});
   return JSON.stringify({reply: 'Full front it is.', citations: []});
  },
 });
 assert.match(result.reply, /consultation/i);
 assert.doesNotMatch(result.reply, /\$2000|civic/i);
});

test('a film choice uses an earlier day and does not book or ask for contact', async () => {
 const openings = [
  {label: 'Wednesday, December 9 at 2:00 PM', minutes: 14 * 60, start: '2026-12-09T19:00:00.000Z', date: '2026-12-09'},
  {label: 'Wednesday, December 9 at 4:00 PM', minutes: 16 * 60, start: '2026-12-09T21:00:00.000Z', date: '2026-12-09'},
 ];
 let commit = 0;
 let contact = 0;
 const result = await handleCustomerTurn({
  messages: [...prior, {role: 'user', content: 'tomorrow afternoon works'}, {role: 'assistant', content: 'Which film would you like?'}, {role: 'user', content: 'magamax'}],
  now: new Date('2026-12-08T15:00:00.000Z'),
  verified: {service: 'tint', phone: '', email: '', offers: []},
  resolveContact: async () => { contact += 1; throw Error('contact'); },
  commit: async () => { commit += 1; return {status: 'created', appointmentId: 'appt-1'}; },
  loadAvailability: async ({query}) => {
   assert.equal(query.intent, 'browse');
   assert.equal(query.service, 'tint');
   assert.equal(query.windows[0].date, '2026-12-09');
   assert.equal(query.windows[0].start, '12:00');
   return {ok: true, queried: true, kind: 'openings', openings, query: {service: 'tint', purpose: 'drop_off'}, searched: [{date: '2026-12-09'}]};
  },
  complete: async messages => {
   const system = String(messages[0]?.content || '');
   if (system.includes('LUX_INTERPRET_V1')) return JSON.stringify({scheduling: false, availability: {intent: 'browse', service: 'tint', windows: [{date: '2026-12-09', start: '12:00', end: '18:00'}]}});
   return JSON.stringify({reply: 'Tomorrow afternoon we can do 2:00 PM and 4:00 PM. Any of those work?'});
  },
 });
 assert.equal(contact, 0);
 assert.equal(commit, 0);
 assert.match(result.result.candidate.reply, /2:00 PM/);
 assert.match(result.result.candidate.reply, /4:00 PM/);
 assert.doesNotMatch(result.result.candidate.reply, /booked|appointment|phone|email|\$400|civic/i);
});
