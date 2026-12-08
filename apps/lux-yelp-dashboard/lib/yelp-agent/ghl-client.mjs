export const LOCATION='xVSH9dYFfXymQxgBaJLJ';
export const OWNER='kbKQbjLzAGJD5OUPVde9';
export function ghlClient(token, transport=fetch){
 if(!token)throw Error('Missing GHL credential');
 return async (path,method='GET',body)=>{
  const pathOnly=String(path||'').split('?')[0];
  const waitMs=method==='POST'&&(pathOnly==='/contacts/'||pathOnly==='/contacts')?20000:12000;
  const response=await transport('https://services.leadconnectorhq.com'+path,{method,headers:{Authorization:`Bearer ${token}`,Version:'v3','Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(waitMs)});
  const text=await response.text();
  let data={};
  try{data=text?JSON.parse(text):{};}catch{data={};}
  if(!response.ok){
   const ghlMessage=String(data.message||data.error||'').replace(/\s+/g,' ').slice(0,300);
   const error=Error(`GHL ${method} ${path.split('?')[0]} returned ${response.status}`);
   error.status=response.status;
   error.ghlMessage=ghlMessage;
   throw error;
  }
  return data;
 };
}
export function confirmedEmailReceipt(data,plan,contactId){
 const email=data.emailMessage||data;
 if(email.contactId!==contactId||email.locationId!==LOCATION||email.direction!=='outbound'||email.to?.length!==1||email.to[0]?.toLowerCase()!==plan.email||!['sent','delivered','opened','read'].includes(email.status))return null;
 return {type:'send_service_email',eventKey:plan.eventKey,leadId:plan.leadId,to:plan.email,id:email.id,status:'confirmed'};
}
export const escapeHtml=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
