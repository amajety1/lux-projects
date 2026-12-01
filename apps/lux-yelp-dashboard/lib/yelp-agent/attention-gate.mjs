// A passive inbox notification is not a human takeover. Every human edit,
// assignment, saved draft, or agent escalation remains a blocking hold.
export function isPassiveInboxNotice(item){
 return !!item && item.automationEligible===true && !item.owner && !item.draft &&
  !item.automationEventId && (item.customerMessagesSent||0)===0 &&
  ['open','resolved'].includes(item.status) && Array.isArray(item.history) &&
  item.history.length>0 && item.history.every(h=>h.account==='yelp-sync'&&['flagged','auto-replied'].includes(h.action));
}
export function attentionBlocksAutomation(item){return !!item&&!isPassiveInboxNotice(item);}

// Yelp may normalize punctuation in its business-message webhook. This is
// display/echo reconciliation only; send authorization still hashes exact text.
export function deliveryText(text){return String(text||'').replace(/[\u2018\u2019]/g,"'").replace(/[\u201c\u201d]/g,'"').replace(/[\u2013\u2014]|--/g,'-').replace(/\s+/g,' ').trim();}
export function isAuthorizedReplyEcho(text,jobs,at){
 return jobs.some(j=>['sending','sent'].includes(j.phase||j.status)&&
  deliveryText(j.reply||j.text)===deliveryText(text)&&
  Math.abs(Date.parse(at)-Date.parse(j.sentAt||j.updated||j.created))<10*60*1000);
}
