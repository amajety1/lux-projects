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
const attachmentKeys=['attachments','photos','media','files','images','attachment','photo','image'];
const attachmentFields=['attachment_url','attachmentUrl','photo_url','photoUrl','image_url','imageUrl','media_url','mediaUrl','file_url','fileUrl'];
function attachmentUrl(value){
 if(typeof value==='string')return value;
 if(!value||typeof value!=='object')return '';
 if(typeof value.url==='string')return value.url;
 if(typeof value.image_url==='string')return value.image_url;
 if(value.image_url&&typeof value.image_url.url==='string')return value.image_url.url;
 if(typeof value.photo_url==='string')return value.photo_url;
 if(typeof value.href==='string')return value.href;
 if(typeof value.src==='string')return value.src;
 return '';
}
function rawAttachments(m,seen=new Set()){
 if(!m||typeof m!=='object'||seen.has(m))return [];
 seen.add(m);
 const values=[];
 for(const key of attachmentKeys){const value=m[key];if(Array.isArray(value))values.push(...value);else if(value)values.push(value);}
 for(const key of attachmentFields)if(m[key])values.push(m[key]);
 for(const nested of [m.event_content,m.eventContent])if(nested&&typeof nested==='object')values.push(...rawAttachments(nested,seen));
 return values;
}
function storedPhotoUrl(url){
 if(url.protocol!=='https:'||url.username||url.password||url.hostname!=='lux-yelp-dashboard.aniketmaj21.workers.dev'||url.pathname!=='/api/customer-photo')return '';
 const id=url.searchParams.get('id')||'',token=url.searchParams.get('t')||'';
 if(!/^[-_A-Za-z0-9]{1,80}$/.test(id)||!/^[a-f0-9]{64}$/.test(token))return '';
 return `${url.origin}${url.pathname}?id=${encodeURIComponent(id)}&t=${token}`;
}
export function yelpImageUrl(value){
 try{
  const url=new URL(attachmentUrl(value));
  const saved=storedPhotoUrl(url);
  if(saved)return saved;
  const host=url.hostname.toLowerCase();
  const yelpHost=/(^|\.)yelpcdn\.com$/.test(host)||(/yelp/.test(host)&&/(^|\.)amazonaws\.com$/.test(host))||((/(^|\.)yelp\.com$/.test(host))&&/photo|attachment|image|\/bphoto\//i.test(url.pathname));
  if(url.protocol!=='https:'||url.username||url.password||!yelpHost)return '';
  return url.href;
 }catch{return '';}
}
export function attachmentsOf(m){
 const out=[];
 for(const value of rawAttachments(m)){const url=yelpImageUrl(value);if(!url||out.some(item=>item.url===url))continue;out.push({url,type:'image',name:typeof value?.name==='string'?value.name.slice(0,200):'Customer photo'});}
 return out.slice(0,8);
}
export function photoWasSent(text){
 const value=String(text||'').trim();
 return /^(?:here[’']?s|sent|attached|see|sharing) (?:a |the |some |you )?(?:photo|picture|image)s?\b/i.test(value)||/^\[Customer sent a photo\]$/.test(value);
}
export function asksToResendPhoto(text){
 const value=String(text||'');
 if(/\b(?:no need to|don.?t|do not) resend\b/i.test(value))return false;
 return /\b(?:resend|re-send|send (?:it|that|the photo|that photo|another photo|a (?:new |another )?photo)|try sending|didn.?t come through|did not come through|can.?t see (?:the |your )?photo|cannot see (?:the |your )?photo)\b/i.test(value);
}
export function customerPhotoMessage(m){
 const attachments=attachmentsOf(m);
 const content=typeof m?.content==='string'?m.content:typeof m?.text==='string'?m.text:'';
 return {attachments,photoMissing:!attachments.length&&(m?.photoMissing===true||photoWasSent(content))};
}
export function cleanMessage(m){
 if(!m||!['user','assistant'].includes(m.role))return null;
 const content=typeof m.content==='string'?m.content:typeof m.text==='string'?m.text:'',{attachments,photoMissing}=customerPhotoMessage(m);
 if(!content&&!attachments.length)return null;
 const r={role:m.role,content,attachments};
 if(photoMissing)r.photoMissing=true;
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
  const attachments=attachmentsOf({attachments:[...(old.attachments||[]),...(m.attachments||[])]});
  out[i]={...old,...m,content:old.content||m.content,eventId:old.eventId||m.eventId,eventIds:allIds,attachments};if(!attachments.length&&(old.photoMissing||m.photoMissing))out[i].photoMissing=true;else delete out[i].photoMissing;used.add(i);
 }}
 // Untimed historic messages keep their source order next to the closest timed
 // neighbour. An initial request always precedes the subsequent chat.
 const anchors=out.map(messageTime).map(t=>t?Date.parse(t):null);
 const order=out.map((m,i)=>{if(m.role==='user'&&/^Question:/.test(m.content))return -Infinity;if(anchors[i]!=null)return anchors[i];for(let j=i-1;j>=0;j--)if(anchors[j]!=null)return anchors[j]+(i-j)*.001;for(let j=i+1;j<out.length;j++)if(anchors[j]!=null)return anchors[j]-(j-i)*.001;return i;});
 return out.map((m,i)=>({m,i})).sort((a,b)=>order[a.i]-order[b.i]||a.i-b.i).map(x=>x.m);
}
export function mergeThreads(...threads){const list=threads.filter(Boolean);if(!list.length)return null;const latest=[...list].sort((a,b)=>(a.updated||'').localeCompare(b.updated||'')).at(-1);return {...Object.assign({},...list),...latest,messages:mergeMessages(...list.map(t=>t.messages))};}
