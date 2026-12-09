import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const html=fs.readFileSync(new URL('../lib/inbox.html',import.meta.url),'utf8');
const script=html.split('<script>')[1].split('</script>')[0];
const formText='Question: What kind of service are you looking for?\nAnswer: Tint application\n\nQuestion: What kind of car do you have?\nAnswer: Honda\n\nQuestion: What model and year is your vehicle?\nAnswer: Civic 2022\n\nQuestion: Any additional information?\nAnswer: Full car, no windshield';
// Execute the shipped inline script and its real click handlers, using an
// in-memory DOM adapter and read-only API fixtures. No customer APIs are called.
async function inbox(extraConversations){
 const nodes=new Map(),intervals=[],classes=()=>{const v=new Set();return {add:x=>v.add(x),remove:x=>v.delete(x),contains:x=>v.has(x),toggle(x,on){if(on===undefined)on=!v.has(x);on?v.add(x):v.delete(x);return on}}};
 let document;
 function element(id){
  let markup='';
  const node={
   id,value:'',dataset:{},textContent:'',classList:classes(),scrollTop:0,scrollHeight:800,clientHeight:400,disabled:false,
   setAttribute(k,v){this[k]=v},focus(){document.activeElement=this},setSelectionRange(a,b){this.selectionStart=a;this.selectionEnd=b},scrollTo({top}){this.scrollTop=top},
   querySelectorAll(selector){
    if(id==='list'&&selector==='[data-id]')return this.buttons||[];
    if(id==='thread'&&selector==='.try-agent')return this.tryButtons||[];
    return [];
   },
   get innerHTML(){return markup},
   set innerHTML(v){
    markup=v;
    if(id==='list')this.buttons=[...v.matchAll(/data-id="([^"]+)" aria-current="([^"]+)"/g)].map(m=>({...element(m[1]),dataset:{id:m[1]},'aria-current':m[2]}));
    if(id==='thread')this.tryButtons=[...v.matchAll(/class="try-agent"[^>]*data-message-index="(\d+)"/g)].map(m=>({...element('try-'+m[1]),dataset:{messageIndex:m[1]}}));
    if(id==='detail'){
     for(const m of v.matchAll(/id="([^"]+)"/g))nodes.set('#'+m[1],element(m[1]));
     for(const m of v.matchAll(/<textarea[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/textarea>/g))nodes.get('#'+m[1]).value=m[2];
     const thread=nodes.get('#thread');
     if(thread)thread.innerHTML=v.match(/id="thread"[^>]*>([\s\S]*?)<\/div><div class="composer">/)?.[1]||'';
     this.draftIntentButtons=[...v.matchAll(/class="draft-intent"[^>]*data-intent="([^"]+)"/g)].map(m=>{
      const btn={...element('intent-'+m[1]),dataset:{intent:m[1]},textContent:m[1]};
      return btn;
     });
    }
   }
  };
  return node;
 }
 const get=s=>{if(!nodes.has(s))nodes.set(s,element(s.slice(1)));return nodes.get(s)};
 const filters=['all','needs'].map(filter=>({...element(filter),dataset:{filter}}));
 document={activeElement:null,hidden:false,body:{classList:classes()},querySelector:get,querySelectorAll:s=>{
  if(s==='[data-filter]')return filters;
  if(s==='.draft-intent')return get('#detail').draftIntentButtons||[];
  return [];
 },addEventListener(){}};
 const conversations=extraConversations||['A','B','C'].map((n,i)=>({id:'yelp:'+n,leadId:n,customerName:'Customer '+n,name:'Customer '+n,source:'live',updated:`2026-12-01T12:0${3-i}:00Z`,messages:[{role:'user',content:'Inquiry '+n,eventId:n,at:'2026-12-01T12:00:00Z'}]}));
 let confirmResult=true;const writes=[];const store=new Map();
 const location={pathname:'/',search:''};
 Object.defineProperty(location,'href',{configurable:true,get(){return this._href||'https://lux.test/'},set(v){this._href=String(v);this.pathname=String(v).replace(/^https?:\/\/[^/]+/,'')||'/'}});
 const ctx=vm.createContext({document,location,history:{replaceState(){}},window:{addEventListener(){}},sessionStorage:{getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)},URL,URLSearchParams,Date,Map,Set,console,crypto:{randomUUID:()=> 'test'},confirm:()=>confirmResult,setTimeout(){},setInterval:f=>intervals.push(f),fetch:async(path,opts)=>{if(opts?.method)writes.push(path);const body=opts?.body?JSON.parse(opts.body):{};let d=path.startsWith('/api/inbox')?{conversations,feedback:{},updated:'2026-12-01T12:03:00Z'}:path==='/api/attention'?(body.action==='pause-bot'||body.action==='resume-bot'?{item:{id:body.id,revision:(body.revision||0)+1,botPaused:body.action==='pause-bot',history:[{action:body.action}]}}:body.action==='resolve-scheduling'?{item:{id:body.id,revision:(body.revision||0)+1,scheduling:{status:'resolved',eventId:'sched'},history:[{action:'resolve-scheduling'}]}}:{items:[]}):path==='/api/follow-up'?{followUp:{id:body.id,status:'cancelled',cancelReason:'operator',dueAt:'2026-07-16T14:00:00.000Z',updated:'2026-12-04T16:00:00.000Z',error:'',sentAt:null}}:{jobs:[],connected:true,inboundConnected:true};return {ok:true,status:200,json:async()=>d}}});
 vm.runInContext(script,ctx);await new Promise(resolve=>setImmediate(resolve));
 return {ctx,get,conversations,classes:document.body.classList,writes,store,location,click:id=>get('#list').buttons.find(b=>b.dataset.id===id).onclick(),poll:()=>vm.runInContext('load()',ctx),confirm:v=>confirmResult=v,selected:()=>vm.runInContext('selected',ctx)};
}
test('every customer row opens its own conversation, and back to the first',async()=>{const p=await inbox();assert.equal(p.selected(),'yelp:A');for(const id of ['B','C','A']){p.click('yelp:'+id);assert.equal(p.selected(),'yelp:'+id);assert.match(p.get('#detail').innerHTML,new RegExp('<h2>Customer '+id+'</h2>'));assert.match(p.get('#detail').innerHTML,new RegExp('Inquiry '+id));assert.equal(p.get('#list').buttons.find(b=>b.dataset.id==='yelp:'+id)['aria-current'],'true');assert.ok(p.classes.contains('reading'));}assert.deepEqual(p.writes,[])});
test('polling preserves selected chat and a typed draft as new messages arrive',async()=>{const p=await inbox();p.click('yelp:B');p.get('#draft').value='Unsent reply for B';p.get('#draft').oninput();p.conversations[1].messages.push({role:'user',content:'Another question',eventId:'B2'});await p.poll();assert.equal(p.selected(),'yelp:B');assert.equal(p.get('#draft').value,'Unsent reply for B');assert.match(p.get('#detail').innerHTML,/Another question/);assert.deepEqual(p.writes,[])});
test('canceling the unsaved-text prompt stays in the current chat',async()=>{const p=await inbox();p.get('#draft').value='Keep this draft';p.get('#draft').oninput();p.confirm(false);p.click('yelp:B');assert.equal(p.selected(),'yelp:A');assert.equal(p.get('#draft').value,'Keep this draft');p.confirm(true);p.click('yelp:B');assert.equal(p.selected(),'yelp:B');assert.equal(p.get('#draft').value,'');});
test('clicking the selected chat keeps the draft; navigation waits during an active action',async()=>{const p=await inbox();p.get('#draft').value='Keep';p.get('#draft').oninput();p.click('yelp:A');assert.equal(p.get('#draft').value,'Keep');assert.equal(vm.runInContext('dirty',p.ctx),true);vm.runInContext('busy=true',p.ctx);p.click('yelp:B');assert.equal(p.selected(),'yelp:A');});
test('each message shows its available timestamp or an explicit missing-time label',async()=>{const p=await inbox();const render=m=>vm.runInContext('message('+JSON.stringify(m)+')',p.ctx);for(const field of ['at','sentAt','receivedAt']){const r=render({role:field==='sentAt'?'assistant':'user',content:'Hello',[field]:'2026-12-01T17:33:00Z'});assert.match(r,/<time datetime="2026-12-01T17:33:00Z"/);assert.match(r,/Dec 1, 2026, 12:33 PM EST/);assert.match(r,/Hello[\s\S]*<time/);}assert.match(render({role:'user',content:'Old message'}),/Timestamp unavailable/)});
test('each Lux message is marked agent or manual on its own timestamp',async()=>{
 const p=await inbox();
 const render=m=>vm.runInContext('message('+JSON.stringify(m)+')',p.ctx);
 const agent=render({role:'assistant',content:'Full car is $250.',eventId:'reply:evt-1',sentAt:'2026-12-03T01:47:00Z'});
 const person=render({role:'assistant',content:'Sending that quote now.',eventId:'manual:job-1',sentAt:'2026-12-03T02:10:00Z'});
 const yelp=render({role:'assistant',content:'Typed in the Yelp app.',eventId:'yelp-event-9',at:'2026-12-03T03:00:00Z'});
 const customer=render({role:'user',content:'How much?',eventId:'cust-1',at:'2026-12-03T01:40:00Z'});
 assert.match(agent,/Agent delivered/);assert.match(agent,/Dec 2, 2026, 8:47 PM EST/);assert.doesNotMatch(agent,/Sent manually/);
 assert.match(person,/Sent manually/);assert.doesNotMatch(person,/Agent delivered/);
 assert.match(yelp,/Sent manually/);
 assert.match(customer,/Received/);assert.match(customer,/Dec 2, 2026, 8:40 PM EST/);assert.doesNotMatch(customer,/Agent delivered|Sent manually/);
 const merged=render({role:'assistant',content:'Full car is $250.',eventId:'reply:evt-1',eventIds:['reply:evt-1','yelp-echo'],sentAt:'2026-12-03T01:47:00Z'});
 assert.match(merged,/Agent delivered/);assert.doesNotMatch(merged,/Sent manually/);
});
test('customer forms show Try again with agent and hand the form to the test page',async()=>{
 const conversations=[{id:'yelp:form',leadId:'form',customerName:'Form Customer',name:'Form Customer',source:'live',updated:'2026-12-01T12:00:00Z',messages:[{role:'user',content:formText,eventId:'form-1',at:'2026-12-01T12:00:00Z'},{role:'assistant',content:'Previous agent reply',eventId:'reply-1',at:'2026-12-01T12:01:00Z'}]}];
 const p=await inbox(conversations);
 assert.match(p.get('#detail').innerHTML,/Try again with agent/);
 assert.match(p.get('#detail').innerHTML,/Full customer request/);
 const buttons=p.get('#thread').tryButtons;assert.equal(buttons.length,1);
 buttons[0].onclick();
 const replay=JSON.parse(p.store.get('lux-agent-replay'));
 assert.equal(replay.source,'inbox');
 assert.equal(replay.conversationId,'yelp:form');
 assert.equal(replay.customerLabel,'Form Customer');
 assert.equal(replay.content,formText);
 assert.equal(p.location.href,'/test-agent');
 assert.deepEqual(p.writes,[]);
});
test('plain chat messages do not get a form replay button',async()=>{
 const p=await inbox();
 assert.doesNotMatch(p.get('#detail').innerHTML,/Try again with agent/);
 assert.equal(p.get('#thread').tryButtons?.length||0,0);
});
test('the chat label follows the latest send instead of a stuck review flag',async()=>{
 const failed={label:'Delivery failed, manual required',description:'The automatic reply did not reach Yelp. A person needs to send the reply.',needsReview:true,at:'2026-12-03T17:00:20.000Z'};
 const p=await inbox([{id:'yelp:A',leadId:'A',customerName:'Customer A',name:'Customer A',source:'live',updated:'2026-12-03T17:00:00Z',activity:failed,messages:[{role:'user',content:'Inquiry A',eventId:'A',at:'2026-12-03T17:00:00Z'}]}]);
 assert.match(p.get('#detail').innerHTML,/Delivery failed, manual required/);
 assert.match(p.get('#detail').innerHTML,/did not reach Yelp/);
 assert.match(p.get('#list').innerHTML,/Delivery failed, manual required/);
 vm.runInContext("outbox=[{id:'manual-reply:1',conversationId:'yelp:A',status:'sent',sentAt:'2026-12-03T17:10:00.000Z',updated:'2026-12-03T17:10:00.000Z',text:'Fixed quote'}];render();detail(true)",p.ctx);
 assert.match(p.get('#detail').innerHTML,/Manually fixed/);
 assert.doesNotMatch(p.get('#list').innerHTML,/Delivery failed, manual required/);
 p.conversations[0].activity={label:'Automatic reply sent',description:'Yelp confirmed delivery of the automatic reply.',needsReview:false,at:'2026-12-03T17:41:00.000Z'};
 p.conversations[0].messages.push({role:'user',content:'One more question',eventId:'A2',at:'2026-12-03T17:40:00Z'},{role:'assistant',content:'Still $250.',eventId:'reply:A2',sentAt:'2026-12-03T17:41:00Z'});
 vm.runInContext('render();detail(true)',p.ctx);
 assert.match(p.get('#detail').innerHTML,/Automatic reply sent/);
 assert.doesNotMatch(p.get('#detail').innerHTML,/Manually fixed/);
 assert.match(p.get('#detail').innerHTML,/Still \$250/);
});
test('pause and resume are explicit inbox actions',async()=>{
 const p=await inbox();
 assert.match(p.get('#detail').innerHTML,/Pause bot/);
 assert.doesNotMatch(p.get('#detail').innerHTML,/Bot paused/);
 await p.get('#pauseBot').onclick();
 assert.match(p.get('#detail').innerHTML,/Resume bot/);
 assert.match(p.get('#list').innerHTML,/Bot paused/);
 await p.get('#pauseBot').onclick();
 assert.match(p.get('#detail').innerHTML,/Pause bot/);
 assert.doesNotMatch(p.get('#list').innerHTML,/Bot paused/);
 assert.deepEqual(p.writes,['/api/attention','/api/attention']);
});
test('a scheduling request shows the missing contact details and does not say it is booked',async()=>{
 const p=await inbox([{id:'yelp:A',leadId:'A',customerName:'Jeff D.',name:'Jeff D.',source:'live',phone:'',email:'',updated:'2026-12-04T18:00:00Z',status:'Needs to schedule',schedule:{needed:true,booked:false,missing:['phone','email'],detail:'Missing phone number and email. No appointment has been booked.',at:'2026-12-04T18:00:00Z'},messages:[{role:'user',content:'Can I come in Saturday at 10am?',eventId:'A',at:'2026-12-04T18:00:00Z'}],activity:{label:'Automatic reply sent',description:'Yelp confirmed delivery of the automatic reply.',needsReview:false,at:'2026-12-04T18:01:00.000Z'}}]);
 assert.match(p.get('#detail').innerHTML,/Needs to schedule/);
 assert.match(p.get('#detail').innerHTML,/Missing phone number and email/);
 assert.match(p.get('#detail').innerHTML,/No phone or email saved yet/);
 assert.match(p.get('#list').innerHTML,/Needs to schedule/);
 assert.doesNotMatch(p.get('#detail').innerHTML,/appointment is confirmed|confirmation was sent|you're all set/i);
});
test('a long open-times list does not fill the conversation header',async()=>{
 const times=Array.from({length:16},(_,i)=>`Saturday, December 12 at ${9+Math.floor(i/2)}:${i%2?'30':'00'} ${i<6?'AM':'PM'}`).join('; ');
 const p=await inbox([{id:'yelp:A',leadId:'A',customerName:'Jeff D.',name:'Jeff D.',source:'live',updated:'2026-12-12T15:00:00Z',status:'Needs to schedule',schedule:{needed:true,booked:false,phase:'offering',detail:`Open consultation times that day: ${times}. No appointment has been booked.`,at:'2026-12-12T15:00:00Z'},messages:[{role:'user',content:'Saturday works.',eventId:'A',at:'2026-12-12T15:00:00Z'},{role:'assistant',content:'Saturday is open. Want us to book one of those?',eventId:'reply:A',at:'2026-12-12T15:01:00Z'}]}]);
 const html=p.get('#detail').innerHTML;
 const head=html.slice(html.indexOf('detail-head'), html.indexOf('id="thread"'));
 assert.match(head,/Needs to schedule/);
 assert.match(head,/Open consultation times that day/);
 assert.doesNotMatch(head,/4:00 PM/);
 assert.match(html,/id="thread"/);
 assert.match(html,/Saturday is open/);
});
test('a booked appointment stays visible after the Yelp reply and does not claim an email or text',async()=>{
 const p=await inbox([{id:'yelp:A',leadId:'A',customerName:'Jeff D.',name:'Jeff D.',source:'live',phone:'+17035550100',email:'jeff@example.com',updated:'2026-12-12T15:00:00Z',status:'Appointment booked',schedule:{needed:false,booked:true,phase:'booked',detail:"You're booked for a window tint drop-off. Appointment appt-1.",appointment:{id:'appt-1',service:'window tint',purpose:'drop_off',start:'2026-12-12T15:00:00.000Z'},notification:{sender:'yelp',ghlAutomations:false,status:'not-requested'},at:'2026-12-12T15:00:00Z'},messages:[{role:'assistant',content:"You're booked for a window tint drop-off on Saturday, December 12 at 10:00 AM. That's the drop-off time, not a promise the work will be finished that day.",eventId:'reply:A',at:'2026-12-12T15:01:00Z'}]}]);
 assert.match(p.get('#detail').innerHTML,/Appointment booked/);
 assert.match(p.get('#detail').innerHTML,/appt-1/);
 assert.match(p.get('#detail').innerHTML,/GoHighLevel was not asked to text or email/);
 assert.doesNotMatch(p.get('#detail').innerHTML,/confirmation email|confirmation text|text message was sent/i);
});
test('an unconfirmed or failed booking tells the shop what to check',async()=>{
 const failed=await inbox([{id:'yelp:A',leadId:'A',customerName:'Jeff D.',name:'Jeff D.',source:'live',updated:'2026-12-12T15:00:00Z',status:'Scheduling failed',schedule:{needed:true,booked:false,phase:'failed',detail:'Scheduling failed: GHL POST returned 403. The server token needs calendars/events.write. No appointment has been booked.',appointment:null,at:'2026-12-12T15:00:00Z'},messages:[{role:'user',content:'Yes, book that.',eventId:'A',at:'2026-12-12T15:00:00Z'}]}]);
 assert.match(failed.get('#detail').innerHTML,/Scheduling failed/);
 assert.match(failed.get('#detail').innerHTML,/calendars\/events.write/);
 assert.equal(failed.get('#detail').innerHTML.includes('Appointment booked'),false);
 const conflict=await inbox([{id:'yelp:A',leadId:'A',customerName:'Aniket',name:'Aniket',source:'live',updated:'2026-12-12T15:00:00Z',status:'Needs to schedule',schedule:{needed:true,booked:false,phase:'collecting',detail:'The phone and email match different GoHighLevel contacts. Nothing was merged. No appointment has been booked.',diagnostics:{kind:'contact-conflict',summary:'The phone and email match different GoHighLevel contacts.'},appointment:null,at:'2026-12-12T15:00:00Z'},messages:[{role:'user',content:'phone: 4044572790',eventId:'A',at:'2026-12-12T15:00:00Z'}]}]);
 assert.match(conflict.get('#detail').innerHTML,/Contact records conflict/);
 assert.match(conflict.get('#detail').innerHTML,/different GoHighLevel contacts/);
 assert.doesNotMatch(conflict.get('#detail').innerHTML,/What's the best phone number/i);
});
test('a scheduled follow-up shows its time and can be cancelled',async()=>{
 const due='2026-07-16T14:00:00.000Z';
 const p=await inbox([{id:'yelp:A',leadId:'A',customerName:'Customer A',name:'Customer A',source:'live',updated:'2026-12-04T18:00:00Z',messages:[{role:'user',content:'How much is tint?',eventId:'A',at:'2026-12-04T18:00:00Z'}],followUp:{id:'follow-up:abc',status:'scheduled',dueAt:due,updated:due,error:'',cancelReason:''}}]);
 assert.match(p.get('#detail').innerHTML,/Follow-up scheduled/);
 assert.match(p.get('#detail').innerHTML,/Jul 16, 2026, 10:00 AM EDT/);
 assert.match(p.get('#detail').innerHTML,/Cancel follow-up/);
 await p.get('#cancelFollowUp').onclick();
 assert.match(p.get('#detail').innerHTML,/Follow-up cancelled/);
 assert.match(p.get('#detail').innerHTML,/A person cancelled it/);
 assert.doesNotMatch(p.get('#detail').innerHTML,/Cancel follow-up/);
 assert.deepEqual(p.writes,['/api/follow-up']);
});
test('a failed follow-up stays visible',async()=>{
 const p=await inbox([{id:'yelp:A',leadId:'A',customerName:'Customer A',name:'Customer A',source:'live',updated:'2026-12-04T18:00:00Z',messages:[{role:'user',content:'How much is tint?',eventId:'A',at:'2026-12-04T18:00:00Z'}],followUp:{id:'follow-up:abc',status:'failed',dueAt:'2026-07-16T14:00:00.000Z',updated:'2026-07-16T14:05:00.000Z',error:'Delivery was not confirmed. It was not sent again.',cancelReason:''}}]);
 assert.match(p.get('#detail').innerHTML,/Follow-up failed/);
 assert.match(p.get('#detail').innerHTML,/was not sent again/);
 assert.match(p.get('#detail').innerHTML,/send-state failed/);
});
test('a synced photo is shown and a missing photo is only an internal flag',async()=>{
 const photo='https://s3-media0.fl.yelpcdn.com/bphoto/hood.jpg';
 const stored=`https://lux-yelp-dashboard.aniketmaj21.workers.dev/api/customer-photo?id=photo-3&t=${'ab'.repeat(32)}`;
 const p=await inbox([{id:'yelp:A',leadId:'A',customerName:'Cherry C.',name:'Cherry C.',source:'live',updated:'2026-12-09T19:30:00Z',messages:[{role:'user',content:"Here's a photo",eventId:'photo-1',at:'2026-12-09T19:23:00Z',attachments:[{url:photo,type:'image',name:'Customer photo'}]},{role:'user',content:"Here's a photo",eventId:'photo-3',at:'2026-12-09T19:30:00Z',attachments:[{url:stored,type:'image',name:'Customer photo'}]},{role:'user',content:"Here's a photo",eventId:'photo-2',at:'2026-12-09T19:40:00Z',photoMissing:true}]}]);
 const html=p.get('#detail').innerHTML;
 assert.match(html,new RegExp(photo.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
 assert.match(html,/<img /);
 assert.match(html,/\/api\/customer-photo\?id=photo-3/);
 assert.doesNotMatch(html,/Photo did not sync|did not come through|resend/i);
});
test('composer shows the standard draft intent buttons',async()=>{
 const p=await inbox();
 assert.match(p.get('#detail').innerHTML,/Normal reply/);
 assert.match(p.get('#detail').innerHTML,/Follow-up/);
 assert.match(p.get('#detail').innerHTML,/Ask one detail/);
 assert.match(p.get('#detail').innerHTML,/Next steps/);
 assert.match(p.get('#detail').innerHTML,/Soft bump/);
 assert.equal((p.get('#detail').draftIntentButtons||[]).length,5);
 assert.equal(vm.runInContext("combineInstructions('soft-bump','Be brief')",p.ctx).includes('Additional staff notes: Be brief'),true);
});
