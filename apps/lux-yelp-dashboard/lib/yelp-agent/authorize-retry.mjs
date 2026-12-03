// Retry only before the atomic send claim. A lost response after claiming a
// send must NEVER authorize it again. Every retry reruns all ownership checks.
export async function authorizeWithRetry({workflow,store,key,onFailure=async()=>{},sleep=ms=>new Promise(r=>setTimeout(r,ms)),now=Date.now}) {
 const started=now();
 for(let attempt=1;attempt<=3;attempt++) {
  try{return await workflow.authorize(key)}catch(error) {
   const job=await store.get(key);
   // A claimed send stays claimed. A proven identity mismatch will not change on retry.
   const mismatch=/identity mismatch/i.test(String(error.message||error));
   const retry=job?.phase==='ready'&&!mismatch&&attempt<3&&now()-started<20000;
   await onFailure({attempt,detail:String(error.message||error),retrying:retry,at:new Date(now()).toISOString()});
   if(!retry)throw error;
   await sleep(attempt===1?250:750);
  }
 }
}
