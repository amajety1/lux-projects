import {env} from 'cloudflare:workers';
import {customerName, mergeStoredIdentity} from './customer-identity.mjs';
export async function saveCustomerIdentity(value:any){
 const name=customerName(value.customerName);
 const phone=typeof value.phone==='string'?value.phone.trim():'';
 const email=typeof value.email==='string'?value.email.trim():'';
 if(!name&&!phone&&!email&&typeof value.customerProfileUrl!=='string')return false;
 let profile='';
 if(typeof value.customerProfileUrl==='string'){
  try{const u=new URL(value.customerProfileUrl);if(u.protocol==='https:'&&['yelp.com','www.yelp.com'].includes(u.hostname)&&u.pathname==='/user_details'&&u.searchParams.get('userid'))profile=u.href;}catch{}
 }
 const key='yelp-customer:'+value.leadId;
 const row=await env.DB!.prepare('SELECT value FROM cache WHERE key=?').bind(key).first<{value:string}>();
 const existing=row?JSON.parse(row.value):{};
 const identity=mergeStoredIdentity(existing,{leadId:value.leadId,customerName:name,phone,email,customerProfileUrl:profile,updated:new Date().toISOString()});
 if(!identity.customerName&&!identity.phone&&!identity.email&&!identity.customerProfileUrl)return false;
 await env.DB!.prepare('INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(key,JSON.stringify(identity)).run();
 return true;
}
