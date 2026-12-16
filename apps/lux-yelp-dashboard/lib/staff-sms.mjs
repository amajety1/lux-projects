import {BUSINESS, DUMMY, hash} from './yelp-reply-policy.mjs';
import {formatPhone} from './customer-contact.mjs';
import {LOCATION} from './yelp-agent/ghl-client.mjs';
import {cleanStaffQuestion} from './staff-question.mjs';

export const staffSmsKey = (leadId, eventId) => 'staff-sms:' + hash(JSON.stringify([leadId, eventId]));

export function staffSmsBody(leadId, question) {
 const text = cleanStaffQuestion(question);
 if (!text) return '';
 const url = `https://biz.yelp.com/leads_center/${BUSINESS}/leads/${encodeURIComponent(leadId)}`;
 return `Lux Yelp: Please check and reply. ${text}\n${url}`;
}

export async function sendStaffSms({db, api, job, phone, contactId, fromPhone = ''}) {
 if (job?.phase !== 'sent' || job.leadId === DUMMY ||
     typeof job.leadId !== 'string' || !/^[-_A-Za-z0-9]{1,100}$/.test(job.leadId) ||
     typeof job.eventId !== 'string' || !job.eventId.trim() || job.eventId.length > 200 ||
     typeof job.staffQuestion !== 'string') return {status: 'ignored'};
 const message = staffSmsBody(job.leadId, job.staffQuestion);
 if (!message) return {status: 'ignored'};
 const to = typeof phone === 'string' ? phone.trim() : '';
 const recipient = typeof contactId === 'string' ? contactId.trim() : '';
 const from = fromPhone.trim();
 const e164 = /^\+[1-9]\d{7,14}$/;
 if (!/^[-_A-Za-z0-9]{1,100}$/.test(recipient) || !e164.test(to) ||
     (from && (!e164.test(from) || from === to))) return {status: 'not-configured'};

 const alertId = staffSmsKey(job.leadId, job.eventId);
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
  .bind(JSON.stringify({status, at: new Date().toISOString(), leadId: job.leadId, message, ...(messageId ? {messageId} : {}), ...(httpStatus ? {httpStatus} : {})}), alertId).run();
 return {status, alertId, messageId, httpStatus};
}
