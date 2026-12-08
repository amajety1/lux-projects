import {createHash} from 'node:crypto';
import {messageActivity, messageTime} from './chat-messages.mjs';

const CLOSED = /^Automatic message:\s*[\s\S]*is no longer pursuing this job\.?\s*$/;
export function draftToken(c) {
 return messageActivity(c) || c?.updated || '';
}
export function draftClosed(c) {
 return c?.status === 'Opted out' || (c?.messages || []).some(m => m.role === 'user' && CLOSED.test(m.content || ''));
}
export function threadRevision(c) {
 const messages = (c?.messages || []).map(m => [m?.role || '', m?.content || '', messageTime(m) || '', m?.eventId || '']);
 return createHash('sha256').update(JSON.stringify([c?.id, messages])).digest('hex');
}
export function prepareDraft(c,input) {
 if(!c||!['live','test'].includes(c.source)||!c.leadId||c.id!=='yelp:'+c.leadId)throw Error('Yelp conversation not found.');
 if(input.expectedUpdated!==draftToken(c))throw Error('This conversation changed. Refresh before generating a draft.');
 if(draftClosed(c))throw Error('This customer has closed the request.');
 const messages=c.messages;
 if(!Array.isArray(messages)||!messages.length||!messages.some(m=>m.role==='user')||messages.some(m=>!['user','assistant'].includes(m.role)||typeof m.content!=='string'||!m.content.trim()))throw Error('The saved conversation is incomplete. Refresh before drafting.');
 if(messages.length>500||messages.reduce((n,m)=>n+m.content.length,0)>100000)throw Error('This conversation is too long to draft from in full. Nothing was omitted; please write this reply manually.');
 const instructions=input.instructions??'',currentDraft=input.currentDraft??'';
 if(typeof instructions!=='string'||instructions.length>2000||typeof currentDraft!=='string'||currentDraft.length>6000)throw Error('Use up to 2,000 characters of instructions and 6,000 characters in your draft.');
 return {messages:messages.map(({role,content})=>({role,content})),manualDraft:{instructions:instructions.trim(),currentDraft:currentDraft.trim()},revision:threadRevision(c),token:draftToken(c)};
}
