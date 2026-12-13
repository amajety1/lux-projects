import test from 'node:test';
import assert from 'node:assert/strict';
import {applyUnderstanding, replyGuard} from '../lib/conversation-understanding.mjs';
import {readPhoneCandidates} from '../lib/customer-contact.mjs';

const screenshot = 'phone: 4044572790\nemail: aniketmaj21@gmail.com';

test('the old reader rejects a labeled phone unless asked, including when the saved flag has the wrong name', () => {
 assert.equal(readPhoneCandidates(screenshot, {asked: false}).ambiguous, true);
 assert.equal(readPhoneCandidates(screenshot, {asked: false}).phone, '');
 assert.equal(readPhoneCandidates(screenshot, {asked: undefined}).phone, '');
 assert.equal(readPhoneCandidates('phone: 4044572790\n4044572790\nemail: aniketmaj21@gmail.com', {asked: true}).phone, '');
});

test('a labeled phone and email are accepted from model JSON without an asked flag', () => {
 const result = applyUnderstanding({
  scheduling: true,
  phone: {value: '4044572790', whose: 'customer', evidence: 'phone: 4044572790'},
  email: {value: 'aniketmaj21@gmail.com', whose: 'customer', evidence: 'email: aniketmaj21@gmail.com'},
 }, {messages: [{role: 'user', content: screenshot}]});
 assert.equal(result.verified.phone, '+14044572790');
 assert.equal(result.verified.email, 'aniketmaj21@gmail.com');
 assert.equal(result.diagnostics.kind || '', '');
});

test('phone formats normalize, and years, shop numbers, prices, and times do not become phones', () => {
 for (const value of ['(404) 457-2790', '404-457-2790', '+1 404 457 2790']) {
  const evidence = `phone: ${value}`;
  const result = applyUnderstanding({phone: {value, whose: 'customer', evidence}}, {messages: [{role: 'user', content: evidence}]});
  assert.equal(result.verified.phone, '+14044572790');
 }
 for (const [value, evidence] of [['2026', '2026 palisade'], ['571-417-5722', 'Call 571-417-5722'], ['400', 'It is $400'], ['10:00', 'Saturday at 10:00']]) {
  const result = applyUnderstanding({phone: {value, whose: 'customer', evidence}}, {messages: [{role: 'user', content: evidence}]});
  assert.equal(result.verified.phone, '');
 }
});

test('invented evidence, another person, and an unclear owner do not get saved', () => {
 const invented = applyUnderstanding({phone: {value: '4044572790', whose: 'customer', evidence: 'not in the message'}}, {messages: [{role: 'user', content: screenshot}]});
 assert.equal(invented.verified.phone, '');
 const other = applyUnderstanding({phone: {value: '4044572790', whose: 'other', evidence: "my wife's number is 4044572790"}}, {messages: [{role: 'user', content: "my wife's number is 4044572790"}]});
 assert.equal(other.verified.phone, '');
 assert.equal(other.diagnostics.kind, 'ambiguous-information');
 const unknown = applyUnderstanding({phone: {value: '4044572790', whose: 'unknown', evidence: '4044572790'}}, {messages: [{role: 'user', content: '4044572790'}]});
 assert.equal(unknown.verified.phone, '');
});

test('a correction replaces the saved phone, and a refusal is kept until a new number is supplied', () => {
 const corrected = applyUnderstanding({phone: {value: '4044572790', whose: 'customer', evidence: 'use 4044572790', correction: true}}, {messages: [{role: 'user', content: 'use 4044572790 instead'}], verified: {phone: '+17035550100', email: 'a@b.co', phoneRefused: false, emailRefused: false, offers: []}});
 assert.equal(corrected.verified.phone, '+14044572790');
 assert.equal(corrected.phoneCorrected, true);
 const refused = applyUnderstanding({phone: {refused: true, evidence: 'rather not share my phone'}}, {messages: [{role: 'user', content: 'I would rather not share my phone'}], verified: {phone: '+17035550100', phoneRefused: false, offers: []}});
 assert.equal(refused.verified.phone, '');
 assert.equal(refused.verified.phoneRefused, true);
 const kept = applyUnderstanding({scheduling: false}, {messages: [{role: 'user', content: 'thanks'}], verified: {phoneRefused: true, phone: '', offers: []}});
 assert.equal(kept.verified.phoneRefused, true);
});

