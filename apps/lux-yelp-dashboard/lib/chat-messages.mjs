import {deliveryText} from './yelp-agent/attention-gate.mjs';

const iso=v=>v&&Number.isFinite(Date.parse(v))?new Date(v).toISOString():null;
export const messageTime=m=>iso(m?.at)||iso(m?.sentAt)||iso(m?.receivedAt);
export function messageActivity(messages){
 const list=Array.isArray(messages)?messages:(messages?.messages||[]);
 return list.map(messageTime).filter(Boolean).sort().at(-1)||'';
}
export function conversationToken(c){
 return messageActivity(c)||c?.updated||'';
}
export function attachmentsOf(m){
 const raw=[m.attachments,m.photos,m.media].flatMap(v=>Array.isArray(v)?v:v?[v]:[]),out=[];
 for(const a of raw){const url=typeof a==='string'?a:a?.url||a?.image_url||a?.photo_url;try{const u=new URL(url);if(u.protocol!=='https:'||u.username||u.password||!/(^|\.)yelpcdn\.com$/.test(u.hostname))continue; if(!out.some(x=>x.url===u.href))out.push({url:u.href,type:'image',name:typeof a?.name==='string'?a.name.slice(0,200):'Customer photo'});}catch{}}
 return out.slice(0,20);
}
export function cleanMessage(m){
 if(!m||!['user','assistant'].includes(m.role))return null;
 const content=typeof m.content==='string'?m.content:typeof m.text==='string'?m.text:'',attachments=attachmentsOf(m);
 if(!content&&!attachments.length)return null;
 const r={role:m.role,content,attachments};
 for(const k of ['eventId','author','origin'])if(typeof m[k]==='string')r[k]=m[k].slice(0,250);
 for(const k of ['at','sentAt','receivedAt'])if(iso(m[k]))r[k]=iso(m[k]);
 if(Array.isArray(m.eventIds))r.eventIds=m.eventIds.filter(x=>typeof x==='string').slice(0,20);
 return r;
}
const ids=m=>[m.eventId,...m.eventIds||[]].filter(Boolean);
const local=m=>ids(m).some(id=>/^(manual:|reply:|follow-up:)/.test(id));
const signature=m=>m.role+'|'+deliveryText(m.content)+'|'+(m.content?'':m.attachments.map(a=>a.url).join('|'));
// Reconcile independent snapshots by identity, not by replacing the whole chat.
// Anonymous legacy entries are matched once per source sequence. Distinct Yelp
// IDs stay distinct, even when customers send the same text more than once.
export function mergeMessages(...groups){
 const out=[];
 for(const group of groups){const used=new Set();for(const raw of group||[]){const m=cleanMessage(raw);if(!m)continue;
  let i=out.findIndex(x=>ids(m).some(id=>ids(x).includes(id)));
  if(i<0)i=out.findIndex((x,n)=>!used.has(n)&&signature(x)===signature(m)&&(!ids(x).length||!ids(m).length));
  if(i<0&&m.role==='assistant')i=out.findIndex(x=>x.role==='assistant'&&local(x)!==local(m)&&signature(x)===signature(m)&&messageTime(x)&&messageTime(m)&&Math.abs(Date.parse(messageTime(x))-Date.parse(messageTime(m)))<600000&&!(ids(x).some(id=>! /^(manual:|reply:)/.test(id))&&ids(m).some(id=>! /^(manual:|reply:)/.test(id))));
  if(i<0){out.push(m);used.add(out.length-1);continue;}
  const old=out[i],allIds=[...new Set([...ids(old),...ids(m)])];
  out[i]={...old,...m,content:old.content||m.content,eventId:old.eventId||m.eventId,eventIds:allIds,attachments:attachmentsOf({attachments:[...old.attachments,...m.attachments]})};used.add(i);
 }}
 // Untimed historic messages keep their source order next to the closest timed
 // neighbour. An initial request always precedes the subsequent chat.
 const anchors=out.map(messageTime).map(t=>t?Date.parse(t):null);
 const order=out.map((m,i)=>{if(m.role==='user'&&/^Question:/.test(m.content))return -Infinity;if(anchors[i]!=null)return anchors[i];for(let j=i-1;j>=0;j--)if(anchors[j]!=null)return anchors[j]+(i-j)*.001;for(let j=i+1;j<out.length;j++)if(anchors[j]!=null)return anchors[j]-(j-i)*.001;return i;});
 return out.map((m,i)=>({m,i})).sort((a,b)=>order[a.i]-order[b.i]||a.i-b.i).map(x=>x.m);
}
export function mergeThreads(...threads){const list=threads.filter(Boolean);if(!list.length)return null;const latest=[...list].sort((a,b)=>(a.updated||'').localeCompare(b.updated||'')).at(-1);return {...Object.assign({},...list),...latest,messages:mergeMessages(...list.map(t=>t.messages))};}
