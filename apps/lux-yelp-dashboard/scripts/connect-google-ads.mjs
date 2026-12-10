import {createServer} from 'node:http';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const secretsFile = process.argv[2] || `${process.env.HOME}/Desktop/google-ads-client.json`;
const customerId = (process.argv[3] || process.env.GOOGLE_ADS_CUSTOMER_ID || '').trim().replace(/-/g, '');
if (!/^\d{10}$/.test(customerId)) {
 throw Error('Set GOOGLE_ADS_CUSTOMER_ID or run node scripts/connect-google-ads.mjs <client.json> <customer-id> with the 10-digit Google Ads customer ID.');
}
const redirect = 'http://127.0.0.1:8080';
const installed = JSON.parse(readFileSync(secretsFile, 'utf8')).installed;
if (!installed?.client_id || !installed?.client_secret) throw Error('The OAuth client file is missing a desktop client id.');

const state = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('hex');
const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
auth.searchParams.set('client_id', installed.client_id);
auth.searchParams.set('redirect_uri', redirect);
auth.searchParams.set('response_type', 'code');
auth.searchParams.set('scope', 'https://www.googleapis.com/auth/adwords');
auth.searchParams.set('access_type', 'offline');
auth.searchParams.set('prompt', 'consent');
auth.searchParams.set('state', state);

const code = await new Promise((resolve, reject) => {
 const server = createServer((req, res) => {
  const url = new URL(req.url || '/', redirect);
  res.end('The authentication flow has completed. You may close this window.');
  server.close();
  if (url.searchParams.get('state') !== state || !url.searchParams.get('code')) reject(Error('Google did not return an authorization code.'));
  else resolve(url.searchParams.get('code'));
 });
 server.listen(8080, '127.0.0.1', () => {
  console.log('Approve access in the browser with the Google account that manages Lux Garage ads.');
  spawnSync('open', [auth.href]);
 });
 server.on('error', reject);
 setTimeout(() => reject(Error('Timed out waiting for Google approval.')), 180000);
});

const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
 method: 'POST',
 headers: {'Content-Type': 'application/x-www-form-urlencoded'},
 body: new URLSearchParams({
  code,
  client_id: installed.client_id,
  client_secret: installed.client_secret,
  redirect_uri: redirect,
  grant_type: 'authorization_code',
 }),
});
const token = await tokenResponse.json();
if (!tokenResponse.ok || !token.refresh_token) throw Error('Google did not return a refresh token. Approve the consent screen again.');

const wrangler = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
for (const [name, value] of [
 ['GOOGLE_ADS_CUSTOMER_ID', customerId],
 ['GOOGLE_ADS_CLIENT_ID', installed.client_id],
 ['GOOGLE_ADS_CLIENT_SECRET', installed.client_secret],
 ['GOOGLE_ADS_REFRESH_TOKEN', token.refresh_token],
]) {
 const result = spawnSync(process.execPath, [wrangler, 'secret', 'put', name], {cwd: root, input: value, encoding: 'utf8'});
 const output = `${result.stdout || ''}\n${result.stderr || ''}`.replaceAll(value, '[redacted]');
 if (output.trim()) console.log(output.trim());
 if (result.status !== 0) process.exit(result.status || 1);
}
console.log('Saved the Google Ads customer ID, client and refresh token on the lux-yelp-dashboard worker.');