test('a surname initial is not expanded, and a later time replaces the saved preference', () => {
 const name = applyUnderstanding({name: {display: 'Jeff Dale', evidence: 'Jeff D.', correction: true}}, {messages: [{role: 'user', content: 'Jeff D.'}]});
 assert.equal(name.verified.name.display || '', '');
 const kept = applyUnderstanding({name: {display: 'Jeff D.', evidence: 'Jeff D.'}}, {messages: [{role: 'user', content: 'Jeff D.'}]});
 assert.equal(kept.verified.name.lastName, 'D.');
 const moved = applyUnderstanding({scheduling: true, preference: {date: '2026-12-13', time: '11:00', evidence: 'Sunday at 11', changeOfMind: true}}, {messages: [{role: 'user', content: 'Actually Sunday at 11 works better.'}], verified: {preference: {date: '2026-12-12', minutes: 600, flexible: false}, offers: [{start: 'old'}]}});
 assert.equal(moved.verified.preference.date, '2026-12-13');
 assert.equal(moved.verified.preference.minutes, 11 * 60);
 assert.deepEqual(moved.verified.offers, []);
});

test('vehicle wrapping is a vinyl service when the evidence is in the customer’s words', () => {
 const text = "Question: What kind of service are you looking for?\nAnswer: Vehicle wrapping\nQuestion: What model and year is your vehicle?\nAnswer: Toyota RAV4";
 const accepted = applyUnderstanding({scheduling: true, service: {key: 'vinyl', evidence: 'wrapping'}, preference: {date: '2026-12-09', time: '10:00', evidence: 'tomorrow at 10'}}, {messages: [{role: 'user', content: text}]});
 assert.equal(accepted.verified.service, 'vinyl');
 assert.equal(accepted.verified.serviceAmbiguous, false);
 assert.equal(accepted.scheduling, false);
 assert.equal(accepted.verified.preference, null);
 const followUp = applyUnderstanding({scheduling: true, preference: {date: '2026-12-09', time: '10:00', evidence: 'tomorrow at 10'}}, {messages: [{role: 'user', content: text}, {role: 'assistant', content: 'A wrap for a similar vehicle starts around $400.'}, {role: 'user', content: 'Can I come in tomorrow at 10?'}], verified: accepted.verified});
 assert.equal(followUp.scheduling, true);
 assert.equal(followUp.verified.service, 'vinyl');
 assert.equal(followUp.verified.preference.date, '2026-12-09');
 const unknown = applyUnderstanding({scheduling: true, service: {key: 'paint', evidence: 'wrapping'}}, {messages: [{role: 'user', content: text}]});
 assert.equal(unknown.verified.service, '');
 const invented = applyUnderstanding({scheduling: true, service: {key: 'vinyl', evidence: 'full color change'}}, {messages: [{role: 'user', content: text}]});
 assert.equal(invented.verified.service, '');
});

test('a new broad date constraint clears outdated appointment choices', () => {
 const text = 'It has to be mid-January or later.';
 const result = applyUnderstanding({scheduling: true, preference: {changeOfMind: true, evidence: text}}, {
  messages: [{role: 'user', content: text}],
  verified: {
   preference: {date: '2026-12-14', minutes: 540},
   offers: [{start: '2026-12-14T14:00:00Z'}],
   availabilityCache: {query: {windows: [{date: '2026-12-14'}]}},
  },
 });
 assert.equal(result.verified.preference, null);
 assert.deepEqual(result.verified.offers, []);
 assert.equal(result.verified.availabilityCache, null);
});

