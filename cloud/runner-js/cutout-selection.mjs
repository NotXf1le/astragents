import {canonicalCandid} from './provider-boundaries.mjs';
const roundEven=x=>x%1===0.5?(Math.floor(x)%2?Math.ceil(x):Math.floor(x)):Math.round(x);
export function selectEvenly(items,maximum){
  if(maximum<=0)throw new Error('maximum must be positive');
  if(items.length<=maximum)return items;
  if(maximum===1)return [items[0]];
  return [...new Set(Array.from({length:maximum},(_,i)=>roundEven(i*(items.length-1)/(maximum-1))))].sort((a,b)=>a-b).map(i=>items[i]);
}

// Consumes the already validated, deduplicated, chronological alert history.
export function selectCutoutEpochs(alerts,{triggerCandid=null,snapshotJd=null,maxCutoutEpochs=12,triggerJdToleranceDays=1e-7}={}){
  let trigger=null;
  if(triggerCandid!==null){
    triggerCandid=canonicalCandid(triggerCandid);
    trigger=alerts.find(a=>a.candid===triggerCandid);
    if(!trigger)throw new Error('TRIGGER_CANDID_NOT_FOUND');
    snapshotJd??=Number(trigger.candidate.jd);
    if(Math.abs(Number(trigger.candidate.jd)-snapshotJd)>triggerJdToleranceDays)throw new Error('TRIGGER_JD_MISMATCH');
  }
  snapshotJd??=Math.max(...alerts.map(a=>Number(a.candidate.jd)));
  const visible=alerts.filter(a=>Number(a.candidate.jd)<=snapshotJd+1e-9);
  if(!visible.length)throw new Error('No positive alert exists before snapshot_jd');
  trigger??=visible.at(-1);triggerCandid=trigger.candid;
  const earlier=visible.filter(a=>a.candid!==triggerCandid);
  const chosen=[...(earlier.length&&maxCutoutEpochs>1?selectEvenly(earlier,maxCutoutEpochs-1):[]),trigger]
    .sort((a,b)=>Number(a.candidate.jd)-Number(b.candidate.jd)||(BigInt(a.candid)<BigInt(b.candid)?-1:BigInt(a.candid)>BigInt(b.candid)?1:0));
  const roles=Object.fromEntries(chosen.map(a=>[a.candid,['TIMELINE_SAMPLE']]));
  roles[chosen[0].candid].push('EARLIEST_SELECTED');roles[triggerCandid].push('TRIGGER');
  return {chosen,roles,triggerCandid,snapshotJd};
}
