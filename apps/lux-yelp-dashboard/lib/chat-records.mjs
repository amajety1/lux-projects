import {customerPhotoMessage, mergeMessages, mergeThreads, messageTime} from './chat-messages.mjs';

// One definition of how saved records become a conversation. Reads pass only
// the records for the leads they already selected.
export function reconcileChats(base, records) {
 const map = new Map((base || []).filter(c => c?.leadId).map(c => [c.leadId, c]));
 for (const {key, value: v} of records || []) if (key.startsWith('yelp-thread:') && v?.leadId) map.set(v.leadId, mergeThreads(map.get(v.leadId), v));
 const additions = new Map();
 for (const {key, value: v} of records || []) {
  let m;
  if (key.startsWith('yelp-message:')) m = v.message;
  else if (key.startsWith('agent-incoming:')) {const photo = customerPhotoMessage({...v, content: v.text, text: v.text, attachments: v.attachments}); m = {role: 'user', content: v.text, eventId: v.eventId, receivedAt: v.receivedAt, at: v.at, attachments: photo.attachments}; if (photo.photoMissing) m.photoMissing = true;}
  else if (key.startsWith('manual-reply:') && v.status === 'sent') m = {role: 'assistant', content: v.text, eventId: 'manual:' + v.id, sentAt: v.sentAt || v.updated, author: v.author};
  else if (key.startsWith('agent-job:') && v.phase === 'sent') m = {role: 'assistant', content: v.reply, eventId: 'reply:' + v.eventId, sentAt: v.sentAt};
  else if (key.startsWith('follow-up:') && v.status === 'sent' && v.text) m = {role: 'assistant', content: v.text, eventId: 'follow-up:' + v.id, sentAt: v.sentAt || v.updated, origin: 'follow-up'};
  if (!m || !v?.leadId) continue;
  if (!additions.has(v.leadId)) additions.set(v.leadId, []);
  additions.get(v.leadId).push(m);
 }
 for (const [lead, c] of map) {
  c.messages = mergeMessages(c.messages, additions.get(lead) || []);
  c.updated = [c.updated, ...c.messages.map(messageTime)].filter(Boolean).sort().at(-1) || c.updated;
 }
 return [...map.values()];
}
