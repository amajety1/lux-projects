import {env} from 'cloudflare:workers';
import {customerName} from './customer-identity.mjs';
export async function saveCustomerIdentity(value:any){
 const name=customerName(value.customerName);
 if(!name)return false;
 let profile='';
 if(typeof value.customerProfileUrl==='string'){
  try{const u=new URL(value.customerProfileUrl);if(u.protocol==='https:'&&['yelp.com','www.yelp.com'].includes(u.hostname)&&u.pathname==='/user_details'&&u.searchParams.get('userid'))profile=u.href;}catch{}
 }
 const identity={leadId:value.leadId,customerName:name,customerProfileUrl:profile,updated:new Date().toISOString()};
 await env.DB!.prepare("INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=json_set(cache.value,'$.customerName',?,'$.updated',?,'$.customerProfileUrl',CASE WHEN ?='' THEN COALESCE(json_extract(cache.value,'$.customerProfileUrl'),'') ELSE ? END)").bind('yelp-customer:'+value.leadId,JSON.stringify(identity),name,identity.updated,profile,profile).run();
 return true;
}
