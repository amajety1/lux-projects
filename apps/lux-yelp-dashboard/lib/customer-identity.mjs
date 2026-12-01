// Customer names come from Yelp metadata, never from model-generated text.
export function customerName(value){
 if(typeof value!=='string')return '';
 const name=value.trim().replace(/\s+/g,' ');
 return name.length<=150&&!/[<>\x00-\x1f]/.test(name)&&!/^Yelp (?:inquiry|customer|lead)(?:\b|$)/i.test(name)?name:'';
}
export function withCustomerIdentity(thread,identity){
 const name=customerName(identity?.customerName)||customerName(thread.customerName)||customerName(thread.name);
 return {...thread,customerName:name,name:name||thread.name,customerProfileUrl:identity?.customerProfileUrl||thread.customerProfileUrl||''};
}
