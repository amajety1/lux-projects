export const attentionStates=['open','claimed','resolved'];
const text=(v,max=6000)=>{if(typeof v!=='string'||!v.trim()||v.length>max)throw Error('Enter the required text.');return v.trim();};
export function newAttention(conversation,input,account,now){
 if(!['live','test'].includes(conversation.source))throw Error('Only Yelp conversations can enter this queue.');
 return {id:conversation.id,revision:1,status:'open',owner:'',reason:text(input.reason,2000),draft:'',resolution:'',created:now,updated:now,history:[{at:now,action:'flagged',account}],customerMessagesSent:0};
}
export function updateAttention(previous,input,account,now){
 if(input.revision!==previous.revision)throw Object.assign(Error('Someone updated this conversation. Reload before saving.'),{status:409});
 const next=structuredClone(previous);
 if(input.action==='save-draft'){
  if(next.status==='resolved')throw Error('Reopen this conversation before editing a draft.');
  if(typeof input.draft!=='string'||input.draft.length>6000)throw Error('Draft must be at most 6,000 characters.');
  next.draft=input.draft;next.draftUpdated=now;
 }else if(input.action==='note'){
  next.reason=text(input.note,2000);
 }else if(input.action==='claim'){
  if(next.status!=='open')throw Error('Only an open conversation can be claimed.');
  next.status='claimed';next.owner=text(input.owner,100);
 }else if(input.action==='release'){
  if(next.status!=='claimed')throw Error('This conversation is not claimed.');
  next.status='open';next.owner='';
 }else if(input.action==='resolve'){
  if(next.status==='resolved')throw Error('This conversation is already resolved.');
  next.status='resolved';next.resolution=text(input.note,2000);
 }else if(input.action==='reopen'){
  if(next.status!=='resolved')throw Error('This conversation is already open.');
  next.status='open';next.owner='';next.resolution='';
 }else if(input.action==='pause-bot'){
  next.botPaused=true;if(!next.reason)next.reason='Bot paused from the inbox.';
 }else if(input.action==='resume-bot'){
  next.botPaused=false;
 }else if(input.action==='resolve-scheduling'){
  if(next.scheduling?.status!=='open')throw Error('There is no open scheduling request.');
  next.scheduling={...next.scheduling,status:'resolved',resolvedAt:now};
  if(next.reason==='The customer requested scheduling. Someone must confirm availability. No appointment was booked.')next.reason='';
 }else throw Error('Unknown queue action.');
 next.updated=now;next.revision++;
 next.history.push({at:now,action:input.action,account,...(input.action==='claim'?{owner:next.owner}:{}),...(input.action==='resolve'?{note:next.resolution}:{})});
 return next;
}
