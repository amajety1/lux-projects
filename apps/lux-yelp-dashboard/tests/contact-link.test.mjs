import test from 'node:test';
import assert from 'node:assert/strict';
import {linkDecision, resolveContactMatch} from '../lib/contact-link.mjs';

test('a unique phone or email match is reused', () => {
 assert.deepEqual(resolveContactMatch({phoneHits: [{id: 'a'}], emailHits: []}), {action: 'reuse', id: 'a'});
 assert.deepEqual(resolveContactMatch({phoneHits: [], emailHits: [{id: 'a'}]}), {action: 'reuse', id: 'a'});
 assert.equal(resolveContactMatch({phoneHits: [{id: 'a'}], emailHits: [{id: 'a'}]}).action, 'reuse');
 assert.equal(resolveContactMatch({phoneHits: [], emailHits: []}).action, 'create');
});

test('phone and email on different people, or several matches, are a conflict', () => {
 const split = resolveContactMatch({phoneHits: [{id: 'phone-person'}], emailHits: [{id: 'email-person'}]});
 assert.equal(split.action, 'conflict');
 assert.equal(split.phoneContactId, 'phone-person');
 assert.equal(split.emailContactId, 'email-person');
 assert.equal(resolveContactMatch({phoneHits: [{id: 'a'}, {id: 'b'}], emailHits: []}).action, 'conflict');
});

test('an empty conversation contact can adopt the matched person, and a filled one cannot', () => {
 const matched = [{id: 'real'}];
 assert.equal(linkDecision({tagged: [{id: 'shell'}], phoneHits: matched, emailHits: [], placeholder: true}).action, 'adopt');
 const kept = linkDecision({tagged: [{id: 'shell'}], phoneHits: matched, emailHits: [], placeholder: false});
 assert.equal(kept.action, 'conflict');
 assert.equal(kept.contactId, 'shell');
 assert.equal(linkDecision({tagged: [], phoneHits: matched, emailHits: matched}).action, 'reuse');
});
