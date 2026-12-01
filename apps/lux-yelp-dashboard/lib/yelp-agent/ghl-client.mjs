export const LOCATION='xVSH9dYFfXymQxgBaJLJ';
export const OWNER='kbKQbjLzAGJD5OUPVde9';
export function ghlClient(token, transport=fetch){
 if(!token)throw Error('Missing GHL credential');
 return async (path,method='GET',body)=>{
  const response=await transport('https://services.leadconnectorhq.com'+path,{method,headers:{Authorization:`Bearer ${token}`,Version:'v3','Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(12000)});
  const data=await response.json();
  if(!response.ok)throw Error(`GHL ${method} ${path.split('?')[0]} returned ${response.status}`);
  return data;
 };
}
export function confirmedEmailReceipt(data,plan,contactId){
 const email=data.emailMessage||data;
 if(email.contactId!==contactId||email.locationId!==LOCATION||email.direction!=='outbound'||email.to?.length!==1||email.to[0]?.toLowerCase()!==plan.email||!['sent','delivered','opened','read'].includes(email.status))return null;
 return {type:'send_service_email',eventKey:plan.eventKey,leadId:plan.leadId,to:plan.email,id:email.id,status:'confirmed'};
}
export const escapeHtml=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
