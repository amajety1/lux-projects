const VERSION = 'v26';
const SCOPE = 'https://googleads.googleapis.com';

export function googleAdsConfig(env = {}) {
 const clientId = (env.GOOGLE_ADS_CLIENT_ID || '').trim();
 const clientSecret = (env.GOOGLE_ADS_CLIENT_SECRET || '').trim();
 const refreshToken = (env.GOOGLE_ADS_REFRESH_TOKEN || '').trim();
 const customerId = String(env.GOOGLE_ADS_CUSTOMER_ID || '').replace(/[-\s]/g, '');
 if (!clientId || !clientSecret || !refreshToken || !/^\d{10}$/.test(customerId)) return null;
 return {clientId, clientSecret, refreshToken, customerId};
}

export function sumCostMicros(rows) {
 let micros = 0n;
 for (const row of rows || []) {
  const raw = row?.metrics?.costMicros ?? row?.metrics?.cost_micros;
  if (raw == null || raw === '') continue;
  if (!/^\d+$/.test(String(raw))) throw Error('Unexpected Google Ads cost');
  micros += BigInt(raw);
 }
 return micros;
}

export function amountFromMicros(micros) {
 const cents = (micros + 5000n) / 10000n;
 return Number(cents) / 100;
}

async function readJson(response) {
 try { return await response.json(); } catch { return null; }
}

async function accessToken(config, fetchImpl) {
 const body = new URLSearchParams({
  client_id: config.clientId,
  client_secret: config.clientSecret,
  refresh_token: config.refreshToken,
  grant_type: 'refresh_token',
 });
 const response = await fetchImpl('https://oauth2.googleapis.com/token', {
  method: 'POST',
  headers: {'Content-Type': 'application/x-www-form-urlencoded'},
  body,
  signal: AbortSignal.timeout(15000),
 });
 const payload = await readJson(response);
 if (!response.ok || !payload?.access_token) {
  console.error(JSON.stringify({scope: 'google-ads', step: 'token', status: response.status}));
  const error = Error('Google Ads token was not issued');
  if (['invalid_grant', 'invalid_client', 'unauthorized_client'].includes(payload?.error)) error.reason = 'authorization-failed';
  throw error;
 }
 return payload.access_token;
}

async function search(config, token, query, fetchImpl) {
 const rows = [];
 let pageToken = '';
 for (let page = 0; page < 20; page++) {
  const response = await fetchImpl(`${SCOPE}/${VERSION}/customers/${config.customerId}/googleAds:search`, {
   method: 'POST',
   headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
   body: JSON.stringify({query, ...(pageToken ? {pageToken} : {})}),
   signal: AbortSignal.timeout(20000),
  });
  const payload = await readJson(response);
  if (!response.ok) {
   console.error(JSON.stringify({scope: 'google-ads', step: 'search', status: response.status}));
   // Only include Google's enum in CLI diagnostics, never the response body.
   const details = payload?.error?.details;
   const failure = Array.isArray(details) && details.find(detail => detail?.errors?.[0]?.errorCode);
   const code = Object.values(failure?.errors?.[0]?.errorCode || {})[0] || payload?.error?.status;
   const suffix = typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,90}$/.test(code) ? ' ' + code : '';
   const error = Error(`Google Ads search failed (HTTP ${response.status}${suffix})`);
   if (code === 'USER_PERMISSION_DENIED' || code === 'CUSTOMER_NOT_FOUND') error.reason = 'account-denied';
   throw error;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.error ||
      (payload.results !== undefined && !Array.isArray(payload.results))) throw Error('Invalid Google Ads response');
  rows.push(...(payload?.results || []));
  pageToken = payload?.nextPageToken || '';
  if (!pageToken) return rows;
 }
 throw Error('Google Ads search did not finish');
}

async function readAccount(config, fetchImpl) {
 const token = await accessToken(config, fetchImpl);
 const account = await search(config, token, 'SELECT customer.currency_code FROM customer', fetchImpl);
 const currency = account[0]?.customer?.currencyCode || account[0]?.customer?.currency_code || '';
 if (!/^[A-Z]{3}$/.test(currency)) throw Error('Google Ads did not return an account currency.');
 return {token, currency};
}

export async function googleAdsCurrency(env, fetchImpl = fetch) {
 const config = googleAdsConfig(env);
 if (!config) throw Error('Google Ads credentials or customer ID missing or invalid.');
 const {currency} = await readAccount(config, fetchImpl);
 return currency;
}

export async function googleAdsSpend(env, fetchImpl = fetch) {
 const config = googleAdsConfig(env);
 if (!config) return {available: false, reason: 'not-configured'};
 let account;
 try {
  account = await readAccount(config, fetchImpl);
 } catch (error) {
  const reason = ['authorization-failed', 'account-denied'].includes(error?.reason) ? error.reason : 'request-failed';
  return {available: false, reason};
 }
 // A failed campaign report does not invalidate a successful account read.
 const {token, currency} = account;
 try {
  const campaigns = await search(config, token, 'SELECT campaign.id, metrics.cost_micros FROM campaign WHERE segments.date DURING LAST_30_DAYS', fetchImpl);
  return {
   available: true,
   amount: amountFromMicros(sumCostMicros(campaigns)),
   currency,
   window: 'LAST_30_DAYS',
   customerId: config.customerId,
  };
 } catch {
  return {available: false, reason: 'spend-unavailable', currency};
 }
}
