import {createServer} from 'node:http';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createInterface} from 'node:readline/promises';
import {fileURLToPath} from 'node:url';
import {createHash, randomBytes} from 'node:crypto';
import {googleAdsCurrency} from '../lib/google-ads.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const dashboard = 'https://lux-yelp-dashboard.aniketmaj21.workers.dev/ads/google';
const checkOnly = process.argv[2] === '--check';
const setup = process.argv[2] === '--dashboard';
const copyToken = process.argv[2] === '--copy-refresh-token';
const [clientFile, id] = process.argv.slice(checkOnly || setup || copyToken ? 3 : 2);
const secretsFile = clientFile || `${process.env.HOME}/Desktop/google-ads-client.json`;
const normalize = input => input.replace(/[-\s]/g, '');
const valid = value => /^\d{10}$/.test(value);

function page(title, content) {
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <title>${title} · Lux Garage</title><style>
 *{box-sizing:border-box}body{margin:0;background:#f2f5f3;color:#24332b;font:16px/1.5 system-ui,sans-serif}
 main{max-width:450px;margin:10vh auto;padding:26px;background:white;border:1px solid #d8e2dc;border-radius:14px}
 small{font-weight:700;letter-spacing:1.5px;color:#216b52}h1{font-size:24px;margin:12px 0}p{color:#52695b}
 label{font-weight:600}input,button{display:block;width:100%;padding:12px;border:1px solid #b5c7bb;border-radius:8px;font:inherit;margin:6px 0 16px}
 button{background:#216b52;color:white;cursor:pointer;font-weight:600;margin-bottom:0}
 </style></head><body><main><small>LUX GARAGE</small><h1>${title}</h1>${content}</main></body></html>`;
}

function wrangler(action, input) {
 const cli = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
 // Let Wrangler renew an expired login interactively before the Google flow.
 // Only the list command (names only) gets the terminal. Secret values stay on a pipe.
 const interactive = setup && action === 'list';
 const result = spawnSync(process.execPath, [cli, 'secret', action, '--config', 'wrangler.jsonc', '--name', 'lux-yelp-dashboard'], {
  cwd: root, input, encoding: 'utf8', stdio: interactive ? 'inherit' : 'pipe',
  timeout: interactive ? 180000 : 90000, env: {...process.env, WRANGLER_SEND_METRICS:'false'},
 });
 // Never relay provider output that could include credentials.
 if (result.status !== 0) throw Error('Cloudflare could not ' + (action === 'list' ? 'access' : 'update') + ' the lux-yelp-dashboard Worker. Check your Wrangler login and Worker permissions.');
}

async function connect(installed, customerId, refreshToken) {
 const credentials = {
  GOOGLE_ADS_CUSTOMER_ID: customerId,
  GOOGLE_ADS_CLIENT_ID: installed.client_id,
  GOOGLE_ADS_CLIENT_SECRET: installed.client_secret,
  GOOGLE_ADS_REFRESH_TOKEN: refreshToken,
 };
 const currency = await googleAdsCurrency(credentials);
 if (checkOnly) {
  console.log('Google Ads connected. Account currency: ' + currency);
  return;
 }
 // Verify the existing Worker before sending any values. Setup already checked it before OAuth.
 if (!setup) wrangler('list');
 wrangler('bulk', JSON.stringify(credentials));
 console.log('Saved the Google Ads credentials to the lux-yelp-dashboard Worker.');
}

async function authorize(installed, customerId) {
 const state = randomBytes(32).toString('hex');
 const verifier = randomBytes(32).toString('base64url');
 const scope = 'https://www.googleapis.com/auth/adwords';
 await new Promise((resolve, reject) => {
  const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  let redirect;
  let submitted = !setup;
  let used = false;
  const server = createServer(async (req, res) => {
   res.setHeader('Cache-Control', 'no-store');
   res.setHeader('Referrer-Policy', 'same-origin');
   res.setHeader('Content-Type', 'text/html; charset=utf-8');
   res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
   if (req.headers.host !== new URL(redirect).host || !req.url?.startsWith('/') || req.url.startsWith('//') || used) {
    res.writeHead(400).end('Invalid request.');
    return;
   }
   try {
    const url = new URL(req.url, redirect);
    if (setup && url.pathname === '/connect/' + state && !submitted) {
     const form = '<p>Cloudflare access confirmed. Next, choose the Google account that manages Lux Garage ads. It can be different from your Cloudflare login.</p>' +
      '<form method="post"><label for="customer">Google Ads customer ID</label><input id="customer" name="customer" required inputmode="numeric" autocomplete="off" maxlength="16" placeholder="123-456-7890" autofocus><button>Continue with Google</button></form>';
     if (req.method === 'GET') return res.end(page('Connect Google Ads', form));
     if (req.method !== 'POST' || req.headers.origin !== redirect || !req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) {
      return res.writeHead(403).end('Request denied.');
     }
     let body = '';
     for await (const chunk of req) {
      body += chunk;
      if (body.length > 256) return res.writeHead(413).end('Invalid form.');
     }
     const value = normalize(new URLSearchParams(body).get('customer') || '');
     if (!valid(value)) return res.writeHead(400).end(page('Enter a 10-digit ID', form));
     if (submitted) return res.writeHead(409).end('Already submitted.');
     customerId = value;
     submitted = true;
     return res.writeHead(303, {Location:auth.href}).end();
    }
    if (!submitted || req.method !== 'GET' || url.pathname !== '/' || url.searchParams.get('state') !== state) {
     return res.writeHead(400).end('Invalid callback.');
    }
    used = true;
    clearTimeout(timeout);
    server.close();
    const code = url.searchParams.get('code');
    if (!code) throw Error('Google authorization was cancelled.');
    const response = await fetch('https://oauth2.googleapis.com/token', {
     method: 'POST', signal: AbortSignal.timeout(20000),
     body: new URLSearchParams({
      code, client_id: installed.client_id, client_secret: installed.client_secret,
      redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: verifier,
     }),
    });
    const token = await response.json();
    if (!response.ok || typeof token.refresh_token !== 'string' || !token.refresh_token ||
        (token.scope && !token.scope.split(/\s+/).includes(scope))) {
     throw Error('Google did not grant offline access. Approve the consent screen again.');
    }
    if (copyToken) {
     // Keep the token out of process arguments, browser content, logs and files.
     const copied = spawnSync('/usr/bin/pbcopy', [], {input: token.refresh_token, timeout: 5000});
     if (copied.status !== 0) throw Error('Could not copy the refresh token to the Mac clipboard.');
     res.end(page('Refresh token copied', '<p>Paste with ⌘V into the <strong>Value</strong> for <strong>GOOGLE_ADS_REFRESH_TOKEN</strong> in Cloudflare. Check <strong>Secret</strong>, then deploy.</p><p>After pasting, copy some ordinary text to replace the token on your clipboard.</p>'));
     resolve();
     return;
    }
    await connect(installed, customerId, token.refresh_token);
    if (checkOnly) res.end('Return to Terminal to see the result. You may close this window.');
    else res.writeHead(303, {Location:dashboard}).end();
    resolve();
   } catch (error) {
    clearTimeout(timeout);
    if (server.listening) server.close();
    const message = copyToken ? (error.message.startsWith('Could not copy') ? 'Your Mac could not copy the token. Try again.' :
     'No token was copied. Reopen the launcher, choose the Google Ads account and approve access.') :
     error.message.startsWith('Cloudflare could not') ? error.message :
     'Check that the selected Google account can access this customer ID, then try again.';
    res.writeHead(502).end(page('Connection failed', '<p>' + message + '</p>'));
    reject(error);
   }
  });
  const timeout = setTimeout(() => {
   server.close();
   reject(Error('Timed out waiting for Google approval.'));
  }, 300000);
  server.on('error', error => {
   clearTimeout(timeout);
   reject(error);
  });
  server.listen(copyToken ? 0 : 8080, '127.0.0.1', () => {
   redirect = 'http://127.0.0.1:' + server.address().port;
   auth.search = new URLSearchParams({
    client_id: installed.client_id, redirect_uri: redirect, response_type: 'code',
    scope, access_type: 'offline', prompt: 'select_account consent', state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
   });
   const url = setup ? redirect + '/connect/' + state : auth.href;
   if (checkOnly || spawnSync('open', [url]).status !== 0) console.log('Open this link to connect Google Ads:\n' + url);
  });
 });
}

async function main() {
 let input = id || process.env.GOOGLE_ADS_CUSTOMER_ID || '';
 if (checkOnly && !input) {
  const prompt = createInterface({input: process.stdin, output: process.stdout});
  try {
   input = await prompt.question('Lux Garage Google Ads customer ID (123-456-7890): ');
  } finally {
   prompt.close();
  }
 }
 const customerId = normalize(input);
 if (!setup && !copyToken && !valid(customerId)) throw Error('Enter the 10-digit Google Ads customer ID for Lux Garage.');
 let installed;
 try { installed = JSON.parse(readFileSync(secretsFile, 'utf8')).installed; } catch {
  throw Error('Could not read the Google Ads client file. Check ' + secretsFile);
 }
 if (!installed?.client_id || !installed?.client_secret) throw Error('Use a Google desktop OAuth client file.');
 if (copyToken) console.log('Choose the Google account that manages Lux Garage ads. Approval will copy the refresh token to your clipboard.');
 if (setup) {
  console.log('Checking Cloudflare access. If prompted, sign in to Cloudflare first. Google Ads setup will open next.');
  wrangler('list');
 }
 if (checkOnly && process.env.GOOGLE_ADS_REFRESH_TOKEN) return connect(installed, customerId, process.env.GOOGLE_ADS_REFRESH_TOKEN);
 await authorize(installed, customerId);
}

main().catch(error => {
 console.error(checkOnly ? 'Google Ads check failed.' : 'Google Ads setup failed.', error.message);
 process.exitCode = 1;
});
