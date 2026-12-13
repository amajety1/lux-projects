import test from 'node:test';
import assert from 'node:assert/strict';
import { attachCitations, loadPricingNotes, pricingPrompt, verifyCitation } from '../chatbot/context.mjs';
import { answerQuestion } from '../chatbot/answer.mjs';
import { draftWithNotes, messagesForDraft } from '../chatbot/draft.mjs';
import { leadMessages } from '../chatbot/lead.mjs';

const notes = loadPricingNotes();
const tint = notes.find(note => note.file === 'tint-analysis.md');
const quote = 'PUREMAX Carbon, full car: $250. Sheet note on this line only: $50 off available.';

test('the pricing notes are injected and a cited line must be verbatim', async () => {
 assert.ok(notes.length >= 5);
 assert.equal(verifyCitation(quote, tint), true);
 assert.equal(verifyCitation('full car tint is $250', tint), false);
 assert.equal(verifyCitation(`${quote}\nMEGAMAX Nano Ceramic, full car: $400. No discount note on this line.`, tint), true);
 const result = await answerQuestion({
  messages: [{ role: 'user', content: 'How much is full car carbon tint?' }],
  notes,
  complete: async messages => {
   assert.match(messages[0].content, /FILE tint-analysis\.md/);
   assert.match(messages[0].content, /\$250/);
   assert.equal(messages.at(-1).content, 'How much is full car carbon tint?');
   return JSON.stringify({ reply: 'Full car PUREMAX Carbon is $250.', citations: [{ file: 'tint-analysis.md', quote }] });
  },
 });
 assert.match(result.reply, /\$250/);
 assert.equal(result.citations[0].verified, true);
 assert.equal(attachCitations({ citations: [{ file: 'tint-analysis.md', quote: 'not in the notes at all' }] }, notes)[0].verified, false);
});

test('a Zapier lead becomes the customer message', () => {
 const form = 'Question: What kind of service are you looking for?\nAnswer: Tint application';
 const lead = leadMessages({
  op: 'prepare',
  event: { businessId: '0-r19KGUxshc2l7Z2_8alw', leadId: 'dummy-lead', eventId: 'event-1', userType: 'CONSUMER', customerName: 'Dylan', text: form },
 });
 assert.equal(lead.customerName, 'Dylan');
 assert.deepEqual(lead.messages, [{ role: 'user', content: form }]);
 const followedUp = leadMessages({ text: 'Can you do it Saturday?', original: form });
 assert.equal(followedUp.messages.length, 2);
 assert.equal(followedUp.messages[0].content, form);
 assert.throws(() => leadMessages({ userType: 'BIZ', text: 'hello' }), /customer message/);
});

test('a notes answer becomes a sendable draft', async () => {
 const draft = await draftWithNotes({
  messages: [{ role: 'user', content: formMessage() }],
  notes,
  fingerprint: 'fingerprint',
  model: 'gpt-6.2-astra',
  complete: async () => JSON.stringify({ reply: 'Full car PUREMAX Carbon tint is $250.', citations: [{ file: 'tint-analysis.md', quote }] }),
 });
 assert.equal(draft.status, 'awaiting_human_review');
 assert.equal(draft.candidate.action, 'reply');
 assert.equal(draft.candidate.handoff, false);
 assert.equal(draft.attempts[0].review.pass, true);
 assert.equal(draft.candidate.evidence[0].verified, true);
});

