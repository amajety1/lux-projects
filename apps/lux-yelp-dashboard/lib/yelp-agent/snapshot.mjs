import {mergeMessages} from '../chat-messages.mjs';
export function mergeIncoming(thread,incoming){return {...thread,messages:mergeMessages(thread.messages,incoming.filter(e=>e.leadId===thread.leadId).map(e=>({role:'user',content:e.text,eventId:e.eventId,at:e.at,receivedAt:e.receivedAt,attachments:e.attachments})))};}
