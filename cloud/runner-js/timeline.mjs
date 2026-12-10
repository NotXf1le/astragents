import {positiveDifference} from './detection-quality.mjs';
import {finite} from './episode-context.mjs';
const clean=x=>x==null||(typeof x==='string'&&['','null','none','nan'].includes(x.trim().toLowerCase()))||(typeof x==='number'&&Number.isNaN(x))?null:x;
const normalize=row=>Object.fromEntries(Object.entries(row).map(([k,v])=>[k,clean(v)]));
const time=row=>finite(clean(row.time))??finite(clean(row.jd));
const text=x=>String(clean(x)||'');
const compare=(a,b)=>{for(let i=0;i<a.length;i++){if(a[i]<b[i])return -1;if(a[i]>b[i])return 1;}return 0;};

// Exact binary64 -> decimal rounding for Python round(jd, 9), ties to even.
export function pythonFixed(value,places){
  if(!Number.isFinite(value))throw new Error('Finite decimal input required');
  const view=new DataView(new ArrayBuffer(8));view.setFloat64(0,Math.abs(value));
  const bits=view.getBigUint64(0),exponent=Number((bits>>52n)&2047n);
  const mantissa=(bits&((1n<<52n)-1n))+(exponent?1n<<52n:0n);
  const power=(exponent||1)-1023-52;
  let numerator=mantissa*10n**BigInt(places),denominator=1n;
  if(power>=0)numerator<<=BigInt(power);else denominator<<=BigInt(-power);
  let quotient=numerator/denominator;
  const remainder=numerator%denominator;
  if(remainder*2n>denominator||(remainder*2n===denominator&&quotient%2n))quotient++;
  const digits=quotient.toString().padStart(places+1,'0');
  return `${value<0||Object.is(value,-0)?'-':''}${digits.slice(0,-places)}.${digits.slice(-places)}`;
}
const roundedTime=value=>value===null?null:Number(pythonFixed(value,9));

