export function validateReport(report, proposal, suiteIds) {
 const fail=m=>{throw Error(m)};
 if(!report||report.candidateHash!==proposal.candidateHash)fail('Results must match this exact candidate hash.');
 if(report.prefixHash!==proposal.prefixHash)fail('Replay results must match the selected conversation prefix.');
 for(const key of ['runId','agentVersion','baselineVersion','model','judge','startedAt','completedAt'])if(typeof report[key]!=='string'||!report[key].trim()||report[key].length>500)fail('Missing run provenance: '+key);
 if(!Number.isFinite(Date.parse(report.startedAt))||!Number.isFinite(Date.parse(report.completedAt))||Date.parse(report.completedAt)<Date.parse(report.startedAt))fail('Invalid run timestamps.');
 if(!['local-replay','production-matched-test'].includes(report.environment))fail('Choose an explicit evaluation environment.');
 if(typeof report.after!=='string'||!report.after.trim()||report.after.length>15000)fail('Include the actual replay response.');
 if(!Array.isArray(report.results)||report.results.length>500)fail('Include per-case results.');
 const seen=new Set();for(const r of report.results){if(!r||!['targeted','variant','regression'].includes(r.kind)||typeof r.id!=='string'||!r.id||seen.has(r.kind+':'+r.id))fail('Case IDs must be unique within each group.');seen.add(r.kind+':'+r.id);for(const k of ['baselinePassed','candidatePassed','criticalFailure'])if(typeof r[k]!=='boolean')fail('Each case needs boolean baseline/candidate/critical results.');if(typeof r.evidence!=='string'||!r.evidence.trim()||r.evidence.length>10000)fail('Each case needs evidence.');if(typeof r.error!=='string')fail('Each case needs an error string (empty on success).');}
 const suite=report.results.filter(r=>r.kind==='regression');if(suite.length!==suiteIds.length||suiteIds.some(id=>!suite.some(r=>r.id===id)))fail('The regression run must contain all '+suiteIds.length+' registered demo cases.');
 if(report.results.filter(r=>r.kind==='targeted'&&r.id===proposal.conversationId).length!==1)fail('Include a targeted replay of this conversation.');
 if(report.results.filter(r=>r.kind==='variant').length<5)fail('Include at least five nearby variations.');
 return report;
}
export function reportGate(report){
 if(!report)return {ready:false,reasons:['Evaluation evidence has not been submitted.']};
 const reasons=[];const rows=report.results;
 if(rows.some(r=>r.error))reasons.push('Resolve evaluation errors.');
 if(rows.some(r=>r.criticalFailure))reasons.push('Resolve critical failures.');
 if(rows.some(r=>r.kind!=='regression'&&!r.candidatePassed))reasons.push('Targeted replay and all variations must pass.');
 if(rows.some(r=>r.kind==='regression'&&r.baselinePassed&&!r.candidatePassed))reasons.push('A previously passing regression case now fails.');
 return {ready:!reasons.length,reasons};
}
