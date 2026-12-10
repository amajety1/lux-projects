import {test} from 'node:test';
import assert from 'node:assert/strict';
import {amountFromMicros, googleAdsCurrency, googleAdsSpend, sumCostMicros} from '../lib/google-ads.mjs';

const env = {
 GOOGLE_ADS_CLIENT_ID: 'client',
 GOOGLE_ADS_CLIENT_SECRET: 'secret',
 GOOGLE_ADS_REFRESH_TOKEN: 'refresh',
 GOOGLE_ADS_CUSTOMER_ID: '123-456-7890',
};

function ok(body) {
 return {ok: true, status: 200, json: async () => body};
}

test('the connection check refreshes the token and reads only the selected account currency', async () => {
 const calls = [];
 const currency = await googleAdsCurrency(env, async (url, init) => {
  calls.push(url);
  if (url === 'https://oauth2.googleapis.com/token') {
   assert.equal(init.body.get('refresh_token'), 'refresh');
   return ok({access_token: 'test-token'});
  }
  assert.equal(init.headers.Authorization, 'Bearer test-token');
  assert.deepEqual(JSON.parse(init.body), {query: 'SELECT customer.currency_code FROM customer'});
  return ok({results: [{customer: {currencyCode: 'CAD'}}]});
 });
 assert.equal(currency, 'CAD');
 assert.deepEqual(calls, [
  'https://oauth2.googleapis.com/token',
  'https://googleads.googleapis.com/v26/customers/1234567890/googleAds:search',
 ]);
});

test('the connection check reports an access error without printing the Google response', async () => {
 const failure = {errorCode: {authorizationError: 'USER_PERMISSION_DENIED'}, message: 'private details'};
 await assert.rejects(googleAdsCurrency(env, async url => {
  if (url.includes('oauth2')) return ok({access_token: 'test-token'});
  return {ok: false, status: 403, json: async () => ({error: {details: [{errors: [failure]}]}})};
 }), {message: 'Google Ads search failed (HTTP 403 USER_PERMISSION_DENIED)'});
});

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

test('a failed spend request keeps the verified currency and no credentials', async () => {
 const result = await googleAdsSpend(env, async (url, init) => {
  if (url.includes('oauth2')) return ok({access_token: 'private-token'});
  if (JSON.parse(init.body).query.includes('currency_code')) return ok({results:[{customer:{currencyCode:'USD'}}]});
  return {ok:false, status:500, json:async()=>({error:{message:'private-message'}})};
 });
 assert.deepEqual(result, {available:false, reason:'spend-unavailable', currency:'USD'});
});

test('an invalid grant and a denied account require different fixes', async () => {
 const result = await googleAdsSpend(env, async () => ({
  ok:false, status:400, json:async()=>({error:'invalid_grant',error_description:'private-message'}),
 }));
 assert.deepEqual(result, {available:false, reason:'authorization-failed'});
 const denied = await googleAdsSpend(env, async url => {
  if (url.includes('oauth2')) return ok({access_token:'private-token'});
  const failure = {errorCode:{authorizationError:'USER_PERMISSION_DENIED'}};
  return {ok:false, status:403, json:async()=>({error:{details:[{errors:[failure]}]}})};
 });
 assert.deepEqual(denied, {available:false,reason:'account-denied'});
});
