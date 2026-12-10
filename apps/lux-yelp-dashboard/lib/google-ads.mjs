const VERSION = 'v26';
const SCOPE = 'https://googleads.googleapis.com';

export function googleAdsConfig(env = {}) {
 const clientId = env.GOOGLE_ADS_CLIENT_ID || '';
 const clientSecret = env.GOOGLE_ADS_CLIENT_SECRET || '';
 const refreshToken = env.GOOGLE_ADS_REFRESH_TOKEN || '';
 const customerId = String(env.GOOGLE_ADS_CUSTOMER_ID || '').trim().replace(/-/g, '');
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
  throw Error('Google Ads token was not issued');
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
   throw Error('Google Ads search failed');
  }
  rows.push(...(payload?.results || []));
  pageToken = payload?.nextPageToken || '';
  if (!pageToken) return rows;
 }
 throw Error('Google Ads search did not finish');
}

export async function googleAdsSpend(env, fetchImpl = fetch) {
 const config = googleAdsConfig(env);
 if (!config) return {available: false, reason: 'not-configured'};
 try {
  const token = await accessToken(config, fetchImpl);
  const account = await search(config, token, 'SELECT customer.currency_code FROM customer', fetchImpl);
  const currency = account[0]?.customer?.currencyCode || account[0]?.customer?.currency_code || '';
  if (!/^[A-Z]{3}$/.test(currency)) return {available: false, reason: 'request-failed'};
  const campaigns = await search(config, token, 'SELECT campaign.id, metrics.cost_micros FROM campaign WHERE segments.date DURING LAST_30_DAYS', fetchImpl);
  return {
   available: true,
   amount: amountFromMicros(sumCostMicros(campaigns)),
   currency,
   window: 'LAST_30_DAYS',
   customerId: config.customerId,
  };
 } catch {
  return {available: false, reason: 'request-failed'};
 }
}
