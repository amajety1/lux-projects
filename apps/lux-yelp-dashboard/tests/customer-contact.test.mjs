import test from 'node:test';
import assert from 'node:assert/strict';
import {ASK_BOTH, ASK_EMAIL, ASK_PHONE, CHECK_TIME, CLARIFY_EMAIL, CLARIFY_PHONE, DECLINED_CHECK, claimsBooking, contactPatch, createContactBody, extractVerifiedContact, planAppointment, previewContactCorrection, splitDisplayName, upstreamContactFields} from '../lib/customer-contact.mjs';
import {mergeStoredIdentity} from '../lib/customer-identity.mjs';

const lead = 'lead-jeff';
const placeholder = {id: 'jeff-contact', firstName: 'Yelp inquiry', lastName: lead, phone: '', email: '', dnd: true, tags: ['lux-yelp-ai']};

test('Yelp display names keep initials and never use the lead id as a surname', () => {
 const name = splitDisplayName('Jeff D.', lead);
 assert.deepEqual(name, {display: 'Jeff D.', firstName: 'Jeff', lastName: 'D.'});
 assert.deepEqual(splitDisplayName('Jeff', lead), {display: 'Jeff', firstName: 'Jeff', lastName: ''});
 assert.equal(splitDisplayName(lead, lead).display, '');
 const preview = previewContactCorrection(placeholder, {displayName: 'Jeff D.', leadId: lead});
 assert.equal(preview.contactId, 'jeff-contact');
 assert.deepEqual(preview.patch, {firstName: 'Jeff', lastName: 'D.'});
 assert.equal(preview.current.dnd, true);
 assert.deepEqual(preview.preserved, ['id', 'notes', 'appointments', 'dnd', 'communication preferences']);
 assert.equal(preview.booked, false);
 const body = createContactBody({leadId: lead, locationId: 'loc', tags: ['lux-yelp-ai'], profile: {displayName: name, phone: '', email: '', conflicts: []}});
 assert.equal(body.firstName, 'Jeff');
 assert.equal(body.lastName, 'D.');
 assert.notEqual(body.lastName, lead);
 assert.equal(body.firstName.includes(lead), false);
 assert.equal(body.dnd, undefined);
});

test('a manual name and a saved phone are not replaced by a blank or a different value', () => {
 const manual = {id: 'jeff-contact', firstName: 'Jeffrey', lastName: 'Dale', phone: '+17035550100', email: 'jeff@example.com', dnd: true};
 const decision = contactPatch(manual, {displayName: splitDisplayName('Jeff D.', lead), phone: '', email: ''}, lead);
 assert.deepEqual(decision.patch, {});
 const conflict = contactPatch(manual, {displayName: splitDisplayName('Jeff D.', lead), phone: '+17035550199', email: ''}, lead);
 assert.equal(conflict.patch.phone, undefined);
 assert.equal(conflict.conflicts[0].field, 'phone');
 assert.equal(conflict.conflicts[0].kept, '+17035550100');
 const filled = contactPatch({...manual, phone: '', email: ''}, {displayName: splitDisplayName('Jeff D.', lead), phone: '+17035550100', email: 'jeff@example.com'}, lead);
 assert.equal(filled.patch.phone, '+17035550100');
 assert.equal(filled.patch.email, 'jeff@example.com');
 assert.equal(filled.patch.firstName, undefined);
});

test('only the customer’s own phone and email are saved', () => {
 const mine = extractVerifiedContact({messages: [{role: 'user', content: 'My number is 703-555-0100 and my email is jeff@example.com.'}]});
 assert.equal(mine.phone, '+17035550100');
 assert.equal(mine.email, 'jeff@example.com');
 const lux = extractVerifiedContact({messages: [{role: 'user', content: 'I called 571-417-5722.'}]});
 assert.equal(lux.phone, '');
 const wife = extractVerifiedContact({messages: [{role: 'user', content: "Call my wife at 703-555-0199."}]});
 assert.equal(wife.phone, '');
 assert.equal(wife.rejectedOther, true);
 const assistant = extractVerifiedContact({messages: [{role: 'assistant', content: 'Call us at 571-417-5722.'}, {role: 'user', content: 'Thanks'}]});
 assert.equal(assistant.phone, '');
});

