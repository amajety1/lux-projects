// A passive inbox notification is not a human takeover. Review flags, saved
// drafts, assignments, manual replies, and delivery failures are not pauses.
// Only an explicit Pause bot / Resume bot pair turns automation off.
export function isPassiveInboxNotice(item){
 return !!item && item.automationEligible===true && !item.owner && !item.draft &&
  !item.automationEventId && (item.customerMessagesSent||0)===0 &&
  ['open','resolved'].includes(item.status) && Array.isArray(item.history) &&
  item.history.length>0 && item.history.every(h=>h.account==='yelp-sync'&&['flagged','auto-replied'].includes(h.action));
}
export function isExplicitPause(item){
 if(!item)return false;
 const history=Array.isArray(item.history)?item.history:[];
 const last=history.filter(h=>h&&(h.action==='pause-bot'||h.action==='resume-bot')).at(-1);
 if(last)return last.action==='pause-bot';
 return item.botPaused===true;
}
export function attentionBlocksAutomation(item){return isExplicitPause(item);}

// A manual reply or a direct Yelp reply used to set automationEligible false
// forever. Release that hold when the history shows it. Never release an
// explicit pause, and never send or replay a customer message from here.
export function releaseAccidentalHold(item,now){
 if(!item||isExplicitPause(item)||item.automationEligible!==false)return null;
 const history=Array.isArray(item.history)?item.history:[];
 const proved=history.some(h=>h&&(h.action==='human-replied-in-yelp'||h.action==='manual-reply'||h.account==='yelp-human'))||/person is replying|replied directly in Yelp|Automation paused/i.test(String(item.reason||''));
 if(!proved)return null;
 const revision=(Number(item.revision)||1)+1;
 return {...item,automationEligible:true,botPaused:false,updated:now,revision,history:[...history,{at:now,action:'release-accidental-hold',account:'migration'}]};
}

// Yelp may normalize punctuation in its business-message webhook. This is
// display/echo reconciliation only; send authorization still hashes exact text.
export function deliveryText(text){return String(text||'').replace(/[\u2018\u2019]/g,"'").replace(/[\u201c\u201d]/g,'"').replace(/[\u2013\u2014]|--/g,'-').replace(/\s+/g,' ').trim();}
export function isAuthorizedReplyEcho(text,jobs,at){
 return jobs.some(j=>{
  const id=String(j.key||j.id||'');
  const states=id.startsWith('follow-up:')?['queued','sending','sent','uncertain']:['sending','sent'];
  return states.includes(j.phase||j.status)&&
   deliveryText(j.reply||j.text)===deliveryText(text)&&
   Math.abs(Date.parse(at)-Date.parse(j.sentAt||j.updated||j.created))<10*60*1000;
 });
}
