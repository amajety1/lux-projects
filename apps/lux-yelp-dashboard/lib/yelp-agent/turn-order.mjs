import {customerPhotoMessage} from '../chat-messages.mjs';
// Customer time (`at`) is the turn order. A webhook can arrive late, so a
// receipt time only counts when the message itself has no timestamp.
export function eventClock(event,messages=[]){
 const direct=Date.parse(event?.at||'');
 if(Number.isFinite(direct))return {ms:direct,ranked:true};
 const saved=(messages||[]).find(m=>m&&event?.eventId&&m.eventId===event.eventId);
 const savedAt=Date.parse(saved?.at||saved?.sentAt||'');
 if(Number.isFinite(savedAt))return {ms:savedAt,ranked:true};
 const received=Date.parse(event?.receivedAt||'');
 if(Number.isFinite(received))return {ms:received,ranked:false};
 return {ms:0,ranked:false};
}
export function isNewerThan(other,current,messages=[]){
 if(!other||!current||!other.eventId||other.eventId===current.eventId)return false;
 const o=eventClock(other,messages),c=eventClock(current,messages);
 if(!o.ms||!c.ms)return false;
 if(o.ranked&&c.ranked){
  if(o.ms!==c.ms)return o.ms>c.ms;
  const or=Date.parse(other.receivedAt||''),cr=Date.parse(current.receivedAt||'');
  return Number.isFinite(or)&&Number.isFinite(cr)&&or>cr;
 }
 if(o.ranked!==c.ranked)return o.ms>c.ms;
 return o.ms>c.ms;
}
const settledPhase=new Set(['sent','cancelled','failed','held','suppressed','handoff','stopped']);
// Only a genuinely newer customer event cancels the draft being authorized.
// Older failed, cancelled, held, or manually answered events do not.
export function blocksAuthorization(other,current,{messages=[],jobs=[]}={}){
 if(!other||!current||!other.eventId||other.eventId===current.eventId)return false;
 const clock=eventClock(other,messages);
 const job=(jobs||[]).find(j=>j&&j.eventId===other.eventId);
 // A failed, cancelled, or manually answered event with no customer
 // timestamp must not cancel a later draft just because its webhook was late.
 if(job&&!clock.ranked&&(settledPhase.has(job.phase)||job.supersededBy))return false;
 if(isNewerThan(other,current,messages))return true;
 // A second event with no customer time, accepted with or after this draft,
 // is treated as newer. An earlier receipt is not.
 const currentClock=eventClock(current,messages);
 if(clock.ranked||!clock.ms||!currentClock.ms)return false;
 return clock.ms>=currentClock.ms;
}
export function foldOlderEvents(messages,events,current){
 const ids=new Set((messages||[]).map(m=>m.eventId).filter(Boolean));
 const added=[];
 for(const ev of events||[]){
  if(!ev?.eventId||ev.eventId===current?.eventId||ids.has(ev.eventId)||isNewerThan(ev,current,messages))continue;
  const content=typeof ev.text==='string'?ev.text:'';
  const {attachments, photoMissing}=customerPhotoMessage({...ev, content, text: content});
  const message={role:'user',content,eventId:ev.eventId,at:ev.at||ev.receivedAt||'',attachments};
  if(photoMissing)message.photoMissing=true;
  added.push(message);
  ids.add(ev.eventId);
 }
 if(!added.length)return {messages:messages||[],added};
 const combined=[...(messages||[]),...added].map((m,i)=>({m,i}));
 combined.sort((a,b)=>{
  const ta=Date.parse(a.m.at||a.m.sentAt||a.m.receivedAt||''),tb=Date.parse(b.m.at||b.m.sentAt||b.m.receivedAt||'');
  const fa=Number.isFinite(ta),fb=Number.isFinite(tb);
  if(fa&&fb&&ta!==tb)return ta-tb;
  if(fa!==fb)return fa?-1:1;
  return a.i-b.i;
 });
 return {messages:combined.map(x=>x.m),added};
}