export function dedupePhotometryRows(rows){
  const normalized=rows.map(normalize).sort((a,b)=>compare([time(a)??Infinity,text(a.band)],[time(b)??Infinity,text(b.band)]));
  const seen=new Set(),output=[];
  for(const row of normalized){
    const key=[roundedTime(time(row)),text(row.band),clean(row.magpsf),clean(row.sigmapsf),positiveDifference(clean(row.isdiffpos)),...['psfFlux','psfFluxErr','diffmaglim','field','ccdid','qid','pid','rfid','fid','rcid','forcediffimflux_dn','forcediffimfluxunc_dn','magzpsci','magzpsciunc','magzpscirms'].map(k=>clean(row[k]))];
    // Python tuple keys consider bool numerically equal to 0/1, but not strings.
    const serialized=JSON.stringify(key.map(value=>{
      if(typeof value==='boolean')value=Number(value);
      return typeof value==='number'&&!Number.isFinite(value)?['nonfinite',String(value)]:[typeof value,value];
    }));
    if(seen.has(serialized))continue;
    seen.add(serialized);output.push(row);
  }
  return output;
}
function compatible(a,b){
  const ta=time(a),tb=time(b);
  if(ta===null||tb===null||Math.abs(ta-tb)>1e-6||text(a.band)!==text(b.band)||positiveDifference(clean(a.isdiffpos))!==positiveDifference(clean(b.isdiffpos)))return false;
  for(const k of ['pid','field','rcid'])if(clean(a[k])!==null&&clean(b[k])!==null&&String(a[k])!==String(b[k]))return false;
  return clean(a.candid)===null||clean(b.candid)===null||String(a.candid)===String(b.candid);
}
function score(row){return [Number(clean(row.candid)!==null),['pid','field','rcid'].filter(k=>clean(row[k])!==null).length,Number(positiveDifference(clean(row.valid_alert_positive_detection))!==null),Object.values(row).filter(v=>clean(v)!==null).length];}
const tolerances={time:[0,1e-6],jd:[0,1e-6],magpsf:[1e-3,1e-3],sigmapsf:[1e-3,1e-3],diffmaglim:[1e-3,1e-3],psfFlux:[1e-3,1e-6],psfFluxErr:[1e-3,1e-6],ra:[0,1e-5],dec:[0,1e-5]};
function different(key,a,b){
  if(['band','isdiffpos'].includes(key))return String(a)!==String(b);
  if(!tolerances[key])return false;
  const x=finite(a),y=finite(b);if(x===null||y===null)return String(a)!==String(b);
  const [rel,abs]=tolerances[key];return Math.abs(x-y)>Math.max(abs,rel*Math.abs(x),rel*Math.abs(y));
}
function distance(a,b){
  const d=[],ma=finite(a.magpsf),mb=finite(b.magpsf),fa=finite(a.psfFlux),fb=finite(b.psfFlux),ea=finite(a.psfFluxErr),eb=finite(b.psfFluxErr);
  if(ma!==null&&mb!==null)d.push(Math.abs(ma-mb)/Math.max(0.02,Math.hypot(finite(a.sigmapsf)||0,finite(b.sigmapsf)||0)));
  if(fa!==null&&fb!==null&&ea!==null&&eb!==null&&ea>0&&eb>0)d.push(Math.abs(fa-fb)/Math.max(Math.hypot(ea,eb),1e-12));
  return d.length?d.reduce((a,b)=>a+b,0)/d.length:Infinity;
}
function choose(row,output){
  const candidates=output.map((x,i)=>compatible(x,row)?i:null).filter(x=>x!==null);
  if(!candidates.length)return [null,false];
  if(clean(row.candid)!==null){
    const same=candidates.filter(i=>clean(output[i].candid)!==null&&String(output[i].candid)===String(row.candid));
    if(same.length===1)return [same[0],false];
    const missing=candidates.filter(i=>clean(output[i].candid)===null);
    return missing.length===1?[missing[0],false]:[null,missing.length>1];
  }
  if(candidates.length===1)return [candidates[0],false];
  const ranked=candidates.map(i=>[distance(row,output[i]),i]).sort(compare);
  return Number.isFinite(ranked[0][0])&&ranked[0][0]<=1&&ranked[1][0]-ranked[0][0]>=0.75?[ranked[0][1],false]:[null,true];
}
export function canonicalizeDetectionRows(rows){
  const normalized=rows.map(normalize).sort((a,b)=>compare([time(a)??Infinity,text(a.band),clean(a.candid)!==null?0:1,text(a.candid)],[time(b)??Infinity,text(b.band),clean(b.candid)!==null?0:1,text(b.candid)]));
  const output=[];let merged=0,material=0,ambiguous=0;
  for(const row of normalized){
    const [index,unclear]=choose(row,output);
    if(index===null){output.push(row);ambiguous+=Number(unclear);continue;}
    const existing=output[index];
    const [preferred,secondary]=compare(score(row),score(existing))>0?[row,existing]:[existing,row];
    const combined={...preferred};let conflict=false;
    for(const [key,v] of Object.entries(secondary)){
      if(clean(combined[key])===null&&v!==null)combined[key]=v;
      else if(clean(combined[key])!==null&&v!==null&&different(key,combined[key],v))conflict=true;
    }
    output[index]=combined;merged++;material+=Number(conflict);
  }
  const limitations=[];if(material)limitations.push('MERGED_REPRESENTATIONS_HAVE_MEASUREMENT_DIFFERENCES');if(ambiguous)limitations.push('AMBIGUOUS_SAME_EPOCH_REPRESENTATIONS_PRESERVED');
  return [output,{schema_version:'1.0',algorithm_version:'physical-event-canonicalization-v2',calibration_state:'HEURISTIC_UNCALIBRATED_MATCH_RESOLUTION',input_row_count:normalized.length,physical_event_count:output.length,merged_representation_count:merged,merged_material_difference_count:material,unresolved_ambiguous_representation_count:ambiguous,unresolved_conflict_count:ambiguous,non_identity_field_conflict_count:ambiguous,time_tolerance_days:1e-6,unique_match_distance_max:1,unique_match_margin_min:0.75,status:limitations.length?'READY_WITH_LIMITATIONS':'READY',limitation_codes:limitations}];
}
