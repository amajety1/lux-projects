import {BUSINESS, DUMMY, hash} from './yelp-reply-policy.mjs';

function zapierCatchHook(value) {
 try {
  const url = new URL(value);
  if (url.origin === 'https://hooks.zapier.com' && !url.username && !url.password &&
      !url.search && !url.hash && /^\/hooks\/catch\/\d+\/[\w-]+\/?$/.test(url.pathname)) return url.href;
 } catch { /* Missing or invalid staff connection. */ }
 return '';
}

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

export async function sendStaffSms({db, job, postedAt = '', hook, phone, transport = fetch}) {
 if (job?.phase !== 'sent' || job.leadId === DUMMY ||
     typeof job.leadId !== 'string' || !/^[-_A-Za-z0-9]{1,100}$/.test(job.leadId) ||
     typeof job.eventId !== 'string' || !job.eventId.trim() || job.eventId.length > 200 ||
     typeof job.staffQuestion !== 'string') return {status: 'ignored'};
 const question = staffQuestion(job.staffQuestion);
 if (!question) return {status: 'ignored'};
 const url = zapierCatchHook(hook);
 const to = typeof phone === 'string' ? phone.trim() : '';
 if (!url || !/^\+[1-9]\d{7,14}$/.test(to)) return {status: 'not-configured'};

 const alertId = 'staff-sms:' + hash(JSON.stringify([job.leadId, job.eventId]));
 const at = postedAt || job.sentAt || new Date().toISOString();
 const record = {status: 'dispatching', at};
 const claim = await db.prepare('INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING')
  .bind(alertId, JSON.stringify(record)).run();
 if (!claim.meta.changes) return {status: 'duplicate', alertId};

 const conversationUrl = `https://biz.yelp.com/leads_center/${BUSINESS}/leads/${encodeURIComponent(job.leadId)}`;
 // Keep the full Yelp link in SMS by Zapier's 153-character message.
 const prefix = 'Lux Yelp: ';
 const available = 153 - prefix.length - 1 - conversationUrl.length;
 const summary = question.length <= available ? question : question.slice(0, Math.max(0, available - 3)).trimEnd() + '...';
 const message = available > 3 ? `${prefix}${summary}\n${conversationUrl}` : conversationUrl;
 let status = 'uncertain';
 try {
  const response = await transport(url, {
   method: 'POST',
   headers: {'Content-Type': 'application/json'},
   body: JSON.stringify({alertId, to, message, conversationUrl}),
   signal: AbortSignal.timeout(10000),
   redirect: 'error',
  });
  if (response.ok) status = 'accepted';
  else if (response.status >= 400 && response.status < 500 && response.status !== 408) status = 'failed';
 } catch { /* The hook may have accepted the request before the connection failed. */ }
 await db.prepare('UPDATE cache SET value=? WHERE key=?')
  .bind(JSON.stringify({status, at}), alertId).run();
 return {status, alertId};
}
