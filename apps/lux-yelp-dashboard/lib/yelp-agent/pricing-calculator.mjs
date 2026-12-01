// Numerical checks only. Service/vehicle interpretation belongs to the model.
export function dollarAmounts(text){const amounts=[];for(const m of text.matchAll(/\$\s*([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)(?:\s*(?:[–—-]|to)\s*\$?\s*([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?))?/gi)){amounts.push(Number(m[1].replaceAll(',','')));if(m[2])amounts.push(Number(m[2].replaceAll(',','')));}return amounts;}
export function calculate(request,pricing){
 if(!Array.isArray(request.items)||!request.items.length||request.items.length>12)throw Error('Invalid calculator request');
 for(const item of request.items)if(!Number.isFinite(item.amount)||item.amount<0||typeof item.quote!=='string'||!pricing.includes(item.quote)||!dollarAmounts(item.quote).includes(item.amount))throw Error('Calculator item lacks source evidence');
 const operation=request.operation||'sum',base={tool:'calculate',operation,items:request.items,currency:'USD',note:'Computed from source anchors; scope and comparability still require semantic review'};
 if(operation==='range'){
  const amounts=request.items.map(x=>x.amount);if(new Set(amounts).size<2)throw Error('A range needs distinct relevant anchors. For one baseline say around that price; do not invent a spread.');
  const lower=Math.floor(Math.min(...amounts)/50)*50,upper=Math.ceil(Math.max(...amounts)/50)*50;if(lower<=0)throw Error('Range cannot start at zero; use the source prices as labeled options.');
  return {...base,lower,upper,rounding:'outward to $50',approvedAmounts:[lower,upper]};
 }
 if(operation!=='sum')throw Error('Unsupported calculator operation');
 const grouped=new Map();for(const item of request.items){const key=JSON.stringify([item.amount,item.quote]);const g=grouped.get(key)||{amount:item.amount,quote:item.quote,quantity:0};g.quantity++;grouped.set(key,g);}
 const subtotals=[...grouped.values()].map(g=>({...g,total:Math.round(g.amount*g.quantity*100)/100}));
 const total=Math.round(request.items.reduce((a,x)=>a+x.amount,0)*100)/100;
 return {...base,total,subtotals,approvedAmounts:[total,...subtotals.map(s=>s.total)]};
}
