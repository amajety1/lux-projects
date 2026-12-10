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

function render(pathname, fetch) {
 const nodes = new Map();
 const element = (id, extra = {}) => {
  const node = {id, hidden: false, textContent: '', onclick: null, dataset: {}, setAttribute(key, value){this[key]=value}, ...extra};
  nodes.set('#' + id, node);
  return node;
 };
 const overview = element('overview');
 const channel = element('channel', {hidden: true});
 const pageTitle = element('pageTitle', {textContent: 'Ads tracking'});
 const heading = element('channelHeading');
 const blurb = element('channelBlurb');
 element('error');
 for (const id of ['adSpend','spendNote','googleSummary','channelPending','googleStatus','accountCurrency','channelSpend','googleNote','refreshGoogle']) element(id);
 element('googleAccount', {hidden: true});
 element('logout');
 const document = {
  title: 'Ads tracking · Lux Garage',
  querySelector(sel) { return nodes.get(sel.startsWith('#') ? sel : '#' + sel) || null; },
 };
 const context = {document, location: {pathname, search: ''}, fetch};
 vm.createContext(context);
 vm.runInContext(script, context);
 return {document, pageTitle, heading, overview, channel, blurb, get: document.querySelector};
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

test('the Google page shows live currency, can refresh, and preserves currency if spend fails', async () => {
 const reports = [
  {available:false,reason:'not-configured'},
  {available:true,currency:'USD',amount:0},
  {available:false,reason:'spend-unavailable',currency:'CAD'},
  {available:false,reason:'authorization-failed'},
 ];
 const view=render('/ads/google', async (path, options) => {
  assert.equal(path,'/api/ads-report');
  assert.equal(options.cache,'no-store');
  return Response.json({google:reports.shift()});
 });
 const {get}=view;
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(get('googleAccount').hidden,false);
 assert.equal(get('channelPending').hidden,true);
 assert.equal(get('googleStatus').textContent,'Setup required');
 assert.equal(get('accountCurrency').textContent,'—');
 assert.match(get('googleNote').textContent,/Connect-Google-Ads.command/);
 await get('refreshGoogle').onclick();
 assert.equal(get('googleStatus').textContent,'Connected');
 assert.equal(get('accountCurrency').textContent,'USD');
 assert.equal(get('channelSpend').textContent,'$0.00');
 assert.equal(get('googleNote').hidden,true);
 await get('refreshGoogle').onclick();
 assert.equal(get('accountCurrency').textContent,'CAD');
 assert.equal(get('googleStatus').textContent,'Connected');
 assert.equal(get('channelSpend').textContent,'—');
 assert.match(get('googleNote').textContent,/Spend is temporarily unavailable/);
 await get('refreshGoogle').onclick();
 assert.equal(get('googleStatus').textContent,'Reconnect Google Ads');
 assert.equal(get('accountCurrency').textContent,'—');
 assert.equal(get('refreshGoogle').disabled,false);
});

test('overview shows the account currency and unrelated channels skip Google requests', async () => {
 let calls=0;
 const fetch = async () => {
  calls++;
  return Response.json({google:{available:true,amount:54.32,currency:'USD'}});
 };
 const {get}=render('/ads',fetch);
 render('/ads/meta',fetch);
 render('/ads/yelp',fetch);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(calls,1);
 assert.equal(get('adSpend').textContent,'$54.32');
 assert.match(get('googleSummary').textContent,/Connected · Account currency USD/);
});
