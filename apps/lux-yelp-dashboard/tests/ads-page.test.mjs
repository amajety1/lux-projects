import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const page = fs.readFileSync(new URL('../lib/ads.html', import.meta.url), 'utf8');
const script = page.split('<script>')[1].split('</script>')[0];
const routes = ['../app/ads/route.ts', '../app/ads/google/route.ts', '../app/ads/meta/route.ts', '../app/ads/yelp/route.ts'];

test('ads routes share the login-gated page module', () => {
 const handler = fs.readFileSync(new URL('../lib/ads-page.ts', import.meta.url), 'utf8');
 assert.match(handler, /if\(!await getUser\(req\)\)return new Response\(null,\{status:302/);
 assert.match(handler, /from '\.\/ads-html'/);
 assert.equal(fs.readFileSync(new URL('../lib/ads-html.ts', import.meta.url), 'utf8'), 'export default ' + JSON.stringify(page) + ';\n');
 for (const file of routes) {
  const src = fs.readFileSync(new URL(file, import.meta.url), 'utf8');
  assert.match(src, /export \{adsPage as GET\} from '/);
  assert.match(src, /lib\/ads-page/);
 }
});

test('the overview lists Google, Meta, then Yelp and never treats missing data as zero', () => {
 assert.match(page, /href="\/ads\/google"[\s\S]*href="\/ads\/meta"[\s\S]*href="\/ads\/yelp"/);
 assert.match(page, /<h2>Google Ads<\/h2>/);
 assert.match(page, /<h2>Meta Ads<\/h2>/);
 assert.match(page, /<h2>Yelp Ads<\/h2>/);
 const funnel = page.split('class="funnel"')[1].split('</ol>')[0];
 assert.match(funnel, /Ad spend/);
 assert.match(funnel, /Inquiries/);
 assert.match(funnel, /Confirmed service bookings/);
 assert.match(funnel, /Paid jobs/);
 assert.equal([...funnel.matchAll(/<strong[^>]*>—<\/strong>/g)].length, 4);
 assert.doesNotMatch(funnel, />0</);
 assert.match(page, /href="\/ads">Ads overview/);
 assert.match(page, /\/api\/ads-report/);
 assert.match(page, /Google Ads · last 30 days/);
 assert.match(page, /@media\(max-width:720px\)/);
});

function render(pathname) {
 const nodes = new Map();
 const element = (id, extra = {}) => {
  const node = {id, hidden: false, textContent: '', onclick: null, ...extra};
  nodes.set('#' + id, node);
  return node;
 };
 const overview = element('overview');
 const channel = element('channel', {hidden: true});
 const pageTitle = element('pageTitle', {textContent: 'Ads tracking'});
 const heading = element('channelHeading');
 const blurb = element('channelBlurb');
 const error = element('error');
 element('logout');
 const document = {
  title: 'Ads tracking · Lux Garage',
  querySelector(sel) { return nodes.get(sel.startsWith('#') ? sel : '#' + sel) || null; },
 };
 const context = {document, location: {pathname, search: ''}};
 vm.createContext(context);
 vm.runInContext(script, context);
 return {document, pageTitle, heading, overview, channel, blurb};
}

test('channel routes show a heading and return to the overview', () => {
 for (const [path, title] of [['/ads/google', 'Google Ads'], ['/ads/meta', 'Meta Ads'], ['/ads/yelp', 'Yelp Ads']]) {
  const view = render(path);
  assert.equal(view.pageTitle.textContent, title);
  assert.equal(view.heading.textContent, title);
  assert.equal(view.document.title, title + ' · Lux Garage');
  assert.equal(view.overview.hidden, true);
  assert.equal(view.channel.hidden, false);
 }
 const home = render('/ads');
 assert.equal(home.pageTitle.textContent, 'Ads tracking');
 assert.equal(home.overview.hidden, false);
 assert.equal(home.channel.hidden, true);
});
