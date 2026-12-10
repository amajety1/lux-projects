import {test} from 'node:test';
import assert from 'node:assert/strict';
import {amountFromMicros, googleAdsSpend, sumCostMicros} from '../lib/google-ads.mjs';

const env = {
 GOOGLE_ADS_CLIENT_ID: 'client',
 GOOGLE_ADS_CLIENT_SECRET: 'secret',
 GOOGLE_ADS_REFRESH_TOKEN: 'refresh',
 GOOGLE_ADS_CUSTOMER_ID: '123-456-7890',
};

function ok(body) {
 return {ok: true, status: 200, json: async () => body};
}

test('cost micros add up and round to cents', () => {
 assert.equal(sumCostMicros([{metrics: {costMicros: '2500000'}}, {metrics: {costMicros: '500000'}}]), 3000000n);
 assert.equal(amountFromMicros(3000000n), 3);
 assert.equal(amountFromMicros(0n), 0);
});

test('missing credentials stay unavailable and do not call Google', async () => {
 let called = false;
 const result = await googleAdsSpend({}, () => { called = true; });
 assert.deepEqual(result, {available: false, reason: 'not-configured'});
 assert.equal(called, false);
});

test('a missing customer ID cannot fall back to a different account', async () => {
 const result = await googleAdsSpend({...env, GOOGLE_ADS_CUSTOMER_ID: undefined}, () => {
  assert.fail('Google should not be called without an account');
 });
 assert.deepEqual(result, {available: false, reason: 'not-configured'});
});

test('spend is the last 30 days of Lux Garage campaign cost', async () => {
 const urls = [];
 const result = await googleAdsSpend(env, async (url, init) => {
  urls.push(String(url));
  if (String(url).includes('oauth2.googleapis.com')) {
   const body = String(init.body);
   assert.match(body, /refresh_token=refresh/);
   return ok({access_token: 'ya29.test'});
  }
  const query = JSON.parse(init.body).query;
  assert.equal(init.headers.Authorization, 'Bearer ya29.test');
  if (query.includes('currency_code')) return ok({results: [{customer: {currencyCode: 'USD'}}]});
  assert.match(query, /LAST_30_DAYS/);
  return ok({results: [{metrics: {costMicros: '2500000'}}, {metrics: {costMicros: '500000'}}]});
 });
 assert.equal(result.available, true);
 assert.equal(result.amount, 3);
 assert.equal(result.currency, 'USD');
 assert.equal(result.customerId, '1234567890');
 assert.ok(urls.some(url => url.includes('/v26/customers/1234567890/googleAds:search')));
 assert.equal(JSON.stringify(result).includes('ya29'), false);
 assert.equal(JSON.stringify(result).includes('refresh'), false);
});

test('a missing account currency makes spend unavailable', async () => {
 const result = await googleAdsSpend(env, async (url) => {
  if (String(url).includes('oauth2')) return ok({access_token: 'ya29.test'});
  return ok({results: []});
 });
 assert.equal(result.available, false);
});

test('an empty campaign list after a currency read is zero dollars', async () => {
 const result = await googleAdsSpend(env, async (url, init) => {
  if (String(url).includes('oauth2')) return ok({access_token: 'ya29.test'});
  if (JSON.parse(init.body).query.includes('currency_code')) return ok({results: [{customer: {currencyCode: 'USD'}}]});
  return ok({results: []});
 });
 assert.deepEqual(result, {available: true, amount: 0, currency: 'USD', window: 'LAST_30_DAYS', customerId: '1234567890'});
});

test('a Google error is unavailable rather than zero', async () => {
 const result = await googleAdsSpend(env, async (url) => {
  if (String(url).includes('oauth2')) return ok({access_token: 'ya29.test'});
  return {ok: false, status: 403, json: async () => ({error: {message: 'secret-detail'}})};
 });
 assert.deepEqual(result, {available: false, reason: 'request-failed'});
 assert.equal(JSON.stringify(result).includes('secret-detail'), false);
});
