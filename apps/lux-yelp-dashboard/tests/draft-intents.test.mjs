import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DRAFT_INTENTS,combineInstructions,intentById} from '../lib/draft-intents.mjs';

test('standard draft intents cover the usual Yelp re-engagement types',()=>{
 assert.deepEqual(DRAFT_INTENTS.map(x=>x.id),['normal','follow-up','clarify','next-steps','soft-bump']);
 for(const intent of DRAFT_INTENTS){
  assert.ok(intent.label.trim());
  assert.ok(intent.description.trim());
  assert.ok(intent.instructions.length>40);
  assert.equal(intentById(intent.id),intent);
 }
});

test('combineInstructions layers optional staff notes onto a selected intent',()=>{
 assert.equal(combineInstructions(''), '');
 assert.equal(combineInstructions('normal'), intentById('normal').instructions);
 assert.match(combineInstructions('follow-up','Keep it under 40 words.'), /Additional staff notes: Keep it under 40 words/);
 assert.equal(combineInstructions('', 'Only custom'), 'Only custom');
});

test('inbox embeds the same draft intent presets',()=>{
 const html=fs.readFileSync(new URL('../lib/inbox.html',import.meta.url),'utf8');
 for(const intent of DRAFT_INTENTS){
  assert.match(html,new RegExp(`id:'${intent.id}'`));
  assert.match(html,new RegExp(`label:'${intent.label.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}'`));
  assert.match(html,/draft-intent/);
  assert.match(html,/combineInstructions/);
 }
});