test('a quote-first conversation requires new evidence for a calendar action', () => {
 const quote = 'Before I commit to a date, I need a total price.';
 const saved = {
  service: 'ceramic',
  preference: {date: '2026-12-19', minutes: 600},
  offers: [{start: '2026-12-19T15:00:00Z'}],
  availabilityCache: {query: {windows: [{date: '2026-12-19'}]}},
 };
 const quoted = applyUnderstanding({scheduling: true, quoteBeforeVisit: quote}, {
  messages: [{role: 'user', content: quote}], verified: saved,
 });
 assert.equal(quoted.quoteFirst, true);
 assert.equal(quoted.scheduling, false);
 assert.deepEqual(quoted.verified.offers, []);
 assert.equal(quoted.verified.availabilityCache, null);

 const newMessage = 'Actually, what is open next Saturday?';
 const availability = {intent: 'browse', windows: [{date: '2026-12-19'}]};
 const update = applyUnderstanding({scheduling: true, calendarRequest: newMessage, availability}, {
  messages: [{role: 'user', content: 'mid-January or later'}], verified: quoted.verified,
 });
 assert.equal(update.availability, null);
 assert.equal(update.scheduling, false);

 const browse = applyUnderstanding({calendarRequest: newMessage, availability}, {
  messages: [{role: 'user', content: newMessage}], verified: quoted.verified,
 });
 assert.equal(browse.availability.intent, 'browse');
 assert.equal(browse.verified.quoteBeforeVisit, quote);

 const yes = 'Yes, book that for me.';
 const book = applyUnderstanding({
  scheduling: true, calendarRequest: yes, availability: {intent: 'book'},
  selection: {accept: true, index: 0, evidence: yes},
 }, {messages: [{role: 'user', content: yes}], verified: {...browse.verified, offers: saved.offers}});
 assert.equal(book.verified.quoteBeforeVisit, '');
 assert.equal(book.availability.intent, 'book');
 assert.equal(book.selection.accept, true);
});

test('an intake form does not become an availability lookup, and a resolved day does', () => {
 const form = 'Question: What kind of service are you looking for?\nAnswer: Window tint\nQuestion: What is your availability status?\nAnswer: FLEXIBLE';
 const intake = applyUnderstanding({scheduling: true, availability: {intent: 'browse', service: 'tint', windows: [{date: '2026-12-10'}]}, preference: {date: '2026-12-10', evidence: 'FLEXIBLE'}}, {messages: [{role: 'user', content: form}]});
 assert.equal(intake.scheduling, false);
 assert.equal(intake.availability, null);
 const browse = applyUnderstanding({availability: {intent: 'browse', service: 'tint', windows: [{date: '2026-12-10'}]}}, {messages: [{role: 'user', content: "What's available tomorrow?"}]} );
 assert.equal(browse.availability.intent, 'browse');
 assert.equal(browse.availability.windows[0].date, '2026-12-10');
 assert.equal(browse.scheduling, false);
});

test('a reply cannot claim a booking or a notification without the tool result', () => {
 assert.equal(replyGuard('Should I book that?', {}), '');
 assert.match(replyGuard("You're booked for Saturday.", {}), /appointment id/);
 assert.equal(replyGuard("You're booked for Saturday.", {appointmentId: 'appt-1'}), '');
 assert.match(replyGuard('I sent you a confirmation text.', {appointmentId: 'appt-1'}), /text or email/);
 assert.match(replyGuard("You're booked for a consultation on Saturday, Dec 12 at 2:30 PM. This Yelp chat is your confirmation.", {appointmentId: 'appt-1'}), /Yelp chat is the confirmation/);
 assert.equal(replyGuard("You're booked for a consultation on Saturday, Dec 12 at 2:30 PM.", {appointmentId: 'appt-1'}), '');
 const openings = {kind: 'openings', openings: [{minutes: 9 * 60, label: 'Thursday, December 10 at 9:00 AM'}]};
 assert.equal(replyGuard('Thursday, December 10 at 9:00 AM is open.', {availability: openings}), '');
 assert.match(replyGuard('What time would you like?', {availability: openings}), /returned openings/);
 assert.match(replyGuard('3:30 AM is open.', {availability: openings}), /not in the availability result/);
 assert.match(replyGuard('There is no availability tomorrow.', {availability: {kind: 'api-error', openings: []}}), /failed lookup/);
 assert.equal(replyGuard('I checked 2026-12-10 and nothing is open in that window.', {availability: {kind: 'empty', openings: []}}), '');
});
