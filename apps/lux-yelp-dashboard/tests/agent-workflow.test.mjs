import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {createWorkflow,BUSINESS,DUMMY} from '../lib/yelp-agent/workflow.mjs';
import {LOCATION} from '../lib/yelp-agent/ghl-client.mjs';
import {SERVICES,parsePreference} from '../lib/scheduling.mjs';
import {draftWithNotes} from '../chatbot/draft.mjs';
function formAnswers(text){return [...String(text||'').matchAll(/Question:\s*([\s\S]*?)\s*Answer:\s*([\s\S]*?)(?=\s*Question:|$)/g)].map(match=>match[2].trim());}
function mockInterpret(messages){
 const body=JSON.parse(messages.at(-1).content);
 const users=body.conversation.filter(message=>message.role==='user').map(message=>message.content);
 const latest=users.at(-1)||'';
 const corpus=users.join('\n');
 const saved=body.saved||{};
 const answers=formAnswers(corpus);
 const out={scheduling:false,asksPrice:/\b(?:how much|price|cost|quote)\b|\$/i.test(latest)};
 if(/^Question:/i.test(latest)&&/FLEXIBLE/i.test(latest))return out;
 const asksVisit=/\b(?:come in|appointment|book|schedule|saturday|sunday|tomorrow|today)\b/i.test(latest);
 const phone=latest.match(/(?:phone\s*:|my number is|call me at)\s*(\+?1?[\s.-]?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4})/i);
 const email=latest.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
 if(phone)out.phone={value:phone[1],whose:'customer',evidence:phone[0]};
 if(email)out.email={value:email[0],whose:'customer',evidence:email[0]};
 if(/rather not share my phone or email/i.test(latest))return {scheduling:true,phone:{refused:true,evidence:latest},email:{refused:true,evidence:latest}};
 if(/^yes\b/i.test(latest.trim())&&saved.offers?.length)return {scheduling:true,selection:{accept:true,evidence:latest.trim()}};
 if(!asksVisit&&!saved.service)return out;
 out.scheduling=true;
 const serviceText=[latest,answers.join('\n')].join('\n');
 if(/window tint|\btint\b/i.test(latest))out.service={key:'tint',evidence:(latest.match(/window tint|\btint\b/i)||[])[0]||'tint'};
 else if(/ceramic coating/i.test(serviceText))out.service={key:'ceramic',evidence:'Ceramic coating'};
 else if(/\bwrap\b/i.test(latest))out.service={key:'vinyl',evidence:(latest.match(/\b[\w$]*\s*wrap\b/i)||['wrap'])[0]};
 const preference=parsePreference(latest,new Date(body.now));
 if(preference&&(preference.date||preference.minutes!=null)){
  const hour=preference.minutes==null?'':`${String(Math.floor(preference.minutes/60)).padStart(2,'0')}:${String(preference.minutes%60).padStart(2,'0')}`;
  out.preference={date:preference.date||'',time:hour,flexible:false,evidence:latest,changeOfMind:/actually|instead/i.test(latest)};
 }
 return out;
}
function mockScheduleReply(messages){
 const body=JSON.parse(messages.at(-1).content);
 const booking=body.toolResult||{};
 const price=body.priceDraft||booking.priceDraft||'';
 const withPrice=text=>[price,text].filter(Boolean).join('\n\n');
 if(booking.appointmentId)return {reply:withPrice(`You're booked for a ${booking.service||'visit'} ${booking.purpose||'appointment'}.`)};
 if(booking.type==='contact-conflict')return {reply:"That phone and email are on two different customer records, so I didn't combine them. Which record should I use for this visit?"};
 if(booking.diagnostic?.kind==='ambiguous-information'&&booking.type==='need-contact')return {reply:'I want to make sure I save the right contact. Whose number is that?'};
 if(booking.type==='need-service')return {reply:'Which service should I schedule: window tint, ceramic coating, detailing, ECU tuning, PPF, or vinyl?'};
 if(booking.type==='need-time')return {reply:`What day and time works for the ${booking.purpose||'visit'}?`};
 if(booking.type==='need-contact'){
  if((booking.missing||[]).includes('phone')&&(booking.missing||[]).includes('email'))return {reply:"What's the best phone number and email for your appointment?"};
  if((booking.missing||[]).includes('phone'))return {reply:"What's the best phone number for your appointment?"};
  return {reply:"What's the best email for your appointment?"};
 }
 if(booking.type==='confirm-special')return {reply:'Do you want the $199 tint special, or regular window tint?'};
 if(booking.type==='clarify-service')return {reply:'Do you want ceramic coating or window tint?'};
 if(booking.type==='contact-declined')return {reply:'No problem. The shop will finish scheduling this.'};
 if(booking.type==='availability'&&booking.offers?.length)return {reply:withPrice(`These times are open: ${booking.offers.map(offer=>offer.label).join('; ')}.${booking.availability?.more?' There are more times if you want them.':''}`)};
 if(booking.type==='availability-empty')return {reply:`I checked ${(booking.availability?.searched||[]).map(item=>item.date).join(', ')||'that window'} and nothing is open in that window.`};
 if(booking.type==='availability-error')return {reply:"I couldn't read the calendar just now, so I don't know what is open. That is a lookup failure, not a full day."};
 if(booking.type==='availability-clarify')return {reply:booking.availability?.clarification||'Which day should I check?'};
 if(booking.type==='offer'&&booking.exact)return {reply:withPrice(`${booking.offers[0].label} is open for a ${booking.service} ${booking.purpose}. Should I book that?`)};
 if(booking.type==='offer')return {reply:withPrice(`That time isn't open. I can do ${booking.offers.map(offer=>offer.label).join('; ')}. Which works?`)};
 if(booking.type==='no-opening')return {reply:booking.diagnostic.summary};
 if(booking.type==='calendar-unavailable'||booking.type==='failed')return {reply:"I couldn't book that time. A person at the shop will finish scheduling."};
 if(booking.type==='uncertain')return {reply:"I couldn't confirm whether that time was saved on the calendar. A person will check it before anyone tries again."};
 return {reply:withPrice(booking.diagnostic?.summary||'A person at the shop will check that.')};
}
const pricing='Approved retail source. '.repeat(8)+'Roof panel wrap is $400.';
const candidate={action:'reply',reply:'A gloss-black roof wrap is typically about $400.',handoff:false,handoffReason:'',understood:{vehicle:'Civic',request:'roof wrap',scope:'roof',missing:[]},evidence:[{quote:'Roof panel wrap is $400.',application:'roof wrap'}]};
const event={businessId:BUSINESS,leadId:DUMMY,eventId:'event1',userType:'CONSUMER',text:'Gloss black roof wrap for a Civic?'};
 function setup({draft=candidate,audit=true,mode='test',complete,produce,now,onActivity,onStaffCheck,lookupWebsite}={}){
 const values=new Map(),queue=new Map(),notes=[],contacts=[],snapshots=[],apiLog=[],prompts=[];let calls=0;
 const control={misses:0,replace:null};
 const api=async(path,method='GET',body)=>{
  apiLog.push({path,method});
  if(path==='/contacts/search'){let list=contacts.filter(c=>!c.hiddenFromSearch);for(const filter of body?.filters||[]){if(filter.field==='tags')list=list.filter(c=>(c.tags||[]).includes(filter.value));if(filter.field==='phone')list=list.filter(c=>String(c.phone||'')===String(filter.value||''));if(filter.field==='email')list=list.filter(c=>String(c.email||'').toLowerCase()===String(filter.value||'').toLowerCase());}return {contacts:list};}
  if(path==='/contacts/'){if(control.duplicateContact){control.duplicateContact--;const error=Error('GHL POST /contacts/ returned 400');error.status=400;error.ghlMessage='This location does not allow duplicated contacts.';throw error;}const c={...body,id:'contact'+(contacts.length+1)};contacts.push(c);return {contact:c};}
  if(method==='PUT'&&/^\/contacts\/[^/]+$/.test(path)){const id=decodeURIComponent(path.split('/')[2]);const contact=contacts.find(c=>c.id===id);if(!contact)throw Error('Missing contact');Object.assign(contact,body);return {contact};}
  if(method==='GET'&&/^\/contacts\/[^/]+$/.test(path)){
   const id=decodeURIComponent(path.slice('/contacts/'.length));
   if(control.misses>0){control.misses--;throw Error('GHL GET '+path+' returned 404');}
   const found=contacts.find(c=>c.id===id);
   if(!found)throw Error('GHL GET '+path+' returned 404');
   return {contact:control.replace?{...found,...control.replace,tags:control.replace.tags||found.tags}:found};
  }
  if(path.endsWith('/notes')){if(method==='POST'){notes.push({body:body.body});return {note:{id:String(notes.length)}};}return {notes};}
  if(path.endsWith('/tags')){const id=decodeURIComponent(path.split('/')[2]);const contact=contacts.find(c=>c.id===id)||contacts[0];contact.tags||=[];if(method==='DELETE')contact.tags=contact.tags.filter(t=>!(body.tags||[]).includes(t));else contact.tags.push(...body.tags);return {};}
  if(path.endsWith('/tasks'))return {task:{id:'task1',assignedTo:body.assignedTo}};
  if(path.startsWith('/calendars/events/appointments')&&method==='POST'){
   control.posts=(control.posts||0)+1;
   if(control.appointmentMode==='timeout-created'&&control.posts===1){control.events=[{id:'appt-reconciled',calendarId:body.calendarId,contactId:body.contactId,startTime:body.startTime,endTime:body.endTime,appointmentStatus:'confirmed',description:body.description}];const error=Error('The operation was aborted due to timeout');error.name='TimeoutError';throw error;}
   if(control.appointmentMode==='timeout'){const error=Error('The operation was aborted due to timeout');error.name='TimeoutError';throw error;}
   if(control.appointmentMode==='denied')throw Error('GHL POST /calendars/events/appointments returned 403');
   const row={id:'appt-'+control.posts,...body,appointmentStatus:'confirmed'};(control.appointments||=[]).push(row);control.events=[...(control.events||[]),{id:row.id,calendarId:body.calendarId,contactId:body.contactId,startTime:body.startTime,endTime:body.endTime,appointmentStatus:'confirmed',description:body.description}];return row;
  }
  if(path.startsWith('/calendars/events'))return {events:control.events||[]};
  if(path.includes('/free-slots')){if(control.freeError)throw control.freeError;return control.freeSlots||{};}
  if(path.includes('/calendars/schedules/search')){if(control.scheduleError)throw control.scheduleError;return {schedules:[{calendarIds:[],rules:control.scheduleRules||[]}]};}
  if(method==='GET'&&/^\/calendars\/[^/?]+$/.test(path.split('?')[0])){const id=decodeURIComponent(path.split('?')[0].split('/')[2]);const shared=id===SERVICES.tint.calendarId||id===SERVICES.tintSpecial.calendarId?'tint-staff':'staff-'+id;return {calendar:{id,teamMembers:[{userId:shared}]}};}
  throw Error('Unexpected API call '+path);
 };
 const store={async acceptIncoming(e){values.set('incoming:'+e.eventId,structuredClone(e));},async listIncoming(lead){return [...values.entries()].filter(([k,v])=>String(k).startsWith('incoming:')&&v?.leadId===lead).map(([,v])=>structuredClone(v));},async get(k){return values.get(k)&&structuredClone(values.get(k));},async set(k,v){values.set(k,structuredClone(v));},async acquire(k,owner){if(values.has(k))return false;values.set(k,{owner});return true;},async release(k,owner){if(values.get(k)?.owner===owner)values.delete(k);},async transition(k,from,to){if(values.get(k)?.phase!==from)return false;values.get(k).phase=to;return true;},async completeDraft(k,v){const current=values.get(k);if(!current||current.phase!=='preparing')return false;values.set(k,structuredClone(v));return true;},async attention(lead){return queue.get(lead);},async saveAttention(lead,item){queue.set(lead,structuredClone(item));},async insertAttention(lead,item){if(!queue.has(lead))queue.set(lead,structuredClone(item));},async snapshot(v){snapshots.push(structuredClone(v));},async alert(v){queue.set(v.leadId,{...v,status:'open',automationEventId:v.eventId,owner:'',history:[{action:'flagged',account:'automation'}]});return {acknowledged:true,conversationId:'yelp:'+v.leadId,customerMessagesSent:0};}};
 store.unhandledIncoming=async(lead,id,processed)=>[...values.entries()].filter(([key,e])=>key.startsWith('incoming:')&&e.leadId===lead&&e.eventId!==id&&!processed.includes(e.eventId)).map(([,e])=>e);
 const w=createWorkflow({api,store,pricing,mode,pause:async()=>{},complete:complete||(async messages=>{calls++;const system=String(messages?.[0]?.content||'');prompts.push(system+'\n'+(messages.at(-1)?.content||''));if(system.includes('LUX_INTERPRET_V1')){if(control.interpret)return await control.interpret(messages);return JSON.stringify(mockInterpret(messages));}if(system.includes('LUX_SCHEDULE_REPLY_V1')){if(control.replyModel)return await control.replyModel(messages);return JSON.stringify(mockScheduleReply(messages));}return JSON.stringify(draft);}),reviewComplete:async()=>JSON.stringify({pass:audit,failures:audit?[]:['Incorrect scope'],evidence:'test'}),...(produce?{draft:produce}:{}),...(now?{now}:{}),...(onActivity?{onActivity}:{}),onStaffCheck,lookupWebsite});
 return {w,store,values,queue,notes,contacts,snapshots,calls:()=>calls,apiLog,control,prompts};
}
test('exact candidate -> single authorization -> confirmed receipt; retries never send twice',async()=>{
 const x=setup(),p=await x.w.prepare(event);assert.equal(p.action,'reply');const key=JSON.parse(p.plan_json).job_key;
 assert.equal((await x.w.prepare(event)).plan_json,p.plan_json);assert.equal(x.calls(),2);
 const auths=await Promise.all([x.w.authorize(key),x.w.authorize(key)]);assert.equal(auths.filter(a=>a.action==='reply').length,1);
 await assert.rejects(x.w.finish({leadId:DUMMY,eventId:event.eventId,contactId:p.contact_id,reply:'changed',yelpSuccess:true}));
 const receipt={leadId:DUMMY,eventId:event.eventId,contactId:p.contact_id,reply:candidate.reply,yelpSuccess:true};
 assert.equal((await x.w.finish(receipt)).recorded,true);assert.equal((await x.w.finish(receipt)).duplicate,true);assert.equal((await x.w.prepare(event)).action,'stop');
 assert.equal(x.snapshots.at(-1).messages.at(-1).content,candidate.reply);
});
test('semantic reviewer failure delivers internal draft and suppresses customer send',async()=>{
 let n=0;
 const x=setup({produce:async()=>{n++;return n===1?{status:'needs_review',reason:'Reply could not be verified',candidate,attempts:[{review:{pass:false,failures:['Incorrect scope'],evidence:'test'}}]}:{status:'awaiting_human_review',candidate,attempts:[{review:{pass:true,failures:[],evidence:'test'}}]};}});
 assert.equal((await x.w.prepare(event)).action,'stop');assert.ok(x.queue.get(DUMMY));assert.equal(x.contacts[0].tags.includes('lux-yelp-human'),false);assert.equal(x.snapshots.at(-1).messages.length,1);
 assert.equal((await x.w.prepare({...event,eventId:'after-review-failure',text:'What about the doors?'})).action,'reply');
});
test('a warranty check alerts staff after Yelp delivery while a thank-you keeps Lux owing the answer',async()=>{
 const alerts=[];
 const question='What warranties come with the tint films?';
 const text="We'll check which films have a warranty and what's covered.";
 const x=setup({mode:'production',onStaffCheck:job=>alerts.push(job),produce:({messages})=>draftWithNotes({
  messages,notes:[],fingerprint:'test',model:'test',
  complete:async()=>JSON.stringify(messages.at(-1).content===question
   ? {reply:text,staffQuestion:question,nextActor:'lux'}
   : {reply:"You're welcome!",staffQuestion:'',nextActor:'lux'}),
 })});
 x.control.interpret=async()=>JSON.stringify({scheduling:false});
 const lead={...event,leadId:'staff-alert-warranty-test'};
 const p=await x.w.prepare({...lead,text:question});
 const plan=JSON.parse(p.plan_json);
 assert.equal(plan.reply,text);
 assert.equal((await x.store.get(plan.job_key)).obligation,'lux');
 assert.equal((await x.w.authorize(plan.job_key)).reply,text);
 const receipt={leadId:lead.leadId,eventId:lead.eventId,contactId:p.contact_id,reply:text};
 await assert.rejects(x.w.finish(receipt));
 assert.deepEqual(alerts,[]);
 await x.w.finish({...receipt,yelpSuccess:true});
 assert.equal(alerts.length,1);
 assert.equal(alerts[0].phase,'sent');
 assert.equal(alerts[0].staffQuestion,question);

 const thanks=await x.w.prepare({...lead,eventId:'thanks',text:'Thanks!'});
 const thanksPlan=JSON.parse(thanks.plan_json);
 assert.equal((await x.store.get(thanksPlan.job_key)).obligation,'lux');
 await x.w.authorize(thanksPlan.job_key);
 await x.w.finish({...receipt,eventId:'thanks',reply:thanksPlan.reply,yelpSuccess:true});
 assert.equal(alerts.length,1);
});
test('the website answers a warranty question or leaves only the unanswered detail for staff',async(t)=>{
 const customerQuestion='Does tint have a warranty, and what is the light transmission of your clearest windshield film?';
 const initial={reply:"We’ll check the warranty and how clear the lightest film is.",staffQuestion:'What is the tint warranty and the lightest windshield film’s VLT?',nextActor:'lux'};
 const covered={reply:'The film is covered for bubbling and peeling. The lightest shade is 80% VLT.',staffQuestion:'',nextActor:'customer',websiteUsed:true};
 const partial={reply:'The film is covered for bubbling and peeling. We’ll check the lightest shade’s VLT.',staffQuestion:'What is the lightest windshield film’s VLT?',nextActor:'lux',websiteUsed:true};
 const url='https://luxgaragedmv.com/window-tinting/';
 const evidence=[{url,quote:'Our windshield tint warranty covers bubbling and peeling.'}];
 for(const {name,lookup,revision,expected,reason} of [
  {name:'found',lookup:async()=>[...evidence,{url,quote:'Our lightest windshield film is 80% VLT.'}],revision:covered,expected:covered,reason:/answered from/i},
  {name:'partial',lookup:async()=>evidence,revision:partial,expected:partial,reason:/partial answer/i},
  {name:'missing',lookup:async()=>[],expected:initial,reason:/no applicable answer/i},
  {name:'timed out',lookup:async()=>{throw new DOMException('deadline reached','TimeoutError');},expected:initial,reason:/timed out/i},
  {name:'unsafe reply',lookup:async()=>evidence,revision:{...covered,reply:"You're booked for Saturday."},expected:initial,reason:/did not support/i},
 ]){
  await t.test(name,async()=>{
   const alerts=[],activities=[],questions=[];
   const x=setup({mode:'production',onActivity:record=>activities.push(record),onStaffCheck:job=>alerts.push(job.staffQuestion),
    lookupWebsite:async question=>{questions.push(question);return lookup();},
    complete:async messages=>JSON.stringify(messages[0].content.includes('LUX_INTERPRET_V1')?{scheduling:false}:revision),
    produce:({messages,resolveWebsite,quoteFirst,pendingQuoteCheck})=>draftWithNotes({
     messages,notes:[],fingerprint:'test',model:'test',complete:async()=>JSON.stringify(initial),resolveWebsite,quoteFirst,pendingQuoteCheck,
    })
   });
   const leadId='website-test-lead';
   const eventId='new-warranty-question';
   const p=await x.w.prepare({...event,leadId,eventId,text:customerQuestion});
   const plan=JSON.parse(p.plan_json);
   assert.equal(plan.reply,expected.reply);
   assert.deepEqual(questions,[initial.staffQuestion]);
   assert.match(activities.at(-1).steps.find(step=>step.kind==='website').result,reason);
   if(revision)assert.match(activities.at(-1).steps.find(step=>step.kind==='website').reason,/luxgaragedmv.com/);
   assert.deepEqual(alerts,[]);
   await x.w.authorize(plan.job_key);
   await x.w.finish({leadId,eventId,contactId:p.contact_id,reply:plan.reply,yelpSuccess:true});
   assert.deepEqual(alerts,expected.staffQuestion?[expected.staffQuestion]:[]);
  });
 }
});

