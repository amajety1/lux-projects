import {mergeMessages} from './chat-messages.mjs';
import {customerName} from './customer-identity.mjs';
export function conversation(contact,notes){
 const snapshots=notes.flatMap(n=>{const match=(n.bodyText||n.body||'').match(/LUX_YELP_STATE_V1:([A-Za-z0-9+/=]+)/);if(!match)return [];try{return [{...JSON.parse(Buffer.from(match[1],'base64')),date:n.dateAdded}];}catch{return [];}}).sort((a,b)=>a.revision-b.revision);
 if(!snapshots.length)return null;
 const last=snapshots.at(-1),sessions=[];let previous=[];
 for(const s of snapshots){const msgs=s.messages||[];if(!msgs.length){previous=[];continue;}const extendsPrevious=previous.length<=msgs.length&&previous.every((m,i)=>JSON.stringify(m)===JSON.stringify(msgs[i]));if(!extendsPrevious||!sessions.length||!previous.length)sessions.push({messages:msgs,date:s.date});else sessions.at(-1).messages=msgs;previous=msgs;}
 const display=[contact.firstName,contact.lastName].filter(Boolean).join(' ');
 return {id:'yelp:'+last.leadId,leadId:last.leadId,yelpLeadId:last.yelpLeadId||last.leadId,contactId:contact.id,name:display||'Yelp customer',customerName:customerName(display),source:(contact.tags||[]).includes('lux-yelp-dummy-test')?'test':'live',email:contact.email||'',phone:contact.phone||'',schedule:last.schedule||null,status:last.stopped?'Opted out':last.schedule?.booked?'Appointment booked':last.schedule?.phase==='uncertain'?'Booking unconfirmed':last.schedule?.phase==='failed'?'Scheduling failed':last.schedule?.needed?'Needs to schedule':last.humanOwned?'Human follow-up':last.pending?'Processing / needs check':'In conversation',updated:last.date,sessions,messages:mergeMessages(...snapshots.map(s=>s.messages||[])),events:last.processedEventIds?.length||0,pending:!!last.pending};
}
