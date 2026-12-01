import test from 'node:test';import assert from 'node:assert/strict';
import {mergeMessages,mergeThreads,attachmentsOf} from '../lib/chat-messages.mjs';
import {mergeIncoming} from '../lib/yelp-agent/snapshot.mjs';
import {conversation} from '../lib/conversations.js';
const m=(id,content,at,role='user')=>({eventId:id,role,content,...(at?{at}: {})});
test('manual receipt and normalized Yelp echo become one with both IDs',()=>{
 const r=mergeMessages([{role:'assistant',content:'We’ll wrap it — about $400.',eventId:'manual:one',sentAt:'2026-12-01T17:18:31Z'}, {role:'assistant',content:"We'll wrap it - about $400.",eventId:'yelp123',receivedAt:'2026-12-01T17:18:33Z'}]);assert.equal(r.length,1);assert.deepEqual(r[0].eventIds,['manual:one','yelp123']);
 assert.equal(mergeMessages(r,[m('other-real-message',"We'll wrap it - about $400.",'2026-12-01T17:19:00Z','assistant')]).length,2);
});
test('out of order delivery sorts by time, preserving initial form and untimed history',()=>{const r=mergeMessages([m('new','last','2026-12-01T12:05:00Z'),m('old','first','2026-12-01T12:00:00Z'),m('form','Question: Service Answer: Tint')]);assert.deepEqual(r.map(x=>x.eventId),['form','old','new']);});
test('stale snapshots cannot erase newer messages or attachments',()=>{const r=mergeThreads({updated:'2026-12-01T12:05:00Z',messages:[m('one','hello','2026-12-01T12:00:00Z'),{...m('photo','','2026-12-01T12:05:00Z'),attachments:['https://s3-media0.fl.yelpcdn.com/bphoto/abc/o.jpg']}]},{updated:'2026-12-01T12:01:00Z',messages:[m('one','hello')]});assert.equal(r.messages.length,2);assert.equal(r.messages[1].attachments.length,1);assert.equal(r.updated,'2026-12-01T12:05:00Z');});
test('repeated real customer messages with distinct IDs are preserved',()=>{assert.equal(mergeMessages([m('a','yes'),m('b','yes')]).length,2)});
test('anonymous historic snapshots match occurrences without multiplying the transcript',()=>{const list=[{role:'user',content:'hello'},{role:'assistant',content:'hi'},{role:'user',content:'hello'}];assert.equal(mergeMessages(list,list,list).length,3)});
test('incoming merge respects sent and received timestamps',()=>{const r=mergeIncoming({leadId:'x',messages:[{role:'assistant',content:'reply',sentAt:'2026-12-01T12:02:00Z'}]},[{leadId:'x',eventId:'a',text:'customer',receivedAt:'2026-12-01T12:00:00Z'}]);assert.equal(r.messages[0].role,'user')});
test('photo-only messages survive and unsafe attachment links are rejected',()=>{const r=mergeMessages([{role:'user',eventId:'photo',attachments:[{url:'https://s3-media0.fl.yelpcdn.com/bphoto/abc/o.jpg'}]}]);assert.equal(r.length,1);assert.equal(attachmentsOf({attachments:['javascript:alert(1)','https://evil.test/a','https://yelpcdn.com.evil.test/a']}).length,0)});
test('GHL overlapping revisions do not duplicate whole conversations',()=>{const notes=[{revision:1,messages:[m('a','hello')]},{revision:2,messages:[m('a','hello','2026-12-01T12:00:00Z'),m('b','reply','2026-12-01T12:02:00Z','assistant')]}].map(s=>({body:'LUX_YELP_STATE_V1:'+Buffer.from(JSON.stringify({...s,leadId:'test'})).toString('base64'),dateAdded:'2026-12-01T12:02:00Z'}));assert.equal(conversation({id:'test'},notes).messages.length,2)});