test('replies grounded in Lux notes do not look up the website',async()=>{
 let searches=0;
 const x=setup({mode:'production',
  produce:({messages,resolveWebsite})=>draftWithNotes({messages,notes:[],resolveWebsite,fingerprint:'test',model:'test',
   complete:async()=>JSON.stringify({reply:'MEGAMAX on the front windshield is $249.',staffQuestion:''})}),
  lookupWebsite:async()=>{searches++;return [];},
 });
 x.control.interpret=async()=>JSON.stringify({scheduling:false});
 const p=await x.w.prepare({...event,leadId:'website-context-test',text:'How much for MEGAMAX on the front windshield?'});
 assert.match(JSON.parse(p.plan_json).reply,/249/);
 assert.equal(searches,0);
});

test('a useful price plus handoff can send once, and the next customer message is automatic',async()=>{
 const x=setup({draft:{...candidate,handoff:true,handoffReason:'Customer requests same-day availability'}}),p=await x.w.prepare(event);assert.equal(p.action,'reply');const key=JSON.parse(p.plan_json).job_key;
 assert.equal((await x.w.authorize(key)).action,'reply');
 await x.w.finish({leadId:DUMMY,eventId:event.eventId,contactId:p.contact_id,reply:candidate.reply,yelpSuccess:true});
 assert.equal((await x.w.prepare({...event,eventId:'later'})).action,'reply');
 assert.equal(x.contacts[0].tags.includes('lux-yelp-human'),false);
});
test('a person claiming the queued draft before dispatch prevents the send',async()=>{
 const x=setup({draft:{...candidate,handoff:true,handoffReason:'Confirm availability'}}),p=await x.w.prepare(event);x.queue.get(DUMMY).status='claimed';x.queue.get(DUMMY).owner='Serkan';
 assert.equal((await x.w.authorize(JSON.parse(p.plan_json).job_key)).action,'stop');
});
test('a review flag does not block inference, and an explicit pause does',async()=>{
 const x=setup();x.queue.set(DUMMY,{status:'open',automationEligible:false,reason:'Needs review',history:[{action:'flagged',account:'automation'}],revision:2});
 assert.equal((await x.w.prepare(event)).action,'reply');assert.equal(x.calls(),2);
 const paused=setup();paused.queue.set(DUMMY,{status:'open',botPaused:true,history:[{action:'pause-bot',account:'Serkan'}],revision:1});
 assert.equal((await paused.w.prepare(event)).action,'stop');assert.equal(paused.calls(),0);
 assert.equal(paused.snapshots.at(-1).messages.at(-1).content,event.text);
});
test('passive inbox notification permits automatic reply; a later note does not pause it',async()=>{
 const x=setup();x.queue.set(DUMMY,{status:'open',automationEligible:true,owner:'',draft:'',history:[{action:'flagged',account:'yelp-sync'}]});
 const p=await x.w.prepare(event);assert.equal(p.action,'reply');assert.equal(x.calls(),2);
 x.queue.get(DUMMY).history.push({action:'note',account:'Serkan'});
 const key=JSON.parse(p.plan_json).job_key;
 assert.equal((await x.w.authorize(key)).action,'reply');
 await x.w.finish({leadId:DUMMY,eventId:event.eventId,contactId:p.contact_id,reply:candidate.reply,yelpSuccess:true});
 x.queue.get(DUMMY).botPaused=true;x.queue.get(DUMMY).history.push({action:'pause-bot',account:'Serkan'});
 assert.equal((await x.w.prepare({...event,eventId:'while-paused'})).action,'stop');assert.equal(x.calls(),2);
});
test('only an explicit pause blocks automation; manual holds and review flags do not',async()=>{
 const {attentionBlocksAutomation,isExplicitPause,releaseAccidentalHold}=await import('../lib/yelp-agent/attention-gate.mjs');
 const q={status:'resolved',automationEligible:true,history:[{action:'flagged',account:'yelp-sync'},{action:'auto-replied',account:'yelp-sync'}]};
 assert.equal(attentionBlocksAutomation(q),false);
 assert.equal(attentionBlocksAutomation({...q,draft:'Human draft'}),false);
 assert.equal(attentionBlocksAutomation({...q,history:[...q.history,{action:'resolve',account:'Serkan'}]}),false);
 assert.equal(attentionBlocksAutomation({...q,automationEligible:false}),false);
 const paused={botPaused:true,history:[{action:'pause-bot',account:'Serkan'}]};
 assert.equal(isExplicitPause(paused),true);
 assert.equal(isExplicitPause({botPaused:true,history:[{action:'pause-bot'},{action:'resume-bot'}]}),false);
 const held={id:'yelp:G0VjcalVINKMtwAPoNHicQ',revision:4,automationEligible:false,history:[{action:'human-replied-in-yelp',account:'yelp-human'}]};
 const released=releaseAccidentalHold(held,'2026-12-03T18:00:00Z');
 assert.equal(released.automationEligible,true);assert.equal(released.history.at(-1).action,'release-accidental-hold');
 assert.equal(releaseAccidentalHold({...held,history:[...held.history,{action:'pause-bot'}],botPaused:true},'now'),null);
});
test('business echoes recognize Yelp punctuation changes but an actual human reply stays distinct',async()=>{
 const {isAuthorizedReplyEcho}=await import('../lib/yelp-agent/attention-gate.mjs');
 const at='2026-12-01T04:00:00Z';const jobs=[{phase:'sending',reply:'Yes—your roof wrap is around $400. It’s vinyl.',created:at}];
 assert.equal(isAuthorizedReplyEcho("Yes--your roof wrap is around $400. It's vinyl.",jobs,at),true);
 assert.equal(isAuthorizedReplyEcho('Serkan here. Come by tomorrow.',jobs,at),false);
 assert.equal(isAuthorizedReplyEcho(jobs[0].reply,[{...jobs[0],phase:'ready'}],at),false);
 assert.equal(isAuthorizedReplyEcho(jobs[0].reply,jobs,'2026-12-01T05:00:00Z'),false);
});
test('stop state changed after drafting prevents sending',async()=>{
 const x=setup(),p=await x.w.prepare(event);x.contacts[0].tags.push('lux-yelp-stop');assert.equal((await x.w.authorize(JSON.parse(p.plan_json).job_key)).action,'stop');
});
test('closed-job candidate sends nothing and records stop',async()=>{
 const x=setup({draft:{...candidate,action:'stop',reply:'',evidence:[]}});assert.equal((await x.w.prepare(event)).action,'stop');assert.ok(x.contacts[0].tags.includes('lux-yelp-stop'));
});
test('model outage creates attention without customer-facing fallback',async()=>{
 const x=setup({complete:async()=>{throw Error('Provider outage');}});assert.equal((await x.w.prepare(event)).action,'stop');assert.ok(x.queue.get(DUMMY));assert.equal(x.snapshots.at(-1).messages.length,1);
});
test('failed attention delivery leaves the event held and cannot authorize',async()=>{
 const x=setup({audit:false});x.store.alert=async()=>{throw Error('Unavailable');};await assert.rejects(x.w.prepare(event));const job=[...x.values.values()].find(v=>v.phase==='failed');assert.ok(job);assert.equal((await x.w.authorize(job.key)).action,'stop');
});
test('test boundary, business identity and event payload validation reject before mutation',async()=>{
 const x=setup();await assert.rejects(x.w.prepare({...event,leadId:'real-lead'}));await assert.rejects(x.w.prepare({...event,businessId:'other'}));await assert.rejects(x.w.prepare({...event,userType:'BUSINESS'}));assert.equal(x.contacts.length,0);
});
test('new incoming message while a draft is ready cancels that draft and answers the new message',async()=>{
 const x=setup(),p=await x.w.prepare(event);const next={...event,eventId:'newer',text:'Actually, I only need the two front door windows.'};
 const second=await x.w.prepare(next);assert.equal(second.action,'reply');assert.equal(JSON.parse(second.plan_json).reply,candidate.reply);
 assert.equal((await x.w.authorize(JSON.parse(p.plan_json).job_key)).action,'stop');
 assert.equal((await x.store.get(JSON.parse(p.plan_json).job_key)).phase,'cancelled');
 assert.equal(x.contacts[0].tags.includes('lux-yelp-human'),false);
});
test('snapshot preserves incoming messages received during a pending send without duplicates',async()=>{
 const {mergeIncoming}=await import('../lib/yelp-agent/snapshot.mjs');
 const thread={leadId:DUMMY,messages:[{role:'user',content:'first',eventId:'first',at:'2026-11-30T10:00:00Z'},{role:'assistant',content:'reply',eventId:'reply:first',at:'2026-11-30T10:00:02Z'}]};
 const incoming=[{leadId:DUMMY,eventId:'first',text:'first',receivedAt:'2026-11-30T10:00:00Z'},{leadId:DUMMY,eventId:'second',text:'second',receivedAt:'2026-11-30T10:00:01Z'},{leadId:'other',eventId:'bad',text:'private',receivedAt:'2026-11-30T10:00:01Z'}];
 assert.deepEqual(mergeIncoming(thread,incoming).messages.map(m=>m.content),['first','second','reply']);
});
test('durably accepted newer message blocks send even if its contact lookup or queue delivery failed',async()=>{
 const x=setup(),p=await x.w.prepare(event);
 await x.store.acceptIncoming({...event,eventId:'interrupted-newer',text:'Actually cancel this inquiry.',receivedAt:new Date().toISOString()});
 assert.equal(x.queue.size,0);
 assert.equal((await x.w.authorize(JSON.parse(p.plan_json).job_key)).action,'stop');
 assert.equal(x.queue.get(DUMMY).messages.at(-1).content,'Actually cancel this inquiry.');
});
test('the notes answer is the reply that can be authorized',async()=>{
 const reply='Full car PUREMAX Carbon tint is $250.';
 const x=setup({produce:async()=>({status:'awaiting_human_review',candidate:{action:'reply',reply,handoff:false,handoffReason:'',understood:{},evidence:[]},attempts:[{review:{pass:true,failures:[]}}]})});
 const p=await x.w.prepare(event);assert.equal(JSON.parse(p.plan_json).reply,reply);assert.equal(x.calls(),1);
 assert.equal((await x.w.authorize(JSON.parse(p.plan_json).job_key)).reply,reply);
});
test('stored contact authorizes and finishes when tag search cannot see it yet',async()=>{
 const lead='indexed-later-lead',live={...event,leadId:lead,eventId:'evt-live'};
 const x=setup({mode:'production'});
 const p=await x.w.prepare(live);assert.equal(p.action,'reply');assert.equal(x.contacts.length,1);
 x.contacts[0].hiddenFromSearch=true;
 const searches=x.apiLog.filter(call=>call.path==='/contacts/search').length;
 const key=JSON.parse(p.plan_json).job_key;
 assert.equal((await x.w.authorize(key)).action,'reply');
 assert.equal(x.apiLog.filter(call=>call.path==='/contacts/search').length,searches);
 assert.equal(x.contacts.length,1);
 const receipt={leadId:lead,eventId:live.eventId,contactId:p.contact_id,reply:candidate.reply,yelpSuccess:true};
 assert.equal((await x.w.finish(receipt)).recorded,true);
 assert.equal((await x.w.finish(receipt)).duplicate,true);
 assert.equal((await x.w.authorize(key)).action,'stop');
 const job=await x.store.get(key);assert.equal(job.phase,'sent');
});
test('a direct contact read that is briefly missing retries without creating another contact',async()=>{
 const x=setup(),p=await x.w.prepare(event);x.control.misses=2;
 const key=JSON.parse(p.plan_json).job_key;
 assert.equal((await x.w.authorize(key)).reply,candidate.reply);
 assert.equal(x.contacts.length,1);
 assert.equal(x.apiLog.filter(call=>call.method==='GET'&&/^\/contacts\/[^/]+$/.test(call.path)).length,3);
});
test('wrong contact id, location, or tag blocks authorization and does not create a replacement',async()=>{
 for(const [replace,check] of [[{id:'other-contact'},'id'],[{locationId:'other-location'},'location'],[{tags:['lux-yelp-ai']},'tag']]){
  const x=setup(),p=await x.w.prepare(event);x.control.replace=replace;
  const key=JSON.parse(p.plan_json).job_key,posts=x.apiLog.filter(call=>call.path==='/contacts/').length;
  await assert.rejects(x.w.authorize(key),new RegExp('identity mismatch: '+check));
  assert.equal((await x.store.get(key)).phase,'ready');
  assert.equal(x.contacts.length,1);
  assert.equal(x.apiLog.filter(call=>call.path==='/contacts/').length,posts);
  assert.equal(x.apiLog.filter(call=>call.method==='GET'&&/^\/contacts\/[^/]+$/.test(call.path)).length,1);
 }
});
test('send inspection reads the same state without advancing a job or writing contacts',async()=>{
 const x=setup(),p=await x.w.prepare(event),key=JSON.parse(p.plan_json).job_key;
 const before=JSON.stringify({values:[...x.values],notes:x.notes,queue:[...x.queue],contacts:x.contacts,snapshots:x.snapshots});
 const result=await x.w.authorize(key,{inspect:true});assert.equal(result.inspectionOnly,true);assert.equal(result.phase,'ready');assert.equal(result.customerMessagesSent,0);
 assert.equal(JSON.stringify({values:[...x.values],notes:x.notes,queue:[...x.queue],contacts:x.contacts,snapshots:x.snapshots}),before);
});
test('a manual hold does not block the next customer message or replay the old event',async()=>{
 const x=setup(),first=await x.w.prepare(event),key=JSON.parse(first.plan_json).job_key;
 await x.w.authorize(key);
 await x.w.finish({leadId:DUMMY,eventId:event.eventId,contactId:first.contact_id,reply:candidate.reply,yelpSuccess:true});
 x.contacts[0].tags.push('lux-yelp-human');
 x.queue.set(DUMMY,{id:'yelp:'+DUMMY,revision:4,automationEligible:false,status:'open',history:[{action:'human-replied-in-yelp',account:'yelp-human'}]});
 const calls=x.calls();
 assert.equal((await x.w.prepare(event)).action,'stop');
 assert.equal(x.calls(),calls);
 const next=await x.w.prepare({...event,eventId:'qsK8RLu_MHeXnI8asucXNA',text:'How much is ceramic coating?'});
 assert.equal(next.action,'reply');
 assert.equal(x.contacts[0].tags.includes('lux-yelp-human'),false);
 assert.equal(x.queue.get(DUMMY).automationEligible,true);
 assert.equal(x.queue.get(DUMMY).history.at(-1).action,'release-accidental-hold');
 assert.equal((await x.w.prepare({...event,eventId:'qsK8RLu_MHeXnI8asucXNA',text:'How much is ceramic coating?'})).plan_json,next.plan_json);
});
test('explicit pause stops the next message and resume allows the one after it',async()=>{
 const x=setup(),first=await x.w.prepare(event);
 await x.w.authorize(JSON.parse(first.plan_json).job_key);
 await x.w.finish({leadId:DUMMY,eventId:event.eventId,contactId:first.contact_id,reply:candidate.reply,yelpSuccess:true});
 x.contacts[0].tags.push('lux-yelp-paused');
 x.queue.set(DUMMY,{botPaused:true,history:[{action:'pause-bot',account:'Serkan'}],revision:1});
 const calls=x.calls();
 assert.equal((await x.w.prepare({...event,eventId:'during-pause',text:'Hello?'})).action,'stop');
 assert.equal(x.calls(),calls);
 assert.ok(x.contacts[0].tags.includes('lux-yelp-paused'));
 assert.equal((await x.w.prepare({...event,eventId:'during-pause',text:'Hello?'})).action,'stop');
 x.contacts[0].tags=x.contacts[0].tags.filter(t=>t!=='lux-yelp-paused');
 x.queue.set(DUMMY,{botPaused:false,history:[{action:'pause-bot'},{action:'resume-bot'}],revision:2});
 assert.equal((await x.w.prepare({...event,eventId:'after-resume',text:'Still there?'})).action,'reply');
});
test('an opt-out stays stopped while an accidental human tag is removed',async()=>{
 const x=setup();await x.w.prepare(event);
 x.contacts[0].tags.push('lux-yelp-stop','lux-yelp-human');
 const calls=x.calls();
 assert.equal((await x.w.prepare({...event,eventId:'after-stop',text:'Never mind'})).action,'stop');
 assert.equal(x.calls(),calls);
 assert.ok(x.contacts[0].tags.includes('lux-yelp-stop'));
 assert.equal(x.contacts[0].tags.includes('lux-yelp-human'),false);
});
test('cancelling a draft while it is being written does not block the next customer message',async()=>{
 let started,release;const startedP=new Promise(r=>{started=r;}),gate=new Promise(r=>{release=r;});
 const x=setup({produce:async()=>{started();await gate;return {status:'awaiting_human_review',candidate,attempts:[{review:{pass:true,failures:[]}}]};}});
 const pending=x.w.prepare(event);await startedP;
 const job=[...x.values.values()].find(v=>v.phase==='preparing');assert.ok(job);job.phase='cancelled';release();
 assert.equal((await pending).action,'stop');
 assert.equal((await x.w.prepare({...event,eventId:'next-after-manual',text:'What about ceramic?'})).action,'reply');
});
test('a send already in flight is not cancelled, and a duplicate receipt is not a second send',async()=>{
 const x=setup(),p=await x.w.prepare(event),key=JSON.parse(p.plan_json).job_key;
 assert.equal((await x.w.authorize(key)).action,'reply');
 await assert.rejects(x.w.prepare({...event,eventId:'during-send',text:'One more thing'}),/already being delivered/);
 const receipt={leadId:DUMMY,eventId:event.eventId,contactId:p.contact_id,reply:candidate.reply,yelpSuccess:true};
 assert.equal((await x.w.finish(receipt)).recorded,true);
 assert.equal((await x.w.finish(receipt)).duplicate,true);
 assert.equal((await x.w.prepare(event)).action,'stop');
 assert.equal((await x.store.get(key)).phase,'sent');
});
test('older failed events do not cancel the latest turn, and a newer one still does',async()=>{
 const lead='G0VjcalVINKMtwAPoNHicQ';
 const hello={businessId:BUSINESS,leadId:lead,eventId:'Uz-nCSt_ncKncQfXhYvLrg',userType:'CONSUMER',text:'Hello?',at:'2026-12-03T19:49:00.000Z'};
 const older=[{eventId:'9nyUnQ5psnUZiEgWpfs-oQ',text:'Can you tint the front doors?',at:'2026-12-03T16:19:00.000Z',receivedAt:'2026-12-03T20:05:00.000Z',phase:'failed'},{eventId:'4JGjcb-Yo6D58cqrb3xTaA',text:'What about the rear?',at:'2026-12-03T18:10:00.000Z',receivedAt:'2026-12-03T20:06:00.000Z',phase:'cancelled'}];
 assert.equal('agent-job:'+createHash('sha256').update(JSON.stringify([BUSINESS,lead,hello.eventId])).digest('hex'),'agent-job:5810b065952479a655f3bd5b51a45237de509f5e34bd87fc0a010b4d45eb0d2e');
 let seen=[],drafts=0;
 const x=setup({mode:'production',produce:async({messages})=>{drafts++;seen=messages.map(m=>m.content);return {status:'awaiting_human_review',candidate,attempts:[{review:{pass:true,failures:[]}}]};}});
 for(const ev of older){
  await x.store.acceptIncoming({...hello,...ev});
  const key='agent-job:'+createHash('sha256').update(JSON.stringify([BUSINESS,lead,ev.eventId])).digest('hex');
  x.values.set(key,{key,leadId:lead,eventId:ev.eventId,phase:ev.phase,reply:'Sunday at 3 p.m. works.',fingerprint:'stale'});
 }
 const heldKey='agent-job:'+createHash('sha256').update(JSON.stringify([BUSINESS,lead,hello.eventId])).digest('hex');
 x.values.set(heldKey,{key:heldKey,leadId:lead,eventId:hello.eventId,phase:'held',reply:'Sunday at 3 p.m. works.',fingerprint:'stale'});
 assert.equal((await x.w.prepare(hello)).action,'stop');
 assert.equal(x.calls(),0);
 x.values.delete(heldKey);
 const prepared=await x.w.prepare(hello);
 assert.equal(prepared.action,'reply');
 assert.equal(JSON.parse(prepared.plan_json).reply,candidate.reply);
 assert.notEqual(JSON.parse(prepared.plan_json).reply,'Sunday at 3 p.m. works.');
 assert.deepEqual(seen,['Can you tint the front doors?','What about the rear?','Hello?']);
 const key=JSON.parse(prepared.plan_json).job_key;
 assert.equal((await x.w.authorize(key)).action,'reply');
 await x.w.finish({leadId:lead,eventId:hello.eventId,contactId:prepared.contact_id,reply:candidate.reply,yelpSuccess:true});
 x.values.delete('agent-job:'+createHash('sha256').update(JSON.stringify([BUSINESS,lead,older[0].eventId])).digest('hex'));
 const late=await x.w.prepare({...hello,eventId:older[0].eventId,text:older[0].text,at:older[0].at});
 assert.equal(late.action,'stop');
 assert.equal(drafts,1);
 const second=setup({mode:'production'});
 const first=await second.w.prepare(hello);
 await second.store.acceptIncoming({...hello,eventId:'9nyUnQ5psnUZiEgWpfs-oQ',text:'Late copy of the morning message',at:'2026-12-03T16:19:00.000Z',receivedAt:new Date(Date.now()+60000).toISOString()});
 assert.equal((await second.w.authorize(JSON.parse(first.plan_json).job_key)).reply,candidate.reply);
 const third=setup({mode:'production'});
 const current=await third.w.prepare(hello);
 await third.store.acceptIncoming({...hello,eventId:'after-hello',text:'Actually I need tomorrow morning',at:'2026-12-03T20:20:00.000Z',receivedAt:'2026-12-03T20:20:00.000Z'});
 assert.equal((await third.w.authorize(JSON.parse(current.plan_json).job_key)).action,'stop');
 assert.equal((await third.store.get(JSON.parse(current.plan_json).job_key)).phase,'held');
});
test('a new Yelp lead stores the display name, and a later message fills only blank contact fields',async()=>{
 const x=setup();
 const created=await x.w.prepare({...event,customerName:'Jeff D.',text:'How much is a roof wrap?'});
 assert.equal(created.action,'reply');
 assert.equal(x.contacts.length,1);
 assert.equal(x.contacts[0].firstName,'Jeff');
 assert.equal(x.contacts[0].lastName,'D.');
 assert.notEqual(x.contacts[0].lastName,DUMMY);
 assert.equal(x.contacts[0].yelpLeadId,undefined);
 assert.ok(x.contacts[0].tags.some(tag=>tag.startsWith('lux-yelp-id-')));
 await x.w.prepare({...event,eventId:'phone-later',text:'My number is 703-555-0100.'});
 assert.equal(x.contacts.length,1);
 assert.equal(x.contacts[0].phone,'+17035550100');
 assert.equal(x.contacts[0].firstName,'Jeff');
});
test('the same event and a second inquiry do not create another contact',async()=>{
 const x=setup();
 await x.w.prepare({...event,customerName:'Jeff D.'});
 await x.w.prepare({...event,customerName:'Jeff D.'});
 await x.w.prepare({...event,eventId:'second-inquiry',customerName:'Jeff D.',text:'Another question about the roof.'});
 assert.equal(x.contacts.length,1);
});
test('a manually corrected name is preserved and a conflicting phone is not merged',async()=>{
 const {createHash}=await import('node:crypto');
 const leadTag='lux-yelp-'+createHash('sha256').update(DUMMY).digest('hex').slice(0,24);
 const manual=setup();
 manual.contacts.push({id:'kept',firstName:'Jeffrey',lastName:'Dale',phone:'+17035550111',email:'jeff@example.com',dnd:true,locationId:LOCATION,tags:[leadTag,'lux-yelp-ai']});
 await manual.w.prepare({...event,customerName:'Jeff D.',customerPhone:'703-555-0100'});
 assert.equal(manual.contacts.length,1);
 assert.equal(manual.contacts[0].firstName,'Jeffrey');
 assert.equal(manual.contacts[0].lastName,'Dale');
 assert.equal(manual.contacts[0].phone,'+17035550111');
 const conflict=setup();
 conflict.contacts.push({id:'other',firstName:'Pat',lastName:'Lee',phone:'+17035550100',email:'',locationId:LOCATION,tags:['lux-yelp-someone-else']});
 await conflict.w.prepare({...event,customerPhone:'703-555-0100'});
 assert.equal(conflict.contacts.length,1);
 assert.equal(conflict.contacts[0].id,'other');
 assert.equal(conflict.contacts[0].phone,'+17035550100');
 assert.equal(conflict.contacts[0].firstName,'Pat');
 assert.ok(conflict.contacts[0].tags.includes(leadTag));
});
test('appointment collection asks for the service before contact details and never confirms a booking',async()=>{
 const ask=setup();
 const both=await ask.w.prepare({...event,eventId:'appt-both',text:'Can I come in Saturday at 10am?'});
 assert.equal(both.action,'reply');
 assert.match(JSON.parse(both.plan_json).reply,/Which service should I schedule/);
 assert.equal(ask.calls(),2);
 assert.ok(ask.prompts.some(prompt=>prompt.includes('LUX_INTERPRET_V1')));
 assert.ok(ask.prompts.some(prompt=>prompt.includes('LUX_SCHEDULE_REPLY_V1')));
 assert.equal(ask.snapshots.at(-1).status,'Needs to schedule');
 assert.equal(ask.snapshots.at(-1).schedule.booked,false);
 assert.equal(ask.control.posts||0,0);
 const job=await ask.store.get(JSON.parse(both.plan_json).job_key);
 assert.equal(job.obligation,'customer');
 const one=setup();
 const emailOnly=await one.w.prepare({...event,eventId:'appt-email',text:'I want an appointment. Call me at 703-555-0100.'});
 assert.match(JSON.parse(emailOnly.plan_json).reply,/Which service should I schedule/);
 assert.equal(one.contacts[0].phone,'+17035550100');
 assert.equal(one.control.posts||0,0);
 const ready=setup();
 const checked=await ready.w.prepare({...event,eventId:'appt-ready',text:'Please schedule Saturday. My number is 703-555-0100 and my email is jeff@example.com.'});
 assert.match(JSON.parse(checked.plan_json).reply,/Which service should I schedule/);
 assert.equal((await ready.store.get(JSON.parse(checked.plan_json).job_key)).obligation,'customer');
 assert.equal(ready.snapshots.at(-1).schedule.booked,false);
 assert.equal(ready.calls(),2);
 const refused=setup();
 await refused.w.prepare({...event,eventId:'appt-ask',text:'Can I book Saturday?'});
 const declined=await refused.w.prepare({...event,eventId:'appt-no',text:"I'd rather not share my phone or email."});
 assert.match(JSON.parse(declined.plan_json).reply,/Which service should I schedule/);
 assert.equal(refused.contacts[0].phone,undefined);
 assert.equal(refused.contacts[0].email,undefined);
 assert.match(refused.snapshots.at(-1).schedule.detail,/declined/);
});
test('a ceramic intake form is priced instead of a scheduling acknowledgment',async()=>{
 const form=['What is your location postcode?|22192','What is your availability status?|FLEXIBLE','What kind of service are you looking for?|Protection','What kind of car do you have?|Hyundai','What model and year is your vehicle?|2026 palisade calligraphy','What type of protective material would you like to use?|Ceramic coating','Do you want clay bar cleaning prior to paint protection being applied?|Yes'].map(row=>{const [q,a]=row.split('|');return `Question: ${q}\nAnswer: ${a}`;}).join('\n\n');
 const x=setup();
 const p=await x.w.prepare({...event,eventId:'leslie-form',text:form});
 assert.equal(p.action,'reply');
 assert.equal(JSON.parse(p.plan_json).reply,candidate.reply);
 assert.equal(x.calls(),2);
 assert.doesNotMatch(JSON.parse(p.plan_json).reply,/Let me check that for you/);
 const visit=await x.w.prepare({...event,eventId:'visit-question',text:'Can I come in tomorrow afternoon?'});
 assert.match(JSON.parse(visit.plan_json).reply,/phone number and email/i);
 assert.equal(x.calls(),4);
 assert.equal(visit.action,'reply');
 assert.equal(JSON.parse(visit.plan_json).reply.includes('booked'),false);
});
test('a quote comes before calendar action until the customer asks for openings',async()=>{
 const quote='I need ceramic coating after the holidays, around mid-January. Do you need to see the vehicle for a firm quote?';
 const contact='My number is 202-555-0134 and my email is customer@example.com.';
 const timing='It has to be mid-January or later.';
 const dropOff="I'd drop it off.";
 const repeatQuote='Before I commit to a date, I need a total price.';
 const check='Can you check what is open on Saturday anyway?';
 const staffQuestion='Does the shop need to see the truck for a firm quote?';
 const replies=new Map([
  [quote,"We'll check if we can give you a firm quote without a visit."],
  [contact,'Thanks for sending that over.'],
  [timing,'Got it, mid-January or later.'],
  [dropOff,'Sounds good.'],
  [repeatQuote,"We’re still checking the total."],
 ]);
 const alerts=[];
 const x=setup({mode:'production',now:()=> '2026-12-12T17:06:00.000Z',onStaffCheck:job=>alerts.push(job),produce:async({messages,quoteFirst,pendingQuoteCheck})=>{
  const latest=messages.at(-1).content;
  assert.equal(quoteFirst,true);
  assert.equal(pendingQuoteCheck,latest===quote?'':staffQuestion);
  return {
   status:'awaiting_human_review',
   candidate:{...candidate,reply:replies.get(latest),staffQuestion:latest===quote||latest===repeatQuote?staffQuestion:'',evidence:[]},
   attempts:[{review:{pass:true,failures:[]}}],
  };
 }});
 x.control.interpret=async messages=>{
  const {conversation,saved}=JSON.parse(messages.at(-1).content);
  const latest=conversation.at(-1).content;
  if(latest===quote)return JSON.stringify({
   scheduling:true,asksPrice:true,service:{key:'ceramic',evidence:'ceramic coating'},
   quoteBeforeVisit:'Do you need to see the vehicle for a firm quote?',
   preference:{date:'2027-01-15',evidence:'mid-January'},
  });
  if(latest===contact){
   assert.equal(saved.preference.date,'2027-01-15');
   return JSON.stringify({
    scheduling:true,
    phone:{value:'202-555-0134',whose:'customer',evidence:'202-555-0134'},
    email:{value:'customer@example.com',whose:'customer',evidence:'customer@example.com'},
   });
  }
  if(latest===timing)return JSON.stringify({scheduling:true,preference:{changeOfMind:true,evidence:timing}});
  if(latest===dropOff)return JSON.stringify({scheduling:true});
  if(latest===repeatQuote)return JSON.stringify({scheduling:true,asksPrice:true,quoteBeforeVisit:repeatQuote});
  assert.equal(latest,check);
  return JSON.stringify({calendarRequest:check,availability:{intent:'browse',service:'ceramic',windows:[{date:'2026-12-19'}]}});
 };
 const lead={...event,leadId:'january-quote-test'};
 for(const [index,[message,reply]] of [...replies].entries()){
  const eventId='quote-turn-'+index;
  const prepared=await x.w.prepare({...lead,eventId,text:message});
  assert.equal(prepared.action,'reply');
  const plan=JSON.parse(prepared.plan_json);
  assert.equal(plan.reply,reply);
  assert.equal((await x.store.get(plan.job_key)).obligation,'lux');
  assert.equal((await x.w.authorize(plan.job_key)).action,'reply');
  await x.w.finish({leadId:lead.leadId,eventId,contactId:prepared.contact_id,reply,yelpSuccess:true});
 }
 assert.deepEqual(alerts.map(job=>job.staffQuestion),[staffQuestion]);
 assert.deepEqual(x.apiLog.filter(call=>call.path.startsWith('/calendars/')),[]);
 const saved=await x.store.get('lead-state:'+lead.leadId);
 assert.equal(saved.verified.preference,null);
 assert.equal(saved.verified.phone,'+12025550134');
 assert.equal(saved.verified.email,'customer@example.com');

 x.control.freeSlots={'2026-12-19':{slots:['2026-12-19T15:00:00.000Z']}};
 const openings=await x.w.prepare({...lead,eventId:'check-after-quote',text:check});
 assert.match(JSON.parse(openings.plan_json).reply,/10:00 AM/);
 assert.ok(x.apiLog.some(call=>call.path.includes('/calendars/'+SERVICES.ceramic.calendarId+'/free-slots')));
 assert.equal(x.control.posts||0,0);
});
test('a chosen tint time is booked once, and a duplicate event does not create another appointment',async()=>{
 const clock='2026-12-09T15:00:00.000Z';
 const x=setup({now:()=>clock});
 const offer=await x.w.prepare({...event,eventId:'tint-ask',text:'I need window tint on Saturday at 10am. My number is 703-555-0100 and my email is jeff@example.com.'});
 assert.match(JSON.parse(offer.plan_json).reply,/Should I book that/);
 assert.equal(x.calls(),2);
 assert.ok(x.prompts.some(prompt=>prompt.includes('LUX_INTERPRET_V1')&&prompt.includes('window tint')));
 assert.ok(x.prompts.some(prompt=>prompt.includes('LUX_SCHEDULE_REPLY_V1')));
 assert.equal(x.control.posts||0,0);
 const booked=await x.w.prepare({...event,eventId:'tint-yes',text:'Yes, book that.'});
 const reply=JSON.parse(booked.plan_json).reply;
 assert.match(reply,/You're booked/);
 assert.doesNotMatch(reply,/not a promise the work will be finished|Yelp chat is your confirmation|this chat is the confirmation/i);
 assert.doesNotMatch(reply,/email or text|text message|confirmation email/i);
 assert.equal(x.control.posts,1);
 assert.equal(x.control.appointments[0].toNotify,false);
 assert.equal(x.control.appointments[0].description,'luxPurpose=drop_off');
 assert.equal(x.control.appointments[0].calendarId,SERVICES.tint.calendarId);
 assert.equal(x.snapshots.at(-1).status,'Appointment booked');
 assert.equal(x.snapshots.at(-1).schedule.booked,true);
 assert.equal(x.snapshots.at(-1).schedule.appointment.id,'appt-1');
 assert.equal((await x.store.get(JSON.parse(booked.plan_json).job_key)).obligation,'lux');
 await x.w.prepare({...event,eventId:'tint-yes',text:'Yes, book that.'});
 assert.equal(x.control.posts,1);
});
test('an unavailable time offers alternatives and a failed or uncertain write is not a confirmation',async()=>{
 const clock='2026-12-09T15:00:00.000Z';
 const closed=setup({now:()=>clock});
 const alternative=await closed.w.prepare({...event,eventId:'tint-late',text:'Window tint Saturday at 4:30pm. My number is 703-555-0100 and my email is jeff@example.com.'});
 assert.match(JSON.parse(alternative.plan_json).reply,/isn't open/);
 assert.equal(closed.control.posts||0,0);
 const missed=setup({now:()=>clock});
 await missed.w.prepare({...event,eventId:'tint-ask',text:'Window tint Saturday at 10am. My number is 703-555-0100 and my email is jeff@example.com.'});
 missed.control.appointmentMode='timeout';
 const uncertain=await missed.w.prepare({...event,eventId:'tint-yes',text:'Yes.'});
 assert.match(JSON.parse(uncertain.plan_json).reply,/couldn't confirm/);
 assert.doesNotMatch(JSON.parse(uncertain.plan_json).reply,/you're booked/i);
 assert.equal(missed.snapshots.at(-1).status,'Booking unconfirmed');
 assert.equal(missed.snapshots.at(-1).schedule.booked,false);
 assert.equal(missed.control.posts,2);
 const denied=setup({now:()=>clock});
 await denied.w.prepare({...event,eventId:'tint-ask',text:'Window tint Saturday at 10am. My number is 703-555-0100 and my email is jeff@example.com.'});
 denied.control.appointmentMode='denied';
 const failed=await denied.w.prepare({...event,eventId:'tint-yes',text:'Yes.'});
 assert.match(JSON.parse(failed.plan_json).reply,/couldn't book/);
 assert.match(denied.snapshots.at(-1).schedule.detail,/calendars\/events.write/);
 assert.equal(denied.snapshots.at(-1).schedule.booked,false);
 const recovered=setup({now:()=>clock});
 await recovered.w.prepare({...event,eventId:'tint-ask',text:'Window tint Saturday at 10am. My number is 703-555-0100 and my email is jeff@example.com.'});
 recovered.control.appointmentMode='timeout-created';
 const found=await recovered.w.prepare({...event,eventId:'tint-yes',text:'Yes.'});
 assert.match(JSON.parse(found.plan_json).reply,/You're booked/);
 assert.equal(recovered.snapshots.at(-1).schedule.appointment.id,'appt-reconciled');
 assert.equal(recovered.control.posts,1);
});
test('a wrap visit is a vinyl consultation and a price question is still priced',async()=>{
 const clock='2026-12-09T15:00:00.000Z';
 const priced=setup({now:()=>clock});
 await priced.w.prepare({...event,eventId:'price-only',text:'How much is a roof wrap?'});
 assert.equal(priced.calls(),2);
 assert.equal(priced.control.posts||0,0);
 const visit=setup({now:()=>clock});
 const offer=await visit.w.prepare({...event,eventId:'wrap-visit',text:'How much is a roof wrap, and can I come in Saturday at 10am? My number is 703-555-0100 and my email is jeff@example.com.'});
 const reply=JSON.parse(offer.plan_json).reply;
 assert.equal(visit.calls(),3);
 assert.ok(visit.prompts.some(prompt=>prompt.includes('LUX_INTERPRET_V1')));
 assert.ok(visit.prompts.some(prompt=>prompt.includes('LUX_SCHEDULE_REPLY_V1')));
 assert.match(reply,/\$400/);
 assert.match(reply,/consultation/);
 assert.equal(visit.control.posts||0,0);
 assert.equal(visit.control.appointments,undefined);
});
test('the labeled phone and email are kept, including when a link repeats the number',async()=>{
 const clock='2026-12-09T15:00:00.000Z';
 const exact='phone: 4044572790\nemail: aniketmaj21@gmail.com';
 const linked='phone: 4044572790\n4044572790\nemail: aniketmaj21@gmail.com';
 for(const text of [exact,linked]){
  const x=setup({now:()=>clock});
  const asked=await x.w.prepare({...event,eventId:'tint-ask',text:'I need window tint on Saturday at 10am'});
  assert.match(JSON.parse(asked.plan_json).reply,/phone number and email/i);
  assert.equal(x.contacts[0].phone,undefined);
  const details=await x.w.prepare({...event,eventId:'details',text});
  const reply=JSON.parse(details.plan_json).reply;
  assert.equal(x.contacts[0].phone,'+14044572790');
  assert.equal(x.contacts[0].email,'aniketmaj21@gmail.com');
  assert.match(reply,/Should I book that/);
  assert.doesNotMatch(reply,/phone number for your appointment/i);
  assert.equal(x.control.posts||0,0);
  assert.ok(x.prompts.some(prompt=>prompt.includes('LUX_INTERPRET_V1')&&prompt.includes('4044572790')));
  assert.ok(x.prompts.some(prompt=>prompt.includes('LUX_SCHEDULE_REPLY_V1')));
 }
});
test('separate messages, a correction, and a third-party number stay distinct',async()=>{
 const clock='2026-12-09T15:00:00.000Z';
 const split=setup({now:()=>clock});
 await split.w.prepare({...event,eventId:'tint',text:'I need window tint on Saturday at 10am'});
 await split.w.prepare({...event,eventId:'phone',text:'phone: (404) 457-2790'});
 const emailed=await split.w.prepare({...event,eventId:'mail',text:'email: aniketmaj21@gmail.com'});
 assert.equal(split.contacts[0].phone,'+14044572790');
 assert.equal(split.contacts[0].email,'aniketmaj21@gmail.com');
 assert.doesNotMatch(JSON.parse(emailed.plan_json).reply,/phone number/i);
 assert.match(JSON.parse(emailed.plan_json).reply,/Should I book that/);
 const corrected=setup({now:()=>clock});
 corrected.control.interpret=async messages=>{
  const body=JSON.parse(messages.at(-1).content);
  const latest=body.conversation.filter(message=>message.role==='user').at(-1).content;
  if(latest.includes('4044572790'))return JSON.stringify({scheduling:true,phone:{value:'4044572790',whose:'customer',evidence:'4044572790',correction:true},service:{key:'tint',evidence:'window tint'},preference:{date:'2026-12-12',time:'10:00',evidence:'Saturday at 10am'}});
  return JSON.stringify(mockInterpret(messages));
 };
 await corrected.w.prepare({...event,eventId:'first',text:'Window tint Saturday at 10am. My number is 703-555-0100 and my email is jeff@example.com.'});
 const changed=await corrected.w.prepare({...event,eventId:'second',text:'Actually use 4044572790 instead. Window tint Saturday at 10am.'});
 assert.equal(corrected.contacts[0].phone,'+14044572790');
 assert.match(JSON.parse(changed.plan_json).reply,/Should I book that|10:00/);
 const other=setup({now:()=>clock});
 other.control.interpret=async()=>JSON.stringify({scheduling:true,phone:{value:'4044572790',whose:'other',evidence:"my wife's number is 4044572790"},service:{key:'tint',evidence:'window tint'},preference:{date:'2026-12-12',time:'10:00',evidence:'Saturday at 10am'}});
 const reply=JSON.parse((await other.w.prepare({...event,eventId:'wife',text:"Window tint Saturday at 10am. my wife's number is 4044572790"})).plan_json).reply;
 assert.equal(other.contacts[0].phone,undefined);
 assert.match(reply,/Whose number/i);
 assert.equal(other.snapshots.at(-1).schedule.diagnostics.kind,'ambiguous-information');
 assert.equal(other.control.posts||0,0);
});
test('an existing contact is reused, and phone and email on different people are not merged',async()=>{
 const clock='2026-12-09T15:00:00.000Z';
 const {createHash}=await import('node:crypto');
 const leadTag='lux-yelp-'+createHash('sha256').update(DUMMY).digest('hex').slice(0,24);
 const reuse=setup({now:()=>clock});
 reuse.contacts.push({id:'known',firstName:'Aniket',lastName:'M',phone:'+14044572790',email:'aniketmaj21@gmail.com',dnd:true,locationId:LOCATION,tags:['lux-yelp-other-lead']});
 const offered=await reuse.w.prepare({...event,eventId:'known',text:'Window tint Saturday at 10am.\nphone: 4044572790\nemail: aniketmaj21@gmail.com'});
 assert.equal(reuse.contacts.length,1);
 assert.equal(reuse.contacts[0].id,'known');
 assert.equal(reuse.contacts[0].dnd,true);
 assert.ok(reuse.contacts[0].tags.includes(leadTag));
 assert.ok(reuse.contacts[0].tags.includes('lux-yelp-other-lead'));
 assert.match(JSON.parse(offered.plan_json).reply,/Should I book that/);
 assert.doesNotMatch(JSON.parse(offered.plan_json).reply,/phone number for your appointment/i);
 const clash=setup({now:()=>clock});
 clash.contacts.push({id:'phone-person',firstName:'Pat',phone:'+14044572790',email:'pat@example.com',dnd:true,locationId:LOCATION,tags:['keep-me']});
 clash.contacts.push({id:'email-person',firstName:'Sam',phone:'+17035550199',email:'aniketmaj21@gmail.com',locationId:LOCATION,tags:['keep-me-too']});
 const conflicted=await clash.w.prepare({...event,eventId:'clash',text:'Window tint Saturday at 10am.\nphone: 4044572790\nemail: aniketmaj21@gmail.com'});
 assert.equal(clash.contacts.length,3);
 assert.equal(clash.contacts[0].phone,'+14044572790');
 assert.equal(clash.contacts[0].email,'pat@example.com');
 assert.equal(clash.contacts[0].dnd,true);
 assert.equal(clash.contacts[1].email,'aniketmaj21@gmail.com');
 assert.equal(clash.contacts[2].phone,undefined);
 assert.equal(clash.contacts[2].email,undefined);
 assert.ok(clash.contacts[2].identityConflicts.some(item=>/different GoHighLevel contacts/i.test(item.reason)));
 assert.notEqual(clash.snapshots.at(-1).schedule.diagnostics.kind,'contact-conflict');
 assert.equal(clash.snapshots.at(-1).schedule.identityConflict.phoneContactId,'phone-person');
 assert.equal(clash.snapshots.at(-1).schedule.identityConflict.emailContactId,'email-person');
 assert.doesNotMatch(JSON.parse(conflicted.plan_json).reply,/phone number for your appointment|different customer records|which record|which one/i);
 assert.match(JSON.parse(conflicted.plan_json).reply,/Should I book that|10:00|open/i);
 assert.equal(clash.control.posts||0,0);
});
test('a mapped lead keeps going when phone and email match other people, and a past day is not booked',async()=>{
 const clock='2026-12-08T15:00:00.000Z';
 const lead='mappedlead01';
 const leadTag='lux-yelp-'+createHash('sha256').update(lead).digest('hex').slice(0,24);
 const x=setup({mode:'production',now:()=>clock});
 x.contacts.push(
  {id:'mapped',firstName:'Pat',lastName:'Lee',phone:'+12025550134',email:'pat@example.com',dnd:true,locationId:LOCATION,tags:[leadTag,'lux-yelp-ai','lux-yelp-id-'+lead]},
  {id:'phone-person',firstName:'Other',phone:'+12025550134',email:'other-phone@example.com',dnd:true,locationId:LOCATION,tags:['keep-phone']},
  {id:'email-person',firstName:'Else',phone:'+17035550199',email:'pat@example.com',locationId:LOCATION,tags:['keep-email']},
 );
 x.control.interpret=async()=>JSON.stringify({scheduling:true,service:{key:'tint',evidence:'window tint'},phone:{value:'202-555-0134',whose:'customer',evidence:'202-555-0134'},email:{value:'pat@example.com',whose:'customer',evidence:'pat@example.com'},preference:{date:'2026-12-06',time:'14:00',evidence:'December 6 at 2 PM',flexible:false}});
 x.control.replyModel=async()=>JSON.stringify({reply:"You're booked for December 6 at 2 PM."});
 const base={businessId:BUSINESS,leadId:lead,userType:'CONSUMER',customerName:'Pat L.'};
 const replies=[];
 for(const [eventId,text] of [['past','Window tint on December 6 at 2 PM. phone: 202-555-0134 email: pat@example.com'],['hello','hello?'],['choice','this one']]){
  const turned=await x.w.prepare({...base,eventId,text});
  replies.push(JSON.parse(turned.plan_json).reply);
 }
 for(const reply of replies){
  assert.match(reply,/already passed/i);
  assert.match(reply,/what day works/i);
  assert.doesNotMatch(reply,/booked|appointment|which one|different record|different customer|GoHighLevel/i);
 }
 assert.equal(replies[1],replies[2]);
 assert.equal(x.contacts.map(contact=>contact.id).join(','),'mapped,phone-person,email-person');
 assert.equal(x.snapshots.at(-1).contactId,'mapped');
 assert.equal(x.contacts[0].phone,'+12025550134');
 assert.equal(x.contacts[0].email,'pat@example.com');
 assert.equal(x.contacts[0].dnd,true);
 assert.equal(x.contacts[1].email,'other-phone@example.com');
 assert.equal(x.contacts[1].tags.includes(leadTag),false);
 assert.equal(x.contacts[2].phone,'+17035550199');
 assert.equal(x.contacts[2].tags.includes(leadTag),false);
 assert.ok(x.contacts[0].identityConflicts.some(item=>item.phoneContactId==='phone-person'&&item.emailContactId==='email-person'));
 assert.equal(x.control.posts||0,0);
 const saved=JSON.parse(Buffer.from(x.notes.at(-1).body.split('LUX_YELP_STATE_V1:')[1],'base64').toString());
 assert.equal(saved.verified.preference,null);
 assert.equal(saved.verified.phone,'+12025550134');
 assert.equal(saved.verified.email,'pat@example.com');
 assert.equal(saved.schedule.booked,false);
 assert.equal(saved.schedule.appointment,null);
});
test('a duplicate contact create is stored without the conflicting fields and the visit still continues',async()=>{
 const clock='2026-12-09T15:00:00.000Z';
 const x=setup({now:()=>clock});
 x.control.duplicateContact=1;
 const turned=await x.w.prepare({...event,eventId:'dup',text:'Window tint Saturday at 10am. My number is 703-555-0100 and my email is jeff@example.com.'});
 assert.equal(x.contacts.length,1);
 assert.equal(x.contacts[0].phone,undefined);
 assert.equal(x.contacts[0].email,undefined);
 assert.match(x.contacts[0].identityConflicts.map(item=>item.reason).join(' '),/duplicate/i);
 assert.doesNotMatch(JSON.parse(turned.plan_json).reply,/different record|which one|which record/i);
 assert.match(JSON.parse(turned.plan_json).reply,/Should I book that|10:00|open/i);
 assert.equal(x.control.posts||0,0);
});
test('a repeated event does not book twice, and a changed day is not the old slot',async()=>{
 const clock='2026-12-09T15:00:00.000Z';
 const x=setup({now:()=>clock});
 await x.w.prepare({...event,eventId:'tint',text:'Window tint Saturday at 10am. My number is 703-555-0100 and my email is jeff@example.com.'});
 await x.w.prepare({...event,eventId:'yes',text:'Yes, book that.'});
 await x.w.prepare({...event,eventId:'yes',text:'Yes, book that.'});
 assert.equal(x.control.posts,1);
 const moved=setup({now:()=>clock});
 moved.control.interpret=async messages=>{
  const latest=JSON.parse(messages.at(-1).content).conversation.filter(message=>message.role==='user').at(-1).content;
  if(/Sunday/.test(latest))return JSON.stringify({scheduling:true,preference:{date:'2026-12-13',time:'11:00',evidence:'Sunday at 11',changeOfMind:true},service:{key:'tint',evidence:'Window tint'}});
  return JSON.stringify(mockInterpret(messages));
 };
 await moved.w.prepare({...event,eventId:'tint',text:'Window tint Saturday at 10am. My number is 703-555-0100 and my email is jeff@example.com.'});
 const changed=await moved.w.prepare({...event,eventId:'sunday',text:'Actually Sunday at 11 works better. Window tint.'});
 assert.equal(moved.control.posts||0,0);
 assert.match(JSON.parse(changed.plan_json).reply,/No openings on 2026-12-13\./);
 assert.equal(moved.snapshots.at(-1).schedule.booked,false);
 assert.doesNotMatch(JSON.parse(changed.plan_json).reply,/you're booked/i);
});
test('a busy contact link does not create a duplicate contact',async()=>{
 const x=setup();
 const owner='contact-link:held';
 assert.equal(await x.store.acquire('contact-link:'+event.leadId,owner),true);
 await assert.rejects(x.w.prepare(event),/held for internal review/);
 assert.equal(x.contacts.length,0);
});
const RAV4='Bj2OpRoCPly1Fxiyycrxvw';
const rav4Form='Question: What kind of service are you looking for?\nAnswer: Vehicle wrapping\n\nQuestion: What kind of car do you have?\nAnswer: Toyota\n\nQuestion: What model and year is your vehicle?\nAnswer: RAV4';
function rav4State(x){return JSON.parse(Buffer.from(x.notes.at(-1).body.split('LUX_YELP_STATE_V1:')[1],'base64').toString());}
function rav4Interpret(messages){
 const body=JSON.parse(messages.at(-1).content);
 const users=body.conversation.filter(message=>message.role==='user').map(message=>message.content);
 const latest=users.at(-1)||'';
 const corpus=users.join('\n');
 const out={scheduling:true};
 const wrapping=corpus.match(/wrapping/i);
 if(wrapping)out.service={key:'vinyl',evidence:wrapping[0]};
 if(/saturday at 10/i.test(latest))out.preference={date:'2026-12-12',time:'10:00',evidence:'Saturday at 10'};
 const phone=latest.match(/703-555-0199/);
 if(phone)out.phone={value:phone[0],whose:'customer',evidence:phone[0]};
 const email=latest.match(/rav4\.visit@example\.com/i);
 if(email)out.email={value:email[0],whose:'customer',evidence:email[0]};
 return JSON.stringify(out);
}
test('the RAV4 wrapping reply keeps the OpenAI rejection instead of an empty reply',async()=>{
 const rejection="'messages' must contain the word 'json' in some form, to use 'response_format' of type 'json_object'.";
 const x=setup({mode:'production',now:()=>'2026-12-07T16:37:00.000Z',complete:async messages=>{
  const system=String(messages?.[0]?.content||'');
  if(system.includes('LUX_INTERPRET_V1'))return rav4Interpret(messages);
  throw Error(rejection);
 }});
 const turned=await x.w.prepare({businessId:BUSINESS,leadId:RAV4,eventId:'rav4-yes',userType:'CONSUMER',customerName:'Aniket M.',text:'yes',original:rav4Form});
 const reply=JSON.parse(turned.plan_json).reply;
 assert.equal(rav4State(x).verified.service,'vinyl');
 assert.match(reply,/consultation/i);
 assert.doesNotMatch(reply,/person at the shop will check the calendar/i);
 assert.doesNotMatch(x.snapshots.at(-1).schedule.detail,/The reply was empty/);
 assert.equal(x.snapshots.at(-1).schedule.diagnostics.kind,'missing-information');
 assert.equal(x.snapshots.at(-1).schedule.replyFailure.kind,'api-rejection');
 assert.match(x.snapshots.at(-1).schedule.replyFailure.summary, /word 'json'/);
 assert.doesNotMatch(x.snapshots.at(-1).schedule.detail,/Waiting for the service to schedule/);
 assert.equal(x.apiLog.some(call=>String(call.path).includes('/calendars/')),false);
 assert.equal(x.control.posts||0,0);
});
test('the RAV4 conversation collects the vinyl consultation and then reads availability without booking',async()=>{
 let clock='2026-12-07T16:30:00.000Z';
 const x=setup({mode:'production',now:()=>clock,complete:async messages=>{
  const system=String(messages?.[0]?.content||'');
  if(system.includes('LUX_INTERPRET_V1'))return rav4Interpret(messages);
  if(system.includes('LUX_SCHEDULE_REPLY_V1')){
   assert.match(system,/\bjson\b/i);
   const booking=JSON.parse(messages.at(-1).content).toolResult;
   if(booking.type==='need-time')return JSON.stringify({reply:`What day and time works for the ${booking.purpose}?`});
   if(booking.type==='need-contact')return JSON.stringify({reply:'What phone number and email should I use for the consultation?'});
   if(booking.type==='offer')return JSON.stringify({reply:`${booking.offers[0].label} is open for a ${booking.service} ${booking.purpose}. Should I book that?`});
   return JSON.stringify({reply:'Which detail is still missing for the consultation?'});
  }
  return JSON.stringify({action:'reply',reply:'A vinyl wrap for a similar vehicle starts around $400.',handoff:false,handoffReason:'',understood:{vehicle:'RAV4',request:'wrap',scope:'vehicle',missing:[]},evidence:[{quote:'Roof panel wrap is $400.',application:'comparable wrap'}]});
 }});
 const base={businessId:BUSINESS,leadId:RAV4,userType:'CONSUMER',customerName:'Aniket M.'};
 const form=await x.w.prepare({...base,eventId:'rav4-form',text:rav4Form});
 assert.equal(rav4State(x).verified.service,'vinyl');
 assert.match(JSON.parse(form.plan_json).reply,/\$400/);
 assert.doesNotMatch(JSON.parse(form.plan_json).reply,/day and time|drop it off|drop-off/i);
 clock='2026-12-07T16:37:00.000Z';
 const yes=await x.w.prepare({...base,eventId:'rav4-yes',text:'yes'});
 assert.equal(rav4State(x).verified.service,'vinyl');
 assert.match(JSON.parse(yes.plan_json).reply,/day and time/i);
 assert.match(JSON.parse(yes.plan_json).reply,/consultation/i);
 assert.doesNotMatch(JSON.parse(yes.plan_json).reply,/person at the shop will check the calendar/i);
 assert.doesNotMatch(x.snapshots.at(-1).schedule.detail,/Waiting for the service to schedule/);
 const timed=await x.w.prepare({...base,eventId:'rav4-time',text:'Saturday at 10am'});
 assert.match(JSON.parse(timed.plan_json).reply,/phone number and email/i);
 assert.equal(x.apiLog.some(call=>String(call.path).includes('/calendars/')),false);
 const details=await x.w.prepare({...base,eventId:'rav4-details',text:'Phone 703-555-0199. Email rav4.visit@example.com'});
 const reply=JSON.parse(details.plan_json).reply;
 assert.equal(rav4State(x).verified.service,'vinyl');
 assert.match(x.snapshots.at(-1).schedule.detail,/consultation/);
 assert.match(reply,/consultation/);
 assert.match(reply,/Should I book that/);
 assert.doesNotMatch(reply,/person at the shop will check the calendar/i);
 assert.ok(x.apiLog.some(call=>call.path==='/calendars/'+SERVICES.custom.calendarId));
 assert.ok(x.apiLog.some(call=>call.path.startsWith('/calendars/schedules/search')&&call.path.includes(SERVICES.custom.calendarId)));
 assert.equal(x.apiLog.some(call=>String(call.path).includes(SERVICES.vinyl.calendarId)),false);
 assert.equal(x.apiLog.some(call=>call.method==='POST'&&String(call.path).includes('/appointments')),false);
 assert.equal(x.control.posts||0,0);
});
test('a failed hours lookup does not confirm a booking, and the two errors stay separate',async()=>{
 const clock='2026-12-09T15:00:00.000Z';
 const iam=new Error('GHL GET /calendars/schedules/search returned 401');
 iam.status=401;
 iam.ghlMessage='This route is not yet supported by the IAM Service. Please update your IAM config.';
 const x=setup({now:()=>clock});
 x.control.scheduleError=iam;
 x.control.replyModel=async()=>JSON.stringify({reply:"You're booked for Saturday."});
 const turned=await x.w.prepare({...event,eventId:'hours',text:'Window tint Saturday at 10am. My number is 703-555-0100 and my email is jeff@example.com.'});
 const reply=JSON.parse(turned.plan_json).reply;
 const schedule=x.snapshots.at(-1).schedule;
 assert.equal(schedule.diagnostics.kind,'ghl-error');
 assert.match(schedule.detail,/not yet supported by the IAM/);
 assert.doesNotMatch(schedule.detail,/needs calendars\.readonly/);
 assert.equal(schedule.replyFailure.kind,'reply-guard');
 assert.match(schedule.replyFailure.summary,/appointment id/);
 assert.doesNotMatch(reply,/\bbooked\b|\breserved\b|all set/i);
 assert.match(reply,/haven't held a time/);
 assert.equal(x.control.posts||0,0);
});
function slotStamp(date, hour, minute){return `${date}T${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}:00-05:00`;}
function tintDay(date){const slots=[];for(let hour=9;hour<=16;hour++)for(const minute of [0,30])slots.push(slotStamp(date,hour,minute));return {[date]:{slots}};}
test('availability is read without a contact, and booking still waits for a choice and details',async()=>{
 const clock='2026-12-09T15:00:00.000Z';
 const x=setup({now:()=>clock});
 x.control.freeSlots=tintDay('2026-12-10');
 x.control.interpret=async messages=>{
  const latest=JSON.parse(messages.at(-1).content).conversation.filter(message=>message.role==='user').at(-1).content;
  if(/show me the rest/i.test(latest))return JSON.stringify({availability:{intent:'browse',service:'tint',showMore:true}});
  if(/ceramic coating instead/i.test(latest))return JSON.stringify({availability:{intent:'browse',service:'ceramic',windows:[{date:'2026-12-11'}]}});
  if(/book the 9:00/i.test(latest)&&/703-555-0100/i.test(latest))return JSON.stringify({scheduling:true,availability:{intent:'book'},service:{key:'tint',evidence:'window tint'},selection:{accept:true,time:'09:00',evidence:'9:00'},phone:{value:'703-555-0100',whose:'customer',evidence:'703-555-0100'},email:{value:'jeff@example.com',whose:'customer',evidence:'jeff@example.com'}});
  if(/book the 9:00/i.test(latest))return JSON.stringify({scheduling:true,availability:{intent:'book'},service:{key:'tint',evidence:'window tint'},selection:{accept:true,time:'09:00',evidence:'9:00'}});
  if(/tomorrow/i.test(latest))return JSON.stringify({availability:{intent:'browse',service:'tint',windows:[{date:'2026-12-10'}]}});
  return JSON.stringify(mockInterpret(messages));
 };
 const asked=await x.w.prepare({...event,eventId:'avail-tomorrow',text:"What's available tomorrow for window tint?"});
 const first=JSON.parse(asked.plan_json).reply;
 assert.match(first,/9:00 AM/);
 assert.doesNotMatch(first,/what time would you like/i);
 assert.equal(x.contacts.length,0);
 assert.equal(x.notes.length,0);
 assert.equal(x.control.posts||0,0);
 assert.equal(x.apiLog.some(call=>call.method==='POST'&&call.path==='/contacts/'),false);
 const slotCalls=x.apiLog.filter(call=>String(call.path).includes('/free-slots'));
 assert.equal(slotCalls.length,1);
 assert.ok(slotCalls[0].path.includes(SERVICES.tint.calendarId));
 assert.equal(x.apiLog.some(call=>String(call.path).includes(SERVICES.ceramic.calendarId)),false);
 assert.ok(x.apiLog.some(call=>String(call.path).includes('/calendars/events')&&String(call.path).includes(SERVICES.tint.calendarId)));
 assert.ok(x.apiLog.some(call=>String(call.path).includes('/calendars/events')&&String(call.path).includes(SERVICES.tintSpecial.calendarId)));
 const held=await x.w.prepare({...event,eventId:'avail-book',text:'Book the 9:00 one.'});
 assert.match(JSON.parse(held.plan_json).reply,/phone number and email/i);
 assert.equal(x.control.posts||0,0);
 const booked=await x.w.prepare({...event,eventId:'avail-details',text:'Book the 9:00 one. My number is 703-555-0100 and my email is jeff@example.com. Window tint.'});
 assert.match(JSON.parse(booked.plan_json).reply,/You're booked/);
 assert.equal(x.control.posts,1);
 assert.equal(x.control.appointments[0].calendarId,SERVICES.tint.calendarId);
 const paging=setup({now:()=>clock});
 paging.control.freeSlots=tintDay('2026-12-10');
 paging.control.interpret=async messages=>{
  const latest=JSON.parse(messages.at(-1).content).conversation.filter(message=>message.role==='user').at(-1).content;
  if(/show me the rest/i.test(latest))return JSON.stringify({availability:{intent:'browse',service:'tint',showMore:true}});
  return JSON.stringify({availability:{intent:'browse',service:'tint',windows:[{date:'2026-12-10'}]}});
 };
 await paging.w.prepare({...event,eventId:'page-1',text:"What's available tomorrow for window tint?"});
 const beforeMore=paging.apiLog.length;
 const more=await paging.w.prepare({...event,eventId:'page-2',text:'Show me the rest of the times.'});
 assert.match(JSON.parse(more.plan_json).reply,/3:00 PM|3:30 PM|4:00 PM/);
 assert.equal(paging.apiLog.length,beforeMore+1);
 assert.equal(paging.contacts.length,0);
 assert.equal(paging.notes.length,0);
 const missed=setup({now:()=>clock});
 missed.control.interpret=async()=>JSON.stringify({availability:{intent:'browse',windows:[{date:'2026-12-10'}]}});
 const clarify=await missed.w.prepare({...event,eventId:'avail-which',text:'What is open tomorrow?'});
 assert.match(JSON.parse(clarify.plan_json).reply,/Which service should I check/);
 assert.equal(missed.apiLog.some(call=>String(call.path).includes('/free-slots')),false);
 assert.equal(missed.contacts.length,0);
 const failed=setup({now:()=>clock});
 failed.control.freeError=Error('GHL GET /calendars/KRLkzmUTThE1vuwKljhB/free-slots returned 500');
 failed.control.interpret=async()=>JSON.stringify({availability:{intent:'browse',service:'tint',windows:[{date:'2026-12-10'}]}});
 const broken=await failed.w.prepare({...event,eventId:'avail-down',text:'What is open tomorrow for window tint?'});
 const brokenReply=JSON.parse(broken.plan_json).reply;
 assert.match(brokenReply,/lookup failure/);
 assert.doesNotMatch(brokenReply,/nothing is open|no availability/i);
 assert.equal(failed.snapshots.at(-1).schedule.availability.kind,'api-error');
 const empty=setup({now:()=>clock});
 empty.control.freeSlots={'2026-12-10':{slots:[]}};
 empty.control.interpret=async()=>JSON.stringify({availability:{intent:'browse',service:'tint',windows:[{date:'2026-12-10'}]}});
 const none=await empty.w.prepare({...event,eventId:'avail-none',text:'What is open tomorrow for window tint?'});
 assert.match(JSON.parse(none.plan_json).reply,/2026-12-10/);
 assert.equal(empty.snapshots.at(-1).schedule.availability.kind,'empty');
 assert.equal(empty.contacts.length,0);
});
test('yes after one offered time books that slot instead of denying the appointment',async()=>{
 const clock='2026-12-09T15:00:00.000Z';
 const x=setup({now:()=>clock});
 x.control.interpret=async messages=>{
  const latest=JSON.parse(messages.at(-1).content).conversation.filter(message=>message.role==='user').at(-1).content;
  if(/^yes\b/i.test(latest))return JSON.stringify({scheduling:true,availability:{intent:'book'}});
  return JSON.stringify(mockInterpret(messages));
 };
 x.control.replyModel=async messages=>{
  const booking=JSON.parse(messages.at(-1).content).toolResult;
  if(booking.appointmentId)return JSON.stringify({reply:`You're booked for Saturday at 10. Appointment ${booking.appointmentId}.`});
  return JSON.stringify({reply:"I don't have that appointment confirmed."});
 };
 const offer=await x.w.prepare({...event,eventId:'offer-tint',text:'I need window tint on Saturday at 10am. My number is 703-555-0100 and my email is jeff@example.com.'});
 assert.match(JSON.parse(offer.plan_json).reply,/Want us to book it/);
 assert.equal(x.control.posts||0,0);
 const booked=await x.w.prepare({...event,eventId:'book-tint',text:'yes book it'});
 const reply=JSON.parse(booked.plan_json).reply;
 assert.match(reply,/You're booked for Saturday at 10/);
 assert.match(reply,/Appointment appt-/);
 assert.doesNotMatch(reply,/don't have that appointment confirmed/);
 assert.equal(x.control.posts,1);
 assert.equal(x.control.appointments[0].calendarId,SERVICES.tint.calendarId);
});
test('vinyl and PPF consultations use Custom Consultation, and direct tint keeps its calendar',async()=>{
 const clock='2026-12-09T15:00:00.000Z';
 const activity=[];
 const x=setup({mode:'production',now:()=>clock,onActivity:record=>activity.push(record)});
 const blockedStart='2026-12-10T14:00:00.000Z';
 const blockedEnd='2026-12-10T14:45:00.000Z';
 x.control.freeSlots={'2026-12-10':{slots:['2026-12-10T14:00:00.000Z','2026-12-10T16:00:00.000Z']}};
 x.control.events=[
  {id:'install-1',calendarId:SERVICES.vinyl.calendarId,startTime:'2026-12-10T14:00:00.000Z',endTime:'2026-12-10T18:00:00.000Z',appointmentStatus:'confirmed',contactId:'other-customer',description:'luxPurpose=drop_off pat@example.com'},
  {id:'consult-1',calendarId:SERVICES.custom.calendarId,startTime:blockedStart,endTime:blockedEnd,appointmentStatus:'confirmed',contactId:'other-customer',title:'Pat Customer',description:'luxPurpose=consultation pat@example.com'},
 ];
 x.control.interpret=async messages=>{
  const latest=JSON.parse(messages.at(-1).content).conversation.filter(message=>message.role==='user').at(-1).content;
  if(/book the 11:00/i.test(latest))return JSON.stringify({scheduling:true,availability:{intent:'book',service:'vinyl',purpose:'consultation'},service:{key:'vinyl',evidence:'vinyl wrap'},selection:{accept:true,time:'11:00',evidence:'11:00'},phone:{value:'703-555-0148',whose:'customer',evidence:'703-555-0148'},email:{value:'wrap.visit@example.com',whose:'customer',evidence:'wrap.visit@example.com'}});
  if(/tomorrow/i.test(latest)&&/vinyl/i.test(latest))return JSON.stringify({availability:{intent:'browse',service:'vinyl',purpose:'consultation',windows:[{date:'2026-12-10'}]}});
  if(/tomorrow/i.test(latest)&&/tint/i.test(latest))return JSON.stringify({availability:{intent:'browse',service:'tint',windows:[{date:'2026-12-10'}]}});
  return JSON.stringify(mockInterpret(messages));
 };
 x.control.replyModel=async messages=>{
  const booking=JSON.parse(messages.at(-1).content).toolResult;
  assert.equal(booking.availability?.lookup,undefined);
  if(booking.appointmentId)return JSON.stringify({reply:`You're booked for a ${booking.service} ${booking.purpose}.`});
  if(booking.type==='availability')return JSON.stringify({reply:`These times are open: ${booking.offers.map(offer=>offer.label).join('; ')}.`});
  return JSON.stringify(mockScheduleReply(messages));
 };
 const asked=await x.w.prepare({...event,leadId:'consultlead1',eventId:'vinyl-browse',text:'What is open tomorrow for a vinyl wrap consultation?'});
 const askedReply=JSON.parse(asked.plan_json).reply;
 assert.match(askedReply,/11:00 AM/);
 assert.doesNotMatch(askedReply,/9:00 AM/);
 assert.equal(x.apiLog.some(call=>String(call.path).includes(SERVICES.vinyl.calendarId)||String(call.path).includes(SERVICES.ppf.calendarId)),false);
 assert.ok(x.apiLog.some(call=>String(call.path).includes('/free-slots')&&String(call.path).includes(SERVICES.custom.calendarId)));
 const lookup=activity.at(-1).steps.find(step=>step.kind==='availability').request.lookup;
 assert.equal(lookup.request.service,'vinyl');
 assert.equal(lookup.request.serviceName,'vinyl wrap');
 assert.equal(lookup.request.purpose,'consultation');
 assert.equal(lookup.request.calendarId,SERVICES.custom.calendarId);
 assert.equal(lookup.rules.durationMinutes,45);
 assert.equal(lookup.rules.bufferMinutes,0);
 assert.equal(lookup.rules.notice,'none');
 assert.equal(lookup.rules.horizon,'28 days');
 assert.equal(lookup.ghlCount,2);
 assert.equal(lookup.outcome,'openings');
 assert.equal(lookup.rejected.some(item=>item.reason==='conflict'&&item.appointment.id==='consult-1'&&item.appointment.start===blockedStart&&item.appointment.end===blockedEnd),true);
 assert.equal(JSON.stringify(lookup).includes('pat@example.com')||JSON.stringify(lookup).includes('other-customer'),false);
 assert.match(lookup.passed.map(item=>item.label).join(' '),/11:00 AM/);
 const booked=await x.w.prepare({...event,leadId:'consultlead1',eventId:'vinyl-book',text:'Book the 11:00 vinyl wrap. My number is 703-555-0148 and my email is wrap.visit@example.com.'});
 assert.match(JSON.parse(booked.plan_json).reply,/vinyl wrap/);
 assert.match(JSON.parse(booked.plan_json).reply,/consultation/);
 assert.equal(x.control.posts,1);
 assert.equal(x.control.appointments[0].calendarId,SERVICES.custom.calendarId);
 assert.equal(x.control.appointments[0].title,'vinyl wrap');
 assert.equal(x.control.appointments[0].description,'luxPurpose=consultation');
 assert.equal(Date.parse(x.control.appointments[0].endTime)-Date.parse(x.control.appointments[0].startTime),45*60*1000);
 const ppf=setup({mode:'production',now:()=>clock});
 ppf.control.freeSlots={'2026-12-10':{slots:['2026-12-10T14:00:00.000Z']}};
 ppf.control.events=[{id:'ppf-install',calendarId:SERVICES.ppf.calendarId,startTime:'2026-12-10T14:00:00.000Z',endTime:'2026-12-11T02:00:00.000Z',appointmentStatus:'confirmed',description:'luxPurpose=drop_off'}];
 ppf.control.interpret=async()=>JSON.stringify({availability:{intent:'browse',service:'ppf',purpose:'consultation',windows:[{date:'2026-12-10'}]}});
 const ppfReply=JSON.parse((await ppf.w.prepare({...event,leadId:'ppfconsult01',eventId:'ppf-browse',text:'What is open tomorrow for PPF?'})).plan_json).reply;
 assert.match(ppfReply,/9:00 AM/);
 assert.equal(ppf.apiLog.some(call=>String(call.path).includes(SERVICES.ppf.calendarId)),false);
 assert.ok(ppf.apiLog.some(call=>String(call.path).includes(SERVICES.custom.calendarId)));
 ppf.control.scheduleRules=[{type:'date',date:'2026-12-12',intervals:[]}];
 ppf.control.interpret=async()=>JSON.stringify({scheduling:true,service:{key:'ppf',evidence:'PPF'},preference:{date:'2026-12-12',time:'10:00',evidence:'Saturday at 10'},phone:{value:'703-555-0148',whose:'customer',evidence:'703-555-0148'},email:{value:'wrap.visit@example.com',whose:'customer',evidence:'wrap.visit@example.com'}});
 const closed=await ppf.w.prepare({...event,leadId:'ppfconsult01',eventId:'ppf-closed',text:'PPF consultation Saturday at 10. My number is 703-555-0148 and my email is wrap.visit@example.com.'});
 assert.equal(ppf.control.posts||0,0);
 assert.doesNotMatch(JSON.parse(closed.plan_json).reply,/You're booked/);
 assert.equal(ppf.apiLog.filter(call=>String(call.path).includes('/calendars/')&&!String(call.path).includes(SERVICES.custom.calendarId)).length,0);
 const tint=setup({mode:'production',now:()=>clock});
 tint.control.freeSlots={'2026-12-10':{slots:['2026-12-10T14:00:00.000Z']}};
 tint.control.interpret=async()=>JSON.stringify({availability:{intent:'browse',service:'tint',windows:[{date:'2026-12-10'}]}});
 await tint.w.prepare({...event,leadId:'tintlead0001',eventId:'tint-browse',text:'What is open tomorrow for window tint?'});
 assert.ok(tint.apiLog.some(call=>String(call.path).includes('/free-slots')&&String(call.path).includes(SERVICES.tint.calendarId)));
 assert.equal(tint.apiLog.some(call=>String(call.path).includes(SERVICES.custom.calendarId)),false);
});
