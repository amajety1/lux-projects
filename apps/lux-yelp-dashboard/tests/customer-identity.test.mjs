import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {customerName,withCustomerIdentity} from '../lib/customer-identity.mjs';
test('verified Yelp identity survives generic CRM refreshes and agent snapshots',()=>{
 const identity={leadId:'lead-a',customerName:'Ashlee A.'};
 for(const c of [{name:'Yelp inquiry lead-a'},{name:'Yelp customer'},{name:'Wrong old CRM label',messages:[]}]){
  const result=withCustomerIdentity({...c,leadId:'lead-a'},identity);
  assert.equal(result.name,'Ashlee A.');assert.equal(result.customerName,'Ashlee A.');
 }
 assert.equal(customerName('Yelp inquiry lead-a'),'');
 assert.equal(customerName('<script>bad</script>'),'');
 assert.equal(customerName('  Ashlee   A.  '),'Ashlee A.');
});
const html=readFileSync(new URL('../lib/inbox.html',import.meta.url),'utf8');
const script=html.slice(html.indexOf('function fields'),html.indexOf('async function api'));
const info=vm.runInNewContext(script+';info');
test('name leads the conversation title, with the car and both form variants retained',()=>{
 const c={customerName:'Ashlee A.',name:'Yelp inquiry lead-a',messages:[{role:'user',content:"Question: What kind of car do you have?\nAnswer: Audi\nQuestion: What model and year is your vehicle?\nAnswer: 2020 A4 Audi\nQuestion: Service\nAnswer: Vehicle wrapping application\nQuestion: Are there any other details you'd like to share?\nAnswer: chrome delete"}]};
 assert.equal(info(c).title,'Ashlee A.');assert.equal(info(c).vehicle,'2020 A4 Audi');assert.equal(info(c).service,'Vehicle wrapping application');assert.equal(info(c).detail,'chrome delete');
 assert.equal(info({...c,customerName:''}).title,'Name unavailable');
});
test('an existing real contact name remains available when identity has not synced',()=>{
 assert.equal(withCustomerIdentity({name:'Angela',leadId:'lead-b'},null).customerName,'Angela');
 assert.equal(info({name:'Angela',messages:[]}).title,'Angela');
});
