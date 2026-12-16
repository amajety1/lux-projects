import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {sendStaffSms} from '../lib/staff-sms.mjs';
import {BUSINESS, DUMMY} from '../lib/yelp-reply-policy.mjs';
import {LOCATION} from '../lib/yelp-agent/ghl-client.mjs';

const job = {
 phase: 'sent',
 leadId: 'synthetic-yelp-lead',
 eventId: 'warranty-question',
 sentAt: '2026-12-12T15:43:00Z',
 staffQuestion: 'Do the three tint films include a warranty?',
 contactId: 'customer-contact',
};
const phone = '+12025550123';
const fromPhone = '+12025550124';
const contactId = 'configured-staff-contact';
const contact = {id: contactId, locationId: LOCATION, phone, dnd: false};

function cache(t) {
 const sql = new DatabaseSync(':memory:');
 sql.exec('CREATE TABLE cache (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
 t.after(() => sql.close());
 return {
  prepare(query) {
   return {
    bind(...values) {
     const statement = sql.prepare(query);
     return {
      first: async () => statement.get(...values) || null,
      run: async () => ({meta: statement.run(...values)}),
     };
    },
   };
  },
  records: () => sql.prepare('SELECT value FROM cache').all().map(row => JSON.parse(row.value)),
 };
}

test('a confirmed reply calls HighLevel once and uses only the configured staff recipient', async t => {
 const db = cache(t);
 const posts = [];
 const options = {db, job, phone, contactId, fromPhone, api: async (path, method, body) => {
  if (!method) {
   assert.equal(path, '/contacts/' + contactId);
   return {contact};
  }
  posts.push({path, method, body});
  return {messageId: 'sms-1'};
 }};
 const results = await Promise.all([sendStaffSms(options), sendStaffSms(options)]);
 const conversationUrl = `https://biz.yelp.com/leads_center/${BUSINESS}/leads/${job.leadId}`;
 assert.deepEqual(results.map(item => item.status).sort(), ['accepted', 'duplicate']);
 assert.deepEqual(posts, [{path: '/conversations/messages', method: 'POST', body: {
  type: 'SMS', contactId, toNumber: phone, fromNumber: fromPhone, status: 'pending',
  message: `Lux Yelp: Please check and reply. ${job.staffQuestion}\n${conversationUrl}`,
 }}]);
 const [{at, ...receipt}] = db.records();
 assert.ok(Number.isFinite(Date.parse(at)));
 assert.deepEqual(receipt, {status: 'accepted', leadId: job.leadId, message: posts[0].body.message, messageId: 'sms-1'});
});

test('only a bounded question and trusted Yelp link are included in the text', async t => {
 const db = cache(t);
 let message;
 await sendStaffSms({
  db, phone, contactId,
  job: {...job, staffQuestion: 'Warranty coverage? Contact customer@example.com or 202-555-0142. See https://example.com/customer. ' + 'x'.repeat(350)},
  api: async (_path, method, body) => {
   if (!method) return {contact};
   message = body.message;
   return {messageId: 'sms-2'};
  },
 });
 assert.match(message, /Warranty coverage\?/);
 assert.doesNotMatch(message, /customer@example\.com|202-555-0142|example\.com|x{211}/);
 assert.ok(message.endsWith(`\nhttps://biz.yelp.com/leads_center/${BUSINESS}/leads/${job.leadId}`));
});

test('unfinished and owned-test replies and missing configuration never call HighLevel', async t => {
 const db = cache(t);
 const base = {db, job, phone, contactId, api: () => assert.fail('HighLevel should not be called.')};
 for (const override of [{phase: 'ready'}, {leadId: DUMMY}, {leadId: '../lead'}, {staffQuestion: ' '}, {eventId: ''}]) {
  assert.equal((await sendStaffSms({...base, job: {...job, ...override}})).status, 'ignored');
 }
 for (const override of [{contactId: undefined}, {contactId: '../contact'}, {phone: '2025550123'}, {fromPhone: phone}, {fromPhone: '2025550124'}]) {
  assert.equal((await sendStaffSms({...base, ...override})).status, 'not-configured');
 }
 assert.deepEqual(db.records(), []);
});

test('a recipient outside the configured contact or with Do Not Disturb receives no SMS', async t => {
 const db = cache(t);
 for (const [status, override] of [
  ['recipient-mismatch', {id: 'different-contact'}],
  ['recipient-mismatch', {locationId: 'different-location'}],
  ['recipient-mismatch', {phone: '+12025550124'}],
  ['recipient-do-not-disturb', {dnd: true}],
  ['recipient-do-not-disturb', {dndSettings: {SMS: {status: 'permanent'}}}],
 ]) {
  const result = await sendStaffSms({
   db, job, phone, contactId, api: async (_path, method) => {
    assert.equal(method, undefined);
    return {contact: {...contact, ...override}};
   },
  });
  assert.equal(result.status, status);
 }
 assert.deepEqual(db.records(), []);
});

test('provider failure and missing receipts are recorded without a second send', async t => {
 const db = cache(t);
 for (const [status, httpStatus] of [['failed', 403], ['uncertain', 503], ['uncertain', null]]) {
  let posts = 0;
  const options = {db, phone, contactId, job: {...job, eventId: `response-${httpStatus}`}, api: async (_path, method) => {
   if (!method) return {contact};
   posts += 1;
   if (httpStatus) throw Object.assign(Error('Untrusted provider message'), {status: httpStatus});
   return {};
  }};
  assert.equal((await sendStaffSms(options)).status, status);
  assert.equal((await sendStaffSms(options)).status, 'duplicate');
  assert.equal(posts, 1);
 }
 assert.deepEqual(db.records().map(({status, httpStatus}) => ({status, httpStatus})), [
  {status: 'failed', httpStatus: 403},
  {status: 'uncertain', httpStatus: 503},
  {status: 'uncertain', httpStatus: undefined},
 ]);
});
