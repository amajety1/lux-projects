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
 const document={getElementById:get,querySelectorAll:s=>s==='[data-example]'?[]:[],createElement:()=>({className:'',textContent:'',children:[],append(...c){this.children.push(...c)},remove(){}})};
 const ctx=vm.createContext({
  document,console,JSON,Date,Blob:class{constructor(parts){this.parts=parts}},URL:{createObjectURL:()=>'blob:test',revokeObjectURL(){}},
  location:{origin:'https://lux.test',href:'https://lux.test/test-agent'},
  navigator:{clipboard:{writeText:async()=>{}}},
  sessionStorage:{getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)},
  fetch:async(url,opts)=>{
   requests.push({url,body:JSON.parse(opts.body)});
   return {status:200,ok:true,json:async()=>({result:{status:'awaiting_human_review',candidate:{reply:'Test reply only',handoff:false}},version:'test-version',elapsedMs:12})};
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
 assert.deepEqual(p.requests[0].body.messages,[{role:'user',content:formText}]);
 assert.equal(p.get('retry').classList.contains('ready'),true);
});

test('Try this inquiry again reuses the same seed form without sending to Yelp',async()=>{
 const p=harness({replay:{source:'inbox',customerLabel:'Form Customer',content:formText}});
 await p.settle(1);
 p.get('retry').onclick();
 await p.settle(2);
 assert.equal(p.requests.length,2);
 assert.deepEqual(p.requests[1].body.messages,[{role:'user',content:formText}]);
 assert.match(p.get('replayBanner').textContent,/Trying again for Form Customer/);
 assert.equal(p.requests.every(r=>r.url==='/api/agent-preview'),true);
});
