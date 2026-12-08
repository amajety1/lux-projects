import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const html=fs.readFileSync(new URL('../lib/agent-preview.html',import.meta.url),'utf8');
const script=html.split('<script>')[1].split('</script>')[0];
const formText='Question: What kind of service are you looking for? Answer: Tint application\n\nQuestion: What kind of car do you have? Answer: Honda\n\nQuestion: What model and year is your vehicle? Answer: Civic 2022';

function harness({replay}={}){
 const nodes=new Map(),store=new Map(),requests=[];
 const classes=()=>{const v=new Set();return {add:x=>v.add(x),remove:x=>v.delete(x),contains:x=>v.has(x),toggle(x,on){if(on===undefined)on=!v.has(x);on?v.add(x):v.delete(x);return on}}};
 if(replay)store.set('lux-agent-replay',JSON.stringify(replay));
 function el(id){return {id,value:'',disabled:false,hidden:false,style:{display:''},classList:classes(),textContent:'',children:[],dataset:{},replaceChildren(...kids){this.children=kids},append(...kids){this.children.push(...kids)},remove(){this.removed=true},setAttribute(k,v){this[k]=v},focus(){},reset(){this.value=''},get innerHTML(){return this._html||''},set innerHTML(v){this._html=v}};}
 const get=id=>{if(!nodes.has(id))nodes.set(id,el(id));return nodes.get(id)};
 ['new','retry','download','send','message','submitIntake','status','thread','intake','startArea','notes','heldContinue','replayBanner','chat','formMode','chatMode','share','startChatHelp'].forEach(get);
 get('chat').requestSubmit=()=>get('chat').onsubmit({preventDefault(){}});
 get('intake').reset=()=>{};
 const document={getElementById:get,querySelectorAll:s=>s==='[data-example]'?[]:[],createElement:()=>({className:'',textContent:'',dataset:{},children:[],append(...c){this.children.push(...c)},replaceChildren(){this.children=[]},remove(){},setAttribute(){},addEventListener(type,fn){(this.listeners||(this.listeners={}))[type]=fn}})};
 const ctx=vm.createContext({
  document,console,JSON,Date,Blob:class{constructor(parts){this.parts=parts}},URL:{createObjectURL:()=>'blob:test',revokeObjectURL(){}},
  location:{origin:'https://lux.test',href:'https://lux.test/test-agent'},
  navigator:{clipboard:{writeText:async()=>{}}},
  sessionStorage:{getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)},
  fetch:async(url,opts)=>{
   requests.push({url,body:JSON.parse(opts.body)});
   if(requests.at(-1).body.op==='example'){
    const data={sessionId:'ats'+'b'.repeat(24),ready:true,note:'Type yes to book. Nothing is booked yet.',activityId:'act'+'c'.repeat(24),messages:[{role:'user',content:'Question: What kind of service are you looking for? Answer: window tint'},{role:'assistant',content:'Which windows and which film?'},{role:'user',content:'all windows, MEGAMAX'},{role:'assistant',content:'MEGAMAX on the side and rear windows. What day works for you to bring it in?'},{role:'user',content:'this Saturday at 2:30'},{role:'assistant',content:'Saturday, December 12 at 2:30 PM is open. Want us to book it?'}]};
    return {status:200,ok:true,json:async()=>data,text:async()=>JSON.stringify(data)};
   }
   const data={sessionId:'ats'+'a'.repeat(24),reply:'Test reply only',result:{status:'awaiting_human_review',candidate:{reply:'Test reply only',handoff:false}},version:'test-version',elapsedMs:12,mode:'blocked',writes:[],reads:[],calendar:{queried:false,calls:[]},understood:{},delivery:{yelp:'not-sent',followUpScheduled:false},noRealAppointment:true};
   return {status:200,ok:true,json:async()=>data,text:async()=>JSON.stringify(data)};
  },
  setTimeout,clearTimeout
 });
 vm.runInContext(script,ctx);
 async function settle(count){
  for(let i=0;i<100;i++){
   if(requests.length>=count&&!get('send').disabled)return;
   await new Promise(resolve=>setImmediate(resolve));
  }
  throw new Error('Timed out waiting for '+count+' idle agent-preview request(s)');
 }
 return {get,store,requests,settle};
}

test('inbox replay auto-starts the customer form on the test page',async()=>{
 const p=harness({replay:{source:'inbox',conversationId:'yelp:form',customerLabel:'Form Customer',content:formText,savedAt:'2026-12-01T12:00:00Z'}});
 await p.settle(1);
 assert.equal(p.store.has('lux-agent-replay'),false);
 assert.match(p.get('replayBanner').textContent,/Form Customer/);
 assert.equal(p.requests.length,1);
 assert.deepEqual(p.requests[0].body,{op:'turn',sessionId:'',mode:'simulated',outcome:'success',text:formText,label:'Form Customer'});
});

const ready='Question: What is your location postcode? Answer: 20646\n\nQuestion: What is your availability status? Answer: FLEXIBLE\n\nQuestion: What kind of service are you looking for? Answer: window tint\n\nQuestion: Any additional information? Answer: My phone is 202-555-0134 and email is pat@example.com.\n\nQuestion: What kind of car do you have? Answer: Honda\n\nQuestion: What model and year is your vehicle? Answer: Civic 2022';

test('Send form posts the prefilled Yelp request, and start over clears that session',async()=>{
 const p=harness();
 p.get('intake').onsubmit({preventDefault(){}});
 await p.settle(1);
 assert.equal(p.requests.length,1);
 assert.deepEqual(p.requests[0].body,{op:'turn',sessionId:'',mode:'simulated',outcome:'success',text:ready,label:''});
 assert.equal(p.get('intake').hidden,true);
 assert.equal(p.get('chat').hidden,false);
 assert.equal(p.get('thread').children.length,2);
 assert.equal(p.get('thread').children[1].children[1].textContent,'Test reply only');
 assert.equal(p.get('thread').children[1].children.length,3);
 assert.equal(p.get('thread').children[1].children[2].children[0].textContent,'Agent activity');
 assert.equal(p.get('status').textContent,'');
 p.get('restart').onclick();
 await p.settle(2);
 assert.deepEqual(p.requests[1].body,{op:'reset',sessionId:'ats'+'a'.repeat(24)});
 assert.equal(p.get('intake').hidden,false);
 assert.equal(p.requests.every(r=>r.url==='/api/agent-preview'),true);
});

test('Load booking example shows an editable conversation and stops before yes',async()=>{
 const p=harness();
 assert.match(html,/Load booking example/);
 p.get('loadExample').onclick();
 await p.settle(1);
 assert.equal(p.requests[0].body.op,'example');
 assert.equal(p.requests[0].body.mode,'simulated');
 assert.equal(p.requests[0].body.messages,undefined);
 assert.equal(p.get('intake').hidden,true);
 assert.equal(p.get('chat').hidden,false);
 assert.equal(p.get('thread').children.length,6);
 assert.match(p.get('replayBanner').textContent,/type yes/i);
 assert.match(p.get('thread').children[5].children[1].textContent,/Want us to book it/);
 assert.equal(p.get('thread').children[4].children[1].className,'line');
 const box=p.get('thread').children[4].children[1];
 box.value='this Saturday at 3';
 box.listeners.change();
 await p.settle(2);
 assert.equal(p.requests[1].body.op,'example');
 assert.equal(p.requests[1].body.sessionId,'ats'+'b'.repeat(24));
 assert.equal(p.requests[1].body.messages[4].content,'this Saturday at 3');
 assert.equal(p.requests.some(request=>request.body.text==='yes'),false);
});
