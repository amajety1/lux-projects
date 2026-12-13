import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {sendStaffSms} from '../lib/staff-sms.mjs';
import {BUSINESS, DUMMY} from '../lib/yelp-reply-policy.mjs';

const job = {
 phase: 'sent',
 leadId: 'synthetic-yelp-lead',
 eventId: 'warranty-question',
 sentAt: '2026-12-12T15:43:00Z',
 staffQuestion: 'Do the three tint films include a warranty?',
};
const hook = 'https://hooks.zapier.com/hooks/catch/123456/fakehook/';
const phone = '+12025550123';

function cache(t) {
 const sql = new DatabaseSync(':memory:');
 sql.exec('CREATE TABLE cache (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
 t.after(() => sql.close());
 return {
  prepare(query) {
   return {
    bind(...values) {
     return {run: async () => ({meta: sql.prepare(query).run(...values)})};
    },
   };
  },
  records: () => sql.prepare('SELECT value FROM cache').all().map(row => JSON.parse(row.value)),
 };
}

test('a confirmed reply dispatches one staff SMS request across duplicate receipts', async t => {
 const db = cache(t);
 const calls = [];
 const options = {db, job, hook, phone, transport: async (url, options) => {
  calls.push({url, method: options.method, payload: JSON.parse(options.body)});
  return new Response(null, {status: 202});
 }};
 const results = await Promise.all([sendStaffSms(options), sendStaffSms(options)]);
 const result = results.find(item => item.status === 'accepted');
 const conversationUrl = `https://biz.yelp.com/leads_center/${BUSINESS}/leads/${job.leadId}`;
 assert.deepEqual(results.map(item => item.status).sort(), ['accepted', 'duplicate']);
 assert.deepEqual(calls, [{url: hook, method: 'POST', payload: {
  alertId: result.alertId,
  to: phone,
  message: `Lux Yelp: ${job.staffQuestion}\n${conversationUrl}`,
  conversationUrl,
 }}]);
 assert.deepEqual(db.records(), [{status: 'accepted', at: job.sentAt}]);
});

test('only a bounded question and trusted Yelp link are included in the text', async t => {
 const db = cache(t);
 let message;
 await sendStaffSms({
  db, hook, phone,
  job: {...job, staffQuestion: 'Warranty coverage? Contact customer@example.com or 202-555-0142. See https://example.com/customer. ' + 'x'.repeat(350)},
  transport: async (_url, options) => {
   message = JSON.parse(options.body).message;
   return new Response(null, {status: 200});
  },
 });
 assert.match(message, /Warranty coverage\?/);
 assert.doesNotMatch(message, /customer@example\.com|202-555-0142|example\.com|x{211}/);
 assert.ok(message.length <= 153);
 assert.ok(message.endsWith(`\nhttps://biz.yelp.com/leads_center/${BUSINESS}/leads/${job.leadId}`));
});

test('unfinished and owned-test replies and missing or invalid connection data never claim or send', async t => {
 const db = cache(t);
 const base = {db, job, hook, phone, transport: () => assert.fail('Staff SMS should not be attempted.')};
 for (const override of [{phase: 'ready'}, {leadId: DUMMY}, {leadId: '../lead'}, {staffQuestion: ' '}, {eventId: ''}]) {
  assert.equal((await sendStaffSms({...base, job: {...job, ...override}})).status, 'ignored');
 }
 for (const override of [{hook: undefined}, {hook: hook.replace('https:', 'http:')}, {hook: hook.replace('hooks.zapier.com', 'hooks.zapier.com.example.net')}, {phone: '2025550123'}]) {
  assert.equal((await sendStaffSms({...base, ...override})).status, 'not-configured');
 }
 assert.deepEqual(db.records(), []);
});

test('a rejection or uncertain request is recorded without retrying or keeping private text', async t => {
 const db = cache(t);
 for (const [status, http] of [['failed', 403], ['uncertain', 503], ['uncertain', null]]) {
  let calls = 0;
  const options = {db, hook, phone, job: {...job, eventId: `response-${http}`}, transport: async () => {
   calls += 1;
   if (http == null) throw Error(`Timeout for ${phone}`);
   return new Response('Untrusted provider message', {status: http});
  }};
  assert.equal((await sendStaffSms(options)).status, status);
  assert.equal((await sendStaffSms(options)).status, 'duplicate');
  assert.equal(calls, 1);
 }
 assert.deepEqual(db.records(), [
  {status: 'failed', at: job.sentAt},
  {status: 'uncertain', at: job.sentAt},
  {status: 'uncertain', at: job.sentAt},
 ]);
});