test('the prepare payload has no phone or email unless Zapier maps the Yelp lead fields', () => {
 const event = {businessId: '0-r19KGUxshc2l7Z2_8alw', leadId: 'dummy-lead', eventId: 'event-1', userType: 'CONSUMER', customerName: 'Dylan', text: 'Question: What kind of service are you looking for?\nAnswer: Tint application'};
 const fields = upstreamContactFields(event);
 assert.deepEqual(fields.present.name, ['customerName']);
 assert.deepEqual(fields.present.phone, []);
 assert.deepEqual(fields.present.email, []);
 assert.ok(fields.missing.includes('phone'));
 assert.ok(fields.missing.includes('email'));
 assert.ok(fields.missing.includes('relayPhone'));
 assert.ok(fields.missing.includes('relayEmail'));
 const mapped = upstreamContactFields({...event, temporary_phone_number: '703-555-0100', temporary_email_address: 'abc@messaging.yelp.com', user_display_name: 'Dylan K.'});
 assert.deepEqual(mapped.present.relayPhone, ['temporary_phone_number']);
 assert.deepEqual(mapped.present.relayEmail, ['temporary_email_address']);
});

test('an appointment asks only for the contact details that are missing', () => {
 const both = planAppointment({messages: [{role: 'user', content: 'Can I come in Saturday at 10am?'}]});
 assert.equal(both.reply, ASK_BOTH);
 assert.equal(both.handoff, false);
 assert.equal(both.nextActor, 'customer');
 assert.equal(both.booked, false);
 assert.equal(claimsBooking(both.reply), false);
 assert.deepEqual(both.schedule.missing, ['phone', 'email']);
 const phone = planAppointment({messages: [{role: 'user', content: 'Can I book Saturday? My email is jeff@example.com.'}]});
 assert.equal(phone.reply, ASK_PHONE);
 assert.equal(phone.schedule.missing.includes('email'), false);
 const email = planAppointment({messages: [{role: 'user', content: 'I want an appointment. Call me at 703-555-0100.'}]});
 assert.equal(email.reply, ASK_EMAIL);
 const ready = planAppointment({messages: [{role: 'user', content: 'Please schedule me Saturday. My number is 703-555-0100 and my email is jeff@example.com.'}]});
 assert.equal(ready.reply, CHECK_TIME);
 assert.equal(ready.handoff, true);
 assert.equal(ready.nextActor, 'lux');
 assert.equal(ready.schedule.booked, false);
 assert.equal(claimsBooking(ready.reply), false);
});

test('details already supplied, invalid details, and a refusal do not invent a booking', () => {
 const saved = planAppointment({contact: {phone: '+17035550100', email: 'jeff@example.com'}, messages: [{role: 'user', content: 'Can I come in tomorrow afternoon?'}]});
 assert.equal(saved.reply, CHECK_TIME);
 assert.equal(saved.schedule.missing.length, 0);
 const invalid = planAppointment({messages: [{role: 'user', content: 'Question: Phone\nAnswer: 555\n\nCan I schedule Saturday? My email is jeff@example.com.'}]});
 assert.equal(invalid.reply, CLARIFY_PHONE);
 assert.equal(invalid.extracted.phone, '');
 const spoken = planAppointment({messages: [{role: 'user', content: 'Book me Saturday. Call me at 703-555-0100. My email is jeff at example dot com.'}]});
 assert.equal(spoken.reply, CLARIFY_EMAIL);
 assert.equal(spoken.extracted.email, '');
 const refused = planAppointment({memory: {askedPhone: true, askedEmail: true}, messages: [{role: 'user', content: 'Can I come in Saturday?'}, {role: 'user', content: "I'd rather not share my phone or email."}]});
 assert.equal(refused.memory.phoneDeclined, true);
 assert.equal(refused.memory.emailDeclined, true);
 assert.equal(planAppointment({messages: [{role: 'user', content: "I don't want tint. Can I come in Saturday?"}]}).memory.phoneDeclined, false);
 const again = planAppointment({memory: refused.memory, messages: [{role: 'user', content: 'Can I come in Saturday?'}, {role: 'user', content: "I'd rather not share my phone or email."}]});
 assert.equal(again.reply, DECLINED_CHECK);
 assert.equal(again.schedule.missing.length, 0);
 assert.equal(again.booked, false);
 assert.match(again.schedule.detail, /declined/);
 assert.match(again.schedule.detail, /No appointment has been booked/);
});

test('dashboard identity keeps the first real name and does not blank a saved phone', () => {
 const first = mergeStoredIdentity({}, {leadId: lead, customerName: 'Jeff D.', phone: '+17035550100', email: ''});
 assert.equal(first.yelpLeadId, lead);
 assert.equal(first.customerName, 'Jeff D.');
 const corrected = mergeStoredIdentity(first, {customerName: 'Jeffrey Dale', phone: '', email: 'jeff@example.com'});
 assert.equal(corrected.customerName, 'Jeff D.');
 assert.equal(corrected.nameConflict, true);
 assert.equal(corrected.phone, '+17035550100');
 assert.equal(corrected.email, 'jeff@example.com');
});
