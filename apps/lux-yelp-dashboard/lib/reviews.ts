import {env} from 'cloudflare:workers';
import evaluations from './evaluations.json';
import {validateReport,reportGate} from './review-policy.mjs';
const db=()=>env.DB!;
const json=(v:unknown,status=200)=>Response.json(v,{status,headers:{'Cache-Control':'no-store'}});
const hash=async(v:unknown)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(v))))).map(b=>b.toString(16).padStart(2,'0')).join('');
const text=(v:unknown,max=6000)=>{if(typeof v!=='string'||!v.trim()||v.length>max)throw Error('Required text is missing or too long.');return v.trim()};
export async function reviews(req:Request,user:{userId:string},conversations:any[]){
 try{
 if(req.method==='GET'){const rows=await db().prepare('SELECT value FROM proposals').all<{value:string}>();return json({proposals:rows.results.map(r=>JSON.parse(r.value)).sort((a,b)=>b.updated.localeCompare(a.updated))});}
 if(!req.headers.get('content-type')?.startsWith('application/json'))return json({error:'JSON required'},415);
 const raw=await req.text();if(raw.length>1500000)return json({error:'Report is too large'},413);const input=JSON.parse(raw),now=new Date().toISOString();
 if(input.action==='create'){
 const feedback=await db().prepare('SELECT * FROM feedback WHERE id=?').bind(text(input.feedbackId,200)).first<any>();if(!feedback)return json({error:'Feedback not found'},404);
 const listed=conversations.find(c=>c.id===feedback.conversation_id);const c=listed||(String(feedback.conversation_id||'').startsWith('yelp:')?await (await import('./inbox-feed.mjs')).loadLeadConversation(db(),String(feedback.conversation_id).slice(5)):null);if(!c)return json({error:'Conversation not found'},404);
 const index=Number(input.turnIndex);if(!Number.isInteger(index)||c.messages[index]?.role!=='assistant')throw Error('Choose the assistant reply this feedback refers to.');
 const prefix=c.messages.slice(0,index),p:any={id:crypto.randomUUID(),revision:1,status:'draft',created:now,updated:now,conversationId:c.id,conversationName:c.name,feedback:{id:feedback.id,text:feedback.text},turnIndex:index,prefix,before:c.messages[index].content,criteria:text(input.criteria),change:text(input.change,15000),draftAfter:text(input.draftAfter,15000),report:null,decision:null,history:[{at:now,event:'Draft created',account:user.userId}]};
 p.prefixHash=await hash(prefix);p.candidateHash=await hash({criteria:p.criteria,change:p.change,draftAfter:p.draftAfter,prefixHash:p.prefixHash});await db().prepare('INSERT INTO proposals(id,value,revision) VALUES(?,?,?)').bind(p.id,JSON.stringify(p),String(p.revision)).run();return json({proposal:p});
 }
 const row=await db().prepare('SELECT value FROM proposals WHERE id=?').bind(text(input.id,200)).first<{value:string}>();if(!row)return json({error:'Proposal not found'},404);const p=JSON.parse(row.value);if(input.revision!==p.revision)return json({error:'This proposal changed. Reload before saving.'},409);const previous=p.revision;
 const approvedRows=await db().prepare('SELECT value FROM proposals').all<{value:string}>();const approvedFixtures=approvedRows.results.flatMap(r=>JSON.parse(r.value).approvedVersions||[]).filter(x=>!(x.id===p.id&&x.candidateHash===p.candidateHash));const requiredIds=[...evaluations.map(c=>c.id),...approvedFixtures.map(x=>'approved:'+x.id+':'+x.candidateHash)];
 if(input.action==='edit'){p.history.push({at:now,event:'Previous revision archived',account:user.userId,snapshot:{candidateHash:p.candidateHash,criteria:p.criteria,change:p.change,draftAfter:p.draftAfter,report:p.report,decision:p.decision}});p.criteria=text(input.criteria);p.change=text(input.change,15000);p.draftAfter=text(input.draftAfter,15000);p.candidateHash=await hash({criteria:p.criteria,change:p.change,draftAfter:p.draftAfter,prefixHash:p.prefixHash});p.report=null;p.reportHash=null;p.decision=null;p.status='draft';}
 else if(input.action==='request'){if(p.status!=='draft'&&p.status!=='changes-requested')throw Error('Only a draft can be queued.');p.status='awaiting-evaluation';}
 else if(input.action==='report'){if(p.decision?.approved)throw Error('Revise the proposal before replacing approved evidence.');p.report=validateReport(input.report,p,requiredIds);p.reportHash=await hash(p.report);p.gate=reportGate(p.report);p.status=p.gate.ready?'ready-for-review':'evaluation-failed';p.decision=null;}
 else if(input.action==='decide'){
 const approved=input.approved===true;if(approved&&input.reviewed!==true)throw Error('Confirm you reviewed this revision.');if(approved&&p.report)validateReport(p.report,p,requiredIds);const gate=reportGate(p.report);if(approved&&!gate.ready)throw Error('Approval is blocked: '+gate.reasons.join(' '));if(approved&&(input.candidateHash!==p.candidateHash||input.reportHash!==p.reportHash))throw Error('Review the current revision and evidence before approving.');
 p.decision={approved,name:text(input.name,100),note:text(input.note,4000),at:now,account:user.userId,candidateHash:p.candidateHash,reportHash:p.reportHash||null};if(approved){p.approvedVersions=p.approvedVersions||[];if(!p.approvedVersions.some((x:any)=>x.candidateHash===p.candidateHash))p.approvedVersions.push({id:p.id,candidateHash:p.candidateHash,prefix:p.prefix,criteria:p.criteria});}p.status=approved?(p.report.environment==='production-matched-test'?'approved-for-deployment':'approved-local-only'):'changes-requested';
 }else throw Error('Unknown action.');
 p.revision++;p.updated=now;p.history.push({at:now,event:input.action==='decide'?(input.approved?'Fix approved':'Changes requested'):input.action,account:user.userId});
 const saved=await db().prepare('UPDATE proposals SET value=?,revision=? WHERE id=? AND revision=?').bind(JSON.stringify(p),String(p.revision),p.id,String(previous)).run();if(!saved.meta.changes)return json({error:'Another reviewer updated this proposal. Reload and try again.'},409);return json({proposal:p});
 }catch(e){return json({error:e instanceof Error?e.message:'Unable to save proposal'},400);}
}
