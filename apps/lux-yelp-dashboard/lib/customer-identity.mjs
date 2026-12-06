// Customer names come from Yelp metadata, never from model-generated text.
export function customerName(value){
 if(typeof value!=='string')return '';
 const name=value.trim().replace(/\s+/g,' ');
 return name.length<=150&&!/[<>\x00-\x1f]/.test(name)&&!/^Yelp (?:inquiry|customer|lead)(?:\b|$)/i.test(name)?name:'';
}
function kept(current, incoming){
 const next=typeof incoming==='string'?incoming.trim():'';
 const previous=typeof current==='string'?current.trim():'';
 if(previous&&next&&previous!==next)return previous;
 return next||previous;
}
export function mergeStoredIdentity(existing={}, incoming={}){
 const name=customerName(incoming.customerName);
 const keptName=customerName(existing.customerName);
 return {
  leadId:incoming.leadId||existing.leadId||'',
  yelpLeadId:incoming.leadId||existing.yelpLeadId||existing.leadId||'',
  customerName:keptName&&name&&keptName!==name?keptName:(name||keptName||''),
  nameConflict:!!(keptName&&name&&keptName!==name)||!!existing.nameConflict,
  phone:kept(existing.phone, incoming.phone),
  email:kept(existing.email, incoming.email),
  phoneConflict:!!(existing.phone&&incoming.phone&&existing.phone!==incoming.phone)||!!existing.phoneConflict,
  emailConflict:!!(existing.email&&incoming.email&&existing.email!==incoming.email)||!!existing.emailConflict,
  customerProfileUrl:incoming.customerProfileUrl||existing.customerProfileUrl||'',
  updated:incoming.updated||existing.updated||'',
 };
}
export function withCustomerIdentity(thread,identity){
 const merged=mergeStoredIdentity({customerName:thread?.customerName,phone:thread?.phone,email:thread?.email,customerProfileUrl:thread?.customerProfileUrl}, identity||{});
 const name=merged.customerName||customerName(thread?.name);
 return {...thread,customerName:name,name:name||thread?.name,phone:merged.phone||thread?.phone||'',email:merged.email||thread?.email||'',customerProfileUrl:merged.customerProfileUrl||thread?.customerProfileUrl||''};
}