test('a quote asks about the service and does not ask for dates', async () => {
 const form = 'Question: What kind of service are you looking for?\nAnswer: window tint\n\nQuestion: What kind of car do you have?\nAnswer: Honda\n\nQuestion: What model and year is your vehicle?\nAnswer: Civic 2022';
 let calls = 0;
 const rewritten = await answerQuestion({
  messages: [{ role: 'user', content: form }],
  notes,
  complete: async () => {
   calls += 1;
   if (calls === 1) return JSON.stringify({ reply: 'Full-car tint is $250 with PUREMAX Carbon. Which windows would you like tinted, and what dates work for you?', citations: [] });
   return JSON.stringify({ reply: 'Full-car tint is $250 with PUREMAX Carbon, $400 with MEGAMAX Nano Ceramic, or $500 with LLUMAR IRX Nano Ceramic. Which windows would you like tinted?', citations: [] });
  },
 });
 assert.equal(calls, 2);
 assert.match(rewritten.reply, /Which windows/);
 assert.doesNotMatch(rewritten.reply, /dates work|what day|drop-off|come in/i);
 const stripped = await answerQuestion({
  messages: [{ role: 'user', content: form }],
  notes,
  complete: async () => JSON.stringify({ reply: 'Full-car tint is $250. What dates work for you?', citations: [] }),
 });
 assert.match(stripped.reply, /\$250/);
 assert.doesNotMatch(stripped.reply, /dates work/i);
});

test('an inbox draft follows Lux instead of answering the form again', async () => {
 const messages = [{ role: 'user', content: 'How much is tint?' }, { role: 'assistant', content: 'Full car tint starts at $250.' }];
 assert.deepEqual(messagesForDraft(messages, { instructions: '', currentDraft: '' }), messages);
 const drafted = messagesForDraft(messages, { instructions: 'Mention the RAV4.', currentDraft: '' });
 assert.match(drafted.at(-1).content, /^Staff note:/);
 assert.match(drafted.at(-1).content, /RAV4/);
 let prompt = '';
 await answerQuestion({
  messages,
  notes,
  complete: async sent => {
   prompt = sent[0].content;
   assert.equal(sent.at(-1).role, 'assistant');
   return JSON.stringify({ reply: 'Want to go with one of those films, or should we set a time?', citations: [] });
  },
 });
 assert.match(prompt, /follow-up/);
 assert.doesNotMatch(prompt, /Include a dollar amount when the customer still needs a price/);
});

test('an unanswered warranty question keeps the honest reply and gives staff the question', async () => {
 const messages = [
  { role: 'assistant', content: 'PUREMAX, MEGAMAX and LLUMAR IRX are available.' },
  { role: 'user', content: 'How long is the warranty on each of those films?' },
 ];
 const reply = "We’ll check with the installer and get back to you with the warranty details.";
 const staffQuestion = 'What is the warranty on PUREMAX, MEGAMAX and LLUMAR IRX tint?';
 let calls = 0;
 const draft = await draftWithNotes({
  messages, notes, fingerprint: 'test', model: 'test',
  complete: async () => {
   assert.equal(++calls, 1, 'A question about warranty length should not trigger an installation estimate rewrite.');
   return JSON.stringify({reply, nextActor: 'customer', staffQuestion, citations: []});
  },
 });
 assert.equal(draft.candidate.reply, reply);
 assert.equal(draft.candidate.nextActor, 'lux');
 assert.equal(draft.candidate.staffQuestion, staffQuestion);
 const thanks = await answerQuestion({
  messages: [...messages, { role: 'assistant', content: reply }, { role: 'user', content: 'thanks' }],
  notes,
  complete: async () => JSON.stringify({reply: 'You’re welcome!', nextActor: 'lux', staffQuestion: '', citations: []}),
 });
 assert.equal(thanks.reply, 'You’re welcome!');
 assert.equal(thanks.nextActor, 'lux');
 assert.equal(thanks.staffQuestion, '');
});

test('manual drafts and follow-up drafts cannot raise a new staff question', async () => {
 const customer = { role: 'user', content: 'Does MEGAMAX come with a warranty?' };
 const complete = async () => JSON.stringify({reply: 'We’ll check the warranty details.', staffQuestion: 'What does the warranty cover?'});
 const manual = await draftWithNotes({messages: [customer], notes, complete, manualDraft: {instructions: '', currentDraft: ''}});
 const followUp = await answerQuestion({messages: [customer, {role: 'assistant', content: 'We’ll check.'}], notes, complete});
 assert.equal(manual.candidate.staffQuestion, '');
 assert.equal(followUp.staffQuestion, '');
});

function formMessage() {
 return 'Question: What kind of service are you looking for?\nAnswer: Tint application';
}
