import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('the ads route checks login and serves the generated dashboard page', () => {
 const route = fs.readFileSync(new URL('../app/ads/route.ts', import.meta.url), 'utf8');
 const page = fs.readFileSync(new URL('../lib/ads.html', import.meta.url), 'utf8');
 assert.match(route, /if\(!await getUser\(req\)\)return new Response\(null,\{status:302/);
 assert.match(route, /from '\.\.\/\.\.\/lib\/ads-html'/);
 assert.equal(fs.readFileSync(new URL('../lib/ads-html.ts', import.meta.url), 'utf8'), 'export default ' + JSON.stringify(page) + ';\n');
 assert.match(page, /Ads manager/);
});
