import {createHash} from 'node:crypto';
import {conversationToken} from './chat-messages.mjs';
export const DUMMY='B52nzYD7y32zFGBgrN5S2g',BUSINESS='0-r19KGUxshc2l7Z2_8alw';
export const hash=s=>createHash('sha256').update(s).digest('hex');
export function replyToken(c){return conversationToken(c);}
export function queuedReplyCurrent(c,job,revision){
 if(!c||replyToken(c)!==job?.expectedUpdated)return false;
 if(job?.messageRevision&&revision!==job.messageRevision)return false;
 return true;
}
export function validateReply(c,input,mode){
 if(!c||!['live','test'].includes(c.source)||!c.leadId||c.id!=='yelp:'+c.leadId)throw Error('Yelp conversation not found.');
 if(mode!=='live'&&c.leadId!==DUMMY)throw Error('The reply connection is still in dummy-test mode.');
 if(c.status==='Opted out'||c.messages?.some(m=>m.role==='user'&&/^Automatic message:\s*[\s\S]*is no longer pursuing this job\.?\s*$/.test(m.content)))throw Error('This customer has closed the request.');
 if(typeof input.text!=='string'||!input.text.trim()||input.text.length>6000)throw Error('Write a reply of 1–6,000 characters.');
 if(typeof input.requestId!=='string'||!/^[-a-f0-9]{36}$/i.test(input.requestId))throw Error('Invalid send request.');
 if(input.expectedUpdated!==replyToken(c))throw Error('This conversation changed. Refresh and review the latest message before sending.');
 return input.text.trim();
}
export function publicJob(j){const status=['queued','sending'].includes(j.status)&&Date.now()-Date.parse(j.updated)>300000?'uncertain':j.status;return {id:j.id,conversationId:j.conversationId,text:j.text,status,created:j.created,updated:j.updated,error:j.error||'',sentAt:j.sentAt||null};}
export function validReceipt(j,r){return j.status==='sending'&&r.businessId===BUSINESS&&r.leadId===j.leadId&&r.replyHash===j.replyHash&&(r.yelpSuccess===true||r.yelpSuccess==='true');}
