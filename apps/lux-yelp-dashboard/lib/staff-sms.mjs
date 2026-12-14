import {BUSINESS, DUMMY, hash} from './yelp-reply-policy.mjs';
import {formatPhone} from './customer-contact.mjs';
import {LOCATION} from './yelp-agent/ghl-client.mjs';

function staffQuestion(text) {
 return text
  .replace(/<[^>]*>/g, ' ')
  .replace(/\b(?:https?:\/\/|www\.|tel:|mailto:)\S+/gi, ' ')
  .replace(/\b[\w.%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi, ' ')
  .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#]\S*)?/gi, ' ')
  .replace(/\+?\d(?:[ .()\t-]*\d){9,14}\b/g, ' ')
  .replace(/[\u0000-\u001f\u007f]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim().slice(0, 210).trim();
}

export async function sendStaffSms({db, api, job, phone, contactId, fromPhone = ''}) {
 if (job?.phase !== 'sent' || job.leadId === DUMMY ||
     typeof job.leadId !== 'string' || !/^[-_A-Za-z0-9]{1,100}$/.test(job.leadId) ||
     typeof job.eventId !== 'string' || !job.eventId.trim() || job.eventId.length > 200 ||
     typeof job.staffQuestion !== 'string') return {status: 'ignored'};
 const question = staffQuestion(job.staffQuestion);
 if (!question) return {status: 'ignored'};
 const to = typeof phone === 'string' ? phone.trim() : '';
 const recipient = typeof contactId === 'string' ? contactId.trim() : '';
 const from = fromPhone.trim();
 const e164 = /^\+[1-9]\d{7,14}$/;
 if (!/^[-_A-Za-z0-9]{1,100}$/.test(recipient) || !e164.test(to) ||
     (from && (!e164.test(from) || from === to))) return {status: 'not-configured'};

 const alertId = 'staff-sms:' + hash(JSON.stringify([job.leadId, job.eventId]));
 const prior = await db.prepare('SELECT key FROM cache WHERE key=?').bind(alertId).first();
 if (prior) return {status: 'duplicate', alertId};
 let contact;
 try {
  ({contact} = await api('/contacts/' + encodeURIComponent(recipient)));
 } catch (error) {
  return {status: 'recipient-check-failed', alertId, httpStatus: error?.status || 0};
 }
 if (contact?.id !== recipient || contact.locationId !== LOCATION || formatPhone(contact.phone) !== to) return {status: 'recipient-mismatch', alertId};
 const smsDnd = contact.dndSettings?.SMS?.status;
 if (contact.dnd === true || (smsDnd && smsDnd !== 'inactive')) return {status: 'recipient-do-not-disturb', alertId};

 const at = job.sentAt || new Date().toISOString();
 const record = {status: 'dispatching', at};
 const claim = await db.prepare('INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING')
  .bind(alertId, JSON.stringify(record)).run();
 if (!claim.meta.changes) return {status: 'duplicate', alertId};

 const conversationUrl = `https://biz.yelp.com/leads_center/${BUSINESS}/leads/${encodeURIComponent(job.leadId)}`;
 const message = `Lux Yelp: Please check and reply. ${question}\n${conversationUrl}`;
 let status = 'uncertain';
 let messageId = '';
 let httpStatus = 0;
 try {
  const result = await api('/conversations/messages', 'POST', {type: 'SMS', contactId: recipient, toNumber: to, ...(from ? {fromNumber: from} : {}), message, status: 'pending'});
  if (typeof result?.messageId === 'string' && result.messageId) {
   status = 'accepted';
   messageId = result.messageId;
  }
 } catch (error) {
  httpStatus = error?.status || 0;
  if (httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408) status = 'failed';
 }
 await db.prepare('UPDATE cache SET value=? WHERE key=?')
  .bind(JSON.stringify({status, at, ...(messageId ? {messageId} : {}), ...(httpStatus ? {httpStatus} : {})}), alertId).run();
 return {status, alertId, messageId, httpStatus};
}
