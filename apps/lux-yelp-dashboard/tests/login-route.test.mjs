import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {registerHooks} from 'node:module';

const attempts = new Map();
let failDatabase = false;
const sessions = [];
globalThis.__luxLoginEnv = {
 LOGIN_USERNAME: 'shop-login',
 LOGIN_PASSWORD_HASH: '',
 LOGIN_SALT: 'login-test-salt',
 DB: {
  prepare(sql) {
   return {bind(...args) {
    return {
     async first() {
      if (failDatabase) throw Error('D1_ERROR: no such table: login_attempts; password=super-secret-pass; lux_session=abc123');
      if (!sql.includes('login_attempts')) throw Error('unexpected query');
      const next = String(Number(attempts.get(args[0]) || 0) + 1);
      attempts.set(args[0], next);
      return {value: next};
     },
    };
   }};
  },
  async batch() { sessions.push(true); },
 },
};

registerHooks({
 resolve(specifier, context, nextResolve) {
  if (specifier === 'cloudflare:workers') return {url: 'data:text/javascript,export const env = globalThis.__luxLoginEnv;', shortCircuit: true};
  return nextResolve(specifier, context);
 },
});

const {login, hashPassword} = await import('../lib/password-auth.ts');
globalThis.__luxLoginEnv.LOGIN_PASSWORD_HASH = await hashPassword('super-secret-pass', 'login-test-salt');

const origin = 'https://lux-yelp-dashboard.aniketmaj21.workers.dev';
function request(body, ip = '203.0.113.10') {
 return new Request(origin + '/api/login', {
  method: 'POST',
  headers: {'Content-Type': 'application/json', Origin: origin, 'cf-connecting-ip': ip},
  body: JSON.stringify(body),
 });
}

test('login route awaits the handler and the page accepts a non-JSON error', () => {
 const route = fs.readFileSync(new URL('../app/api/[action]/route.ts', import.meta.url), 'utf8');
 const page = fs.readFileSync(new URL('../app/login/route.ts', import.meta.url), 'utf8');
 const draft = fs.readFileSync(new URL('../lib/agent-draft-run.mjs', import.meta.url), 'utf8');
 assert.match(route, /if\(req\.method==='POST'&&route==='login'\)return await login\(req\);/);
 assert.match(page, /await r\.text\(\)/);
 assert.match(page, /JSON\.parse\(text\)/);
 assert.doesNotMatch(page, /await r\.json\(\)/);
 assert.match(page, /Sign-in failed \('/);
 assert.doesNotMatch(draft, /readFileSync/);
 assert.match(draft, /pricing\.json/);
});

test('successful login, wrong credentials, rate limit, and a database failure', async () => {
 const logs = [];
 const original = console.error;
 console.error = (...args) => logs.push(args.map(String).join(' '));
 try {
  const wrong = await login(request({username: 'shop-login', password: 'incorrect'}));
  assert.equal(wrong.status, 401);
  const wrongBody = await wrong.json();
  assert.equal(wrongBody.error, 'Invalid username or password');
  assert.match(wrongBody.requestId, /^[0-9a-f-]{36}$/);
  assert.equal(wrong.headers.get('set-cookie'), null);

  const good = await login(request({username: 'shop-login', password: 'super-secret-pass'}));
  assert.equal(good.status, 200);
  assert.equal((await good.json()).ok, true);
  assert.match(good.headers.get('set-cookie'), /HttpOnly/);
  assert.match(good.headers.get('set-cookie'), /SameSite=Strict/);
  assert.equal(sessions.length, 1);

  attempts.clear();
  const counted = await login(request({username: 'shop-login', password: 'incorrect'}, '198.51.100.20'));
  assert.equal(counted.status, 401);
  for (const key of attempts.keys()) attempts.set(key, '10');
  const blocked = await login(request({username: 'shop-login', password: 'incorrect'}, '198.51.100.20'));
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get('retry-after'), '900');
  assert.equal((await blocked.json()).error, 'Too many attempts. Try again in 15 minutes.');

  failDatabase = true;
  const broken = await login(request({username: 'shop-login', password: 'super-secret-pass'}, '198.51.100.8'));
  assert.equal(broken.status, 500);
  const body = await broken.json();
  assert.equal(body.error, 'Sign-in failed. Please try again.');
  assert.match(body.requestId, /^[0-9a-f-]{36}$/);
  assert.equal(broken.headers.get('content-type')?.includes('application/json'), true);
  const logged = logs.join('\n');
  assert.match(logged, /D1_ERROR/);
  assert.match(logged, new RegExp(body.requestId));
  assert.doesNotMatch(logged, /super-secret-pass/);
  assert.doesNotMatch(logged, /lux_session=abc123/);
  assert.match(logged, /password=\[redacted\]/);
  assert.match(logged, /lux_session=\[redacted\]/);
 } finally {
  console.error = original;
  failDatabase = false;
 }
});
