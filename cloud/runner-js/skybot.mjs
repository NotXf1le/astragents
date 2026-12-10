import policy from '../../resources/pipeline/config/sso_matcher.json' with {type:'json'};
import contract from '../../resources/pipeline/config/sso_provider_contract.json' with {type:'json'};
import {pythonFixed} from './timeline.mjs';
import {SaxesParser} from 'saxes';

const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const sha256=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(canonical(value))))),byte=>byte.toString(16).padStart(2,'0')).join('');
const statusCanonical=value=>{
  const encode=(item,key='')=>{
    if(typeof item==='number'&&(key==='date_start_jd'||key==='date_end_jd'))return Number.isInteger(item)?`${item}.0`:String(item);
    if(Array.isArray(item))return `[${item.map(entry=>encode(entry)).join(',')}]`;
    if(item&&typeof item==='object')return `{${Object.keys(item).sort().map(name=>`${JSON.stringify(name)}:${encode(item[name],name)}`).join(',')}}`;
    return JSON.stringify(item);
  };return encode(value);
};
const ulp=value=>{
  if(value===0)return Number.MIN_VALUE;
  const buffer=new ArrayBuffer(8),view=new DataView(buffer);view.setFloat64(0,value,false);let bits=view.getBigUint64(0,false);bits+=value>0?1n:-1n;view.setBigUint64(0,bits,false);return Math.abs(view.getFloat64(0,false)-value);
};

export function buildSkybotStatusRequest({providerContractVersion=null}={}){
  return {schema_version:'skybot-status-request-v1',provider:contract.provider,provider_contract_version:providerContractVersion||contract.provider_contract_version,adapter_version:policy.adapter_version,origin:contract.origin,path:contract.status.path,method:'GET',params:contract.status.params};
}

// Prospective diagnostic only. The provider documents an epoch-specific
// status query: https://ssp.imcce.fr/webservices/skybot/api/status/
// Keep the sealed historical status-request-v1 contract unchanged.
export function buildSkybotEpochStatusRequest(epochJd){
  if(typeof epochJd!=='number'||!Number.isFinite(epochJd)||epochJd<contract.cone.epoch_jd_min||epochJd>contract.cone.epoch_jd_max)throw new Error('SkyBoT status epoch is invalid');
  const second=Math.floor((epochJd-2440587.5)*86400),epoch=new Date(second*1000).toISOString().slice(0,19).replace('T',' ');
  return {...buildSkybotStatusRequest(),schema_version:'skybot-status-epoch-request-v1',query_epoch_jd:epochJd,params:{...contract.status.params,'-ep':epoch}};
}

function diagnosticUtcDate(value){
  if(typeof value!=='string'||value.startsWith('0000-')||!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:Z|\+00:00)?$/.test(value))throw new Error('SkyBoT epoch status date is invalid');
  const canonical=value.slice(0,19).replace(' ','T')+'Z',milliseconds=Date.parse(canonical);
  if(!Number.isFinite(milliseconds)||new Date(milliseconds).toISOString().slice(0,19)+'Z'!==canonical)throw new Error('SkyBoT epoch status date is invalid');
  return {iso:canonical,jd:milliseconds/86400000+2440587.5};
}

// The actual Dec 2026 provider response was a bare object with calendar
// dates and state `uptodate`. Treat it strictly as an observation of a
// reported database partition, never as a catalog completeness assertion.
export async function parseSkybotEpochStatus({request,statusCode,contentType,raw,bodyTruncated=false}){
  const expected=buildSkybotEpochStatusRequest(request?.query_epoch_jd);
  if(JSON.stringify(canonical(request))!==JSON.stringify(canonical(expected)))throw new Error('SkyBoT epoch status request binding is invalid');
  if(statusCode!==200||bodyTruncated||!(raw instanceof Uint8Array)||raw.length>policy.bounds.max_status_response_bytes)throw new Error('SkyBoT epoch status response is unavailable');
  if(typeof contentType!=='string'||contentType.toLowerCase().split(';',1)[0].trim()!=='application/json')throw new Error('SkyBoT epoch status content type is invalid');
  let value;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{throw new Error('SkyBoT epoch status response is invalid JSON');}
  const envelope=Array.isArray(value)?'one_element_array':'object',row=envelope==='one_element_array'&&value.length===1?value[0]:value;
  if(!row||Array.isArray(row)||typeof row!=='object'||Object.keys(row).sort().join('\0')!==Object.keys(contract.status.required_fields).sort().join('\0'))throw new Error('SkyBoT epoch status fields drifted');
  if(typeof row.Status!=='string'||![...contract.status.allowed_states,'uptodate'].includes(row.Status.toLowerCase()))throw new Error('SkyBoT epoch status state is invalid');
  const jd=value=>typeof value==='number'&&Number.isFinite(value)&&value>0?value:diagnosticUtcDate(value).jd;
  const start=jd(row.Date_start),end=jd(row.Date_end),lastUpdate=diagnosticUtcDate(row.Last_update);
  if(start>end)throw new Error('SkyBoT epoch status period is reversed');
  const countKeys=['obj_aster','obj_planet','obj_satel','obj_comet'];
  if(countKeys.some(key=>!Number.isSafeInteger(row[key])||row[key]<0))throw new Error('SkyBoT epoch status object count is invalid');
  return {schema_version:'skybot-status-epoch-normalized-v1',response_envelope:envelope,reported_state:row.Status.toLowerCase(),query_epoch_jd:request.query_epoch_jd,requested_epoch_utc:request.params['-ep'],date_start_jd:start,date_end_jd:end,last_update_utc:lastUpdate.iso,object_counts:Object.fromEntries(countKeys.map(key=>[key,row[key]])),epoch_covered_by_reported_period:start<=request.query_epoch_jd&&request.query_epoch_jd<=end,calendar_time_interpretation:'UTC_ASSUMED_FOR_UNZONED_PROVIDER_DATES',provider_snapshot_guarantee:false,negative_eligible:false,raw_response_sha256:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',raw)),byte=>byte.toString(16).padStart(2,'0')).join('')};
}

export async function fetchSkybotRequest(request,{fetch:fetcher=globalThis.fetch,signal}={}){
  if(request.origin!==contract.origin||![contract.cone.path,contract.status.path].includes(request.path))throw new Error('SkyBoT origin or path is not pinned');
  signal?.throwIfAborted();const url=new URL(request.path,request.origin);for(const [key,value] of Object.entries(request.params??{}))url.searchParams.set(key,String(value));
  const timeout=AbortSignal.timeout(policy.bounds.timeout_seconds*1000),requestSignal=signal?AbortSignal.any([signal,timeout]):timeout;
  const response=await fetcher(url,{method:'GET',redirect:'manual',headers:{Accept:request.path===contract.status.path?'application/json':'application/x-votable+xml, text/xml'},signal:requestSignal});
  if(response.status>=300&&response.status<400){await response.body?.cancel();throw new Error('SkyBoT redirect rejected');}
  const maximum=request.path===contract.status.path?policy.bounds.max_status_response_bytes:policy.bounds.max_response_bytes,chunks=[];let size=0,truncated=false;
  if(response.body){const reader=response.body.getReader();try{while(size<=maximum){const {done,value}=await reader.read();if(done)break;const keep=value.subarray(0,maximum+1-size);chunks.push(keep);size+=keep.length;if(size>maximum){truncated=true;await reader.cancel();break;}}}finally{reader.releaseLock();}}
  const body=new Uint8Array(size);let offset=0;for(const chunk of chunks){body.set(chunk,offset);offset+=chunk.length;}
  return {status_code:response.status,content_type:response.headers.get('content-type')??'',body,body_truncated:truncated};
}

export async function parseSkybotStatus(payload,contentType,requestedEpochs){
  if(payload.length>policy.bounds.max_status_response_bytes)throw new Error('SkyBoT status response exceeds the byte limit');
  if(contentType.toLowerCase().split(';',1)[0].trim()!=='application/json')throw new Error('SkyBoT status content type is invalid');
  let value;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(payload));}catch{throw new Error('SkyBoT status response is invalid JSON');}
  if(!Array.isArray(value)||value.length!==1||!value[0]||Array.isArray(value[0])||typeof value[0]!=='object')throw new Error('SkyBoT status JSON must be a one-element array');
  const row=value[0],required=Object.keys(contract.status.required_fields);
  if(Object.keys(row).sort().join('\0')!==required.sort().join('\0'))throw new Error('SkyBoT status fields drifted');
  if(typeof row.Status!=='string'||!contract.status.allowed_states.includes(row.Status.toLowerCase()))throw new Error('SkyBoT status state is invalid');
  const start=Number(row.Date_start),end=Number(row.Date_end);
  if(typeof row.Date_start==='boolean'||typeof row.Date_end==='boolean'||!Number.isFinite(start)||!Number.isFinite(end))throw new Error('status period must be finite');
  if(start>end)throw new Error('SkyBoT status period is reversed');
  const countKeys=['obj_aster','obj_planet','obj_satel','obj_comet'];
  if(countKeys.some(key=>!Number.isInteger(row[key])||row[key]<0))throw new Error('SkyBoT status object count is invalid');
  if(typeof row.Last_update!=='string'||!row.Last_update||Array.from(row.Last_update).length>policy.bounds.max_string_characters||!Number.isFinite(Date.parse(row.Last_update)))throw new Error('SkyBoT status last-update value is invalid');
  const normalized={schema_version:'skybot-status-normalized-v1',available:row.Status.toLowerCase()==='ok',state:row.Status.toLowerCase(),date_start_jd:start,date_end_jd:end,last_update:row.Last_update,object_counts:Object.fromEntries(countKeys.map(key=>[key,row[key]])),requested_epoch_count:requestedEpochs.length,all_requested_epochs_covered:requestedEpochs.every(epoch=>start<=Number(epoch)&&Number(epoch)<=end)};
  normalized.observed_state_fingerprint=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(statusCanonical(normalized)))),byte=>byte.toString(16).padStart(2,'0')).join('');return normalized;
}

export function skybotProviderFence(before,after){
  if(before?.available!==true||after?.available!==true||before.all_requested_epochs_covered!==true||after.all_requested_epochs_covered!==true||!Number.isSafeInteger(before.requested_epoch_count)||before.requested_epoch_count<=0||before.requested_epoch_count!==after.requested_epoch_count)return 'unavailable';
  if(!before.observed_state_fingerprint||!after.observed_state_fingerprint)return 'unverified';
  return before.observed_state_fingerprint===after.observed_state_fingerprint?'compatible':'changed';
}

export function normalizeSkybotResponse({statusCode,contentType='',raw=new Uint8Array(),bodyTruncated=false,errors=[],request=null,parserVersion=policy.parser_version}){
  if(parserVersion!=='skybot-votable-strict-v4')throw new Error('SkyBoT parser version is unsupported');
  const empty=(parse_state,response_completeness,extra={})=>[{schema_version:'skybot-normalized-response-v2',parse_state,response_completeness,row_count:0,candidates:[],...extra},response_completeness==='complete'?'COMPLETE':parse_state==='UNAVAILABLE'||parse_state==='HTTP_FAILURE'||parse_state==='CONTENT_TYPE_REJECTED'?'UNAVAILABLE':'INCOMPLETE'];
  if(statusCode==null)return empty('UNAVAILABLE','unknown',{errors});
  if(bodyTruncated||raw.length>policy.bounds.max_response_bytes)return empty('BOUND_EXCEEDED','partial');
  if(statusCode===204)return empty('EMPTY_204','complete');
  if(statusCode!==200)return empty('HTTP_FAILURE','unknown');
  const normalizedType=contentType.toLowerCase().replaceAll(' ','');
  if(!contract.cone.allowed_content_types.some(item=>normalizedType.startsWith(item.toLowerCase().replaceAll(' ',''))))return empty('CONTENT_TYPE_REJECTED','unknown');
  try{
    const normalized=parseSkybotVotable(raw,{request});
    if(request)for(const candidate of normalized.candidates){
      const rad=Math.PI/180,delta=((candidate.predicted_ra_deg-request.query_center_ra_deg+180)%360+360)%360-180;
      const cosine=Math.sin(request.query_center_dec_deg*rad)*Math.sin(candidate.predicted_dec_deg*rad)+Math.cos(request.query_center_dec_deg*rad)*Math.cos(candidate.predicted_dec_deg*rad)*Math.cos(delta*rad);
      const distance=Math.acos(Math.max(-1,Math.min(1,cosine)))/rad*3600;
      const residual=candidate.provider_reported_distance_arcsec==null?null:Math.abs(distance-candidate.provider_reported_distance_arcsec);
      candidate.computed_query_distance_arcsec=distance;candidate.provider_distance_residual_arcsec=residual;
      if(residual!=null&&residual>contract.coordinate_crosschecks.provider_distance_max_residual_arcsec)throw new Error('SkyBoT provider angular distance is inconsistent with hidden coordinates');
    }
    return [normalized,normalized.response_completeness==='complete'?'COMPLETE':'INCOMPLETE'];
  }catch(error){
    const detail=String(error.message).toLowerCase(),parseState=['schema','unit','datatype','field'].some(token=>detail.includes(token))?'SCHEMA_DRIFT':'PARSE_FAILED';
    return empty(parseState,'unknown',{error_type:'ValueError'});
  }
}

export async function matchSsoCandidates(epochs,searches,{providerStateFence='compatible'}={}){
  const byCandid=new Map(),identities=new Map();let unresolved=0;
  for(const search of searches){
    const candid=String(search.candid);if(!byCandid.has(candid))byCandid.set(candid,[]);byCandid.get(candid).push(search);
    for(const row of search.candidates??[]){
      const key=row.canonical_identity;if(!key){unresolved++;continue;}
      if(!identities.has(key))identities.set(key,{number:row.number??null,designations:new Set(),classes:new Set(),rows:new Map()});
      const identity=identities.get(key);identity.designations.add(String(row.designation));if(row.object_class)identity.classes.add(String(row.object_class));
      if(!identity.rows.has(candid))identity.rows.set(candid,[]);identity.rows.get(candid).push(row);
    }
  }
  const candids=epochs.map(e=>String(e.candid)),sufficient=new Set(candids).size>=2;
  const midpoints=epochs.filter(e=>e.midpoint_jd!=null).map(e=>Number(e.midpoint_jd));
  const evaluated=[],compatible=[],conflicted=[];
  const digest=sha256;
  for(const key of [...identities.keys()].sort()){
    const identity=identities.get(key),results=[],residuals=[];let returned=0,matches=0,absent=0,duplicates=0,conflicts=0;
    for(const epoch of epochs){
      const candid=String(epoch.candid),rows=identity.rows.get(candid)??[],queries=byCandid.get(candid)??[],unique=new Map();
      for(const row of rows)unique.set(await digest(row),row);
      duplicates+=Math.max(0,rows.length-unique.size);
      const row=unique.size===1?[...unique.values()][0]:null,limitations=[];
      if(unique.size>1){conflicts+=unique.size;limitations.push('CONFLICTING_DUPLICATE_IDENTITY_IN_EPOCH_CONE');}
      else if(rows.length>1)limitations.push('EXACT_DUPLICATE_IDENTITY_ROWS_COLLAPSED');
      let uncertainty=epoch.position_uncertainty_arcsec,origin=epoch.position_uncertainty_origin||'UNKNOWN';
      if(uncertainty==null){uncertainty=policy.search_zone.default_candidate_uncertainty_arcsec;origin='CONFIG_DEFAULT';limitations.push('DEFAULT_POSITION_UNCERTAINTY_USED');}
      const providerUncertainty=row?.provider_uncertainty_arcsec??null;
      const rate=row?.predicted_dra_cosdec_arcsec_per_hour!=null&&row?.predicted_ddec_arcsec_per_hour!=null?Math.hypot(Number(row.predicted_dra_cosdec_arcsec_per_hour),Number(row.predicted_ddec_arcsec_per_hour)):null;
      let allowance=policy.search_zone.base_compatibility_arcsec+Number(uncertainty);
      if(providerUncertainty===null)limitations.push('PROVIDER_POSITION_UNCERTAINTY_UNAVAILABLE');
      else if(providerUncertainty>policy.search_zone.maximum_eligible_provider_uncertainty_arcsec)limitations.push('PROVIDER_POSITION_UNCERTAINTY_EXCEEDS_POLICY');
      else allowance+=Number(providerUncertainty);
      if(rate!==null)allowance+=policy.search_zone.time_uncertainty_seconds*rate/3600;
      let dra=null,ddec=null,radial=null,ok=null;
      if(row){
        returned++;const rad=Math.PI/180,delta=((row.predicted_ra_deg-epoch.ra_deg+180)%360+360)%360-180;
        dra=delta*Math.cos((epoch.dec_deg+row.predicted_dec_deg)/2*rad)*3600;ddec=(row.predicted_dec_deg-epoch.dec_deg)*3600;
        const cosine=Math.sin(epoch.dec_deg*rad)*Math.sin(row.predicted_dec_deg*rad)+Math.cos(epoch.dec_deg*rad)*Math.cos(row.predicted_dec_deg*rad)*Math.cos(delta*rad);
        radial=Math.acos(Math.max(-1,Math.min(1,cosine)))/rad*3600;residuals.push(radial);
        ok=!limitations.includes('PROVIDER_POSITION_UNCERTAINTY_EXCEEDS_POLICY')&&radial<=allowance;if(ok)matches++;
      }else if(queries.length===1&&queries[0].query_state==='COMPLETE')absent++;
      results.push({candid,observation_midpoint_jd:epoch.midpoint_jd??null,measured_ra_deg:epoch.ra_deg??null,measured_dec_deg:epoch.dec_deg??null,predicted_ra_deg:row?.predicted_ra_deg??null,predicted_dec_deg:row?.predicted_dec_deg??null,prediction_source:row?'skybot_cone':'not_available',returned_in_epoch_cone:!!row,dra_cosdec_arcsec:dra,ddec_arcsec:ddec,radial_residual_arcsec:radial,measurement_uncertainty_arcsec:uncertainty,measurement_uncertainty_origin:origin,provider_uncertainty_arcsec:providerUncertainty,timing_uncertainty_seconds:policy.search_zone.time_uncertainty_seconds,predicted_rate_arcsec_per_hour:rate,combined_allowance_arcsec:allowance,epoch_compatible:ok,normalized_row_count:rows.length,unique_normalized_row_count:unique.size,normalized_row_sha256:[...unique.keys()].sort(),limitation_codes:[...new Set(limitations)].sort()});
    }
    const ok=!conflicts&&sufficient&&returned===epochs.length&&matches===epochs.length&&absent===0;
    if(ok)compatible.push(key);else if(returned>0&&(matches<returned||absent>0))conflicted.push(key);
    evaluated.push({canonical_identity:key,number:identity.number,designations:[...identity.designations].sort(),object_classes:[...identity.classes].sort(),returned_epoch_count:returned,compatible_epoch_count:matches,policy_sufficient_epoch_count:2,effective_observation_count:residuals.length,exact_duplicate_rows_collapsed:duplicates,conflicting_duplicate_rows:conflicts,rms_residual_arcsec:residuals.length?Math.sqrt(residuals.reduce((s,x)=>s+x*x,0)/residuals.length):null,maximum_residual_arcsec:residuals.length?Math.max(...residuals):null,time_baseline_days:midpoints.length>=2?Math.max(...midpoints)-Math.min(...midpoints):0,compatible:ok,epochs:results});
  }
  const complete=epochs.length>0&&new Set(candids).size===candids.length&&byCandid.size===new Set(candids).size&&candids.every(c=>byCandid.get(c)?.length===1&&byCandid.get(c)[0].query_state==='COMPLETE');
  const diagnostic=compatible.length===1?'COMPATIBLE':compatible.length>1?'AMBIGUOUS':conflicted.length?'CONFLICTED':!identities.size?(epochs.length?'NO_ELIGIBLE_MATCH':'NONE'):'NONE';
  const duplicates=evaluated.some(e=>e.conflicting_duplicate_rows),fenced=['compatible','contract_guaranteed'].includes(providerStateFence);
  let conclusion='INDETERMINATE';
  if(complete&&sufficient&&!duplicates){if(['COMPATIBLE','AMBIGUOUS'].includes(diagnostic))conclusion=diagnostic;else if(fenced&&(diagnostic==='CONFLICTED'||diagnostic==='NO_ELIGIBLE_MATCH'&&!unresolved))conclusion=diagnostic;}
  const limitations=['UNCALIBRATED_MATCHER'];if(unresolved)limitations.push('UNRESOLVED_UNNUMBERED_IDENTITIES_PRESENT');if(!sufficient)limitations.push('NO_INDEPENDENT_CONFIRMATION_EPOCH');if(duplicates)limitations.push('CONFLICTING_DUPLICATE_IDENTITY_ROWS');if(!complete)limitations.push('INCOMPLETE_EPOCH_QUERY_SCOPE');if(!fenced)limitations.push(`PROVIDER_STATE_FENCE_${providerStateFence.toUpperCase()}`);
  const origins={};for(const identity of evaluated)for(const epoch of identity.epochs)origins[epoch.measurement_uncertainty_origin]=(origins[epoch.measurement_uncertainty_origin]??0)+1;
  return {schema_version:'sso-matcher-report-v1',provider:policy.provider,provider_adapter_version:policy.adapter_version,provider_contract_version:policy.provider_contract_version,matcher_version:policy.matcher_version,coordinate_mapping_version:policy.coordinate_mapping_version,uncertainty_policy_version:policy.uncertainty_policy_version,threshold_policy_version:policy.threshold_policy_version,calibration_state:'UNCALIBRATED',provider_state_fence:providerStateFence,search_scope_complete:complete,diagnostic_conclusion:diagnostic,conclusion,selected_identity:compatible.length===1?compatible[0]:null,compatible_identity_count:compatible.length,identities_evaluated:evaluated.length,unresolved_identity_rows:unresolved,identity_recurrence_counts:{one_epoch:evaluated.filter(x=>x.returned_epoch_count===1).length,two_epochs:evaluated.filter(x=>x.returned_epoch_count===2).length,policy_sufficient_epochs:evaluated.filter(x=>x.returned_epoch_count>=2).length},measurement_uncertainty_origin_counts:Object.fromEntries(Object.entries(origins).sort()),identities:evaluated,limitation_codes:limitations.sort()};
}
const decimal=(value,places=12)=>{const text=pythonFixed(value,places).replace(/0+$/u,'').replace(/\.$/u,'');return text==='-0'||!text?'0':text;};
function number(value,name,min=-Infinity,max=Infinity){
  if(value==null||typeof value==='string'&&!value.trim())throw new Error(`${name} is not numeric`);
  const n=Number(value);if(Number.isNaN(n)&&String(value).toLowerCase()!=='nan')throw new Error(`${name} is not numeric`);
  if(!Number.isFinite(n))throw new Error(`${name} must be finite`);
  if(n<min)throw new Error(`${name} is below its allowed range`);
  if(n>max)throw new Error(`${name} is above its allowed range`);return n;
}
export function buildSkybotRequest(epoch,{radiusArcsec=null,providerContractVersion=null}={}){
  if(epoch.coordinate_frame!=='ztf_j2000')throw new Error('Only the accepted ZTF J2000 coordinate frame can be queried');
  const midpoint=number(epoch.midpoint_jd,'observation midpoint');
  if(midpoint<contract.cone.epoch_jd_min||midpoint>contract.cone.epoch_jd_max)throw new Error('observation midpoint is outside the documented SkyBoT period');
  const ra=number(epoch.ra_deg,'RA',0,360);if(ra>=360)throw new Error('RA is outside the allowed range');
  const dec=number(epoch.dec_deg,'Dec',-90,90),zone=policy.search_zone;
  const fallback=zone.base_compatibility_arcsec+zone.default_candidate_uncertainty_arcsec+zone.maximum_eligible_provider_uncertainty_arcsec+zone.time_uncertainty_seconds*zone.maximum_rate_arcsec_per_hour/3600;
  const radius=number(radiusArcsec??fallback,'query radius',0);
  if(radius>policy.bounds.max_query_radius_arcsec)throw new Error('query radius exceeds the configured safe bound');
  return {schema_version:'skybot-cone-request-v1',provider:policy.provider,provider_contract_version:providerContractVersion||policy.provider_contract_version,adapter_version:policy.adapter_version,origin:contract.origin,path:contract.cone.path,method:'GET',observer_code:policy.observer_code,measured_coordinate_frame:'ZTF_J2000',provider_coordinate_frame:'EQJ2000',coordinate_mapping_version:policy.coordinate_mapping_version,candid:String(epoch.candid),observation_start_jd:epoch.jd_start??null,exposure_seconds:epoch.exposure_seconds??null,observation_midpoint_jd:midpoint,time_scale:Object.hasOwn(epoch,'time_scale')?epoch.time_scale:'UTC',time_scale_source:Object.hasOwn(epoch,'time_scale_source')?epoch.time_scale_source:contract.ztf_time.source_version,query_time_jd:midpoint,query_center_ra_deg:ra,query_center_dec_deg:dec,query_radius_arcsec:radius,params:{'-ep':decimal(midpoint,9),'-ra':decimal(ra),'-dec':decimal(dec),'-rs':decimal(radius),...contract.cone.params}};
}

function displayedCoordinate(value,hours){
  const parts=value.trim().replaceAll(':',' ').split(/\s+/u);
  if(parts.length!==3||parts.some(x=>Number.isNaN(Number(x))))throw new Error('SkyBoT displayed coordinate is malformed');
  const sign=parts[0].startsWith('-')?-1:1,[first,minute,second]=[Math.abs(Number(parts[0])),Number(parts[1]),Number(parts[2])];
  if(![first,minute,second].every(Number.isFinite)||minute<0||minute>=60||second<0||second>=60)throw new Error('SkyBoT displayed coordinate is out of range');
  if(hours){if(sign<0||first>=24)throw new Error('SkyBoT displayed RA is out of range');return (first+minute/60+second/3600)*15;}
  if(first>90||(first===90&&(minute||second)))throw new Error('SkyBoT displayed Dec is out of range');
  return sign*(first+minute/60+second/3600);
}

export function parseSkybotVotable(payload,{request=null}={}){
  const bounds=policy.bounds;
  if(payload.length>bounds.max_response_bytes)throw new Error('SkyBoT response exceeds the byte limit');
  const parser=new SaxesParser({xmlns:true}),stack=[];let root;
  parser.on('doctype',()=>{throw new Error('SkyBoT XML declarations are forbidden');});
  parser.on('opentag',tag=>{
    const node={name:tag.local,attrs:Object.fromEntries(Object.values(tag.attributes).map(a=>[a.name,a.value])),children:[],text:''};
    if(stack.length)stack.at(-1).children.push(node);else root=node;stack.push(node);
  });
  parser.on('text',value=>{if(stack.length)stack.at(-1).text+=value;});
  parser.on('cdata',value=>{if(stack.length)stack.at(-1).text+=value;});
  parser.on('closetag',()=>stack.pop());
  try{parser.write(new TextDecoder('utf-8',{fatal:true}).decode(payload)).close();}catch(error){if(error.message==='SkyBoT XML declarations are forbidden')throw error;throw new Error('SkyBoT response is malformed XML');}
  const children=(node,name)=>node.children.filter(x=>x.name===name);
  if(!root||root.name!=='VOTABLE'||!['1.3','1.4','1.5'].includes(root.attrs.version))throw new Error('SkyBoT VOTable version is unsupported');
  const resources=children(root,'RESOURCE');if(resources.length!==1)throw new Error('SkyBoT VOTable must contain exactly one RESOURCE');
  const resource=resources[0],tables=children(resource,'TABLE');if(tables.length!==1)throw new Error('SkyBoT VOTable must contain exactly one result TABLE');
  const table=tables[0],data=children(table,'DATA'),tabledata=data.length===1?children(data[0],'TABLEDATA'):[];
  if(data.length!==1||tabledata.length!==1)throw new Error('SkyBoT VOTable result must contain exactly one TABLEDATA');
  const status=node=>node.name==='INFO'&&(node.attrs.name||'').trim().toUpperCase()==='QUERY_STATUS';
  const all=[];const visit=node=>{if(status(node))all.push(node);node.children.forEach(visit);};visit(root);
  const outer=root.children.filter(status),inner=resource.children.filter(status);
  if(!all.length||outer.length>1||inner.length>1||all.length!==outer.length+inner.length)throw new Error('SkyBoT query statuses are missing, duplicated, or misplaced');
  const statuses=all.map(x=>(x.attrs.value||'').trim().toUpperCase());
  if(statuses.includes('ERROR')){
    if(outer.length!==1||inner.length!==1||statuses.join('\0')!=='OK\0ERROR')throw new Error('SkyBoT query status is an unrecognized error');
    const signature=contract.cone.http_200_empty_votable,resultStatus=inner[0];
    if(resource.attrs.name!==signature.resource_name||table.attrs.ID!==signature.table_id||table.attrs.name!==signature.table_name||table.attrs.nrows!==String(signature.declared_rows))throw new Error('SkyBoT complete-empty status or table signature drifted');
    const message=resultStatus.text.trim();if(Array.from(message).length>bounds.max_string_characters)throw new Error('SkyBoT complete-empty message exceeds the string limit');
    const pattern=/^No solar system object was found in the requested FOV: RA\(deg,hms\) DEC\(deg,dms\): ((?:0|[1-9][0-9]{0,2})(?:\.[0-9]+)?) \(([0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?)\) ([+-]?(?:0|[1-9][0-9]{0,2})(?:\.[0-9]+)?) \(([+-][0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?)\) EPOCH: ([0-9]{4})-([0-9]{2})-([0-9]{2}) ([0-9]{2}):([0-9]{2}):([0-9]{2})\.([0-9]+)$/u;
    const match=pattern.exec(message);if(!match||!message.startsWith(signature.message_prefix))throw new Error('SkyBoT complete-empty message signature drifted');
    const ra=number(match[1],'empty-result RA',0,360);if(ra>=360)throw new Error('SkyBoT complete-empty RA is outside the allowed range');const dec=number(match[3],'empty-result Dec',-90,90);
    const shownRa=displayedCoordinate(match[2],true),shownDec=displayedCoordinate(match[4],false),rad=Math.PI/180,delta=((ra-shownRa+180)%360+360)%360-180;
    const coordinateResidual=Math.acos(Math.max(-1,Math.min(1,Math.sin(shownDec*rad)*Math.sin(dec*rad)+Math.cos(shownDec*rad)*Math.cos(dec*rad)*Math.cos(delta*rad))))/rad*3600;
    if(coordinateResidual>contract.coordinate_crosschecks.display_coordinate_max_residual_arcsec)throw new Error('SkyBoT complete-empty displayed coordinates are inconsistent');
    if(match[11].length!==signature.message_epoch_fraction_digits||Number(match[10])>60||Number(match[10])===60&&!/^0+$/u.test(match[11]))throw new Error('SkyBoT complete-empty epoch is malformed');
    if(!request||!request.params||typeof request.params!=='object')throw new Error('SkyBoT complete-empty request binding is unavailable');
    const directInfo=(id,name)=>{const found=root.children.filter(node=>node.name==='INFO'&&(node.attrs.ID===id||node.attrs.name===name));if(found.length!==1||found[0].attrs.ID!==id||found[0].attrs.name!==name)throw new Error('SkyBoT complete-empty request binding metadata drifted');return found[0];};
    const target=directInfo(signature.request_target_info_id,signature.request_target_info_name),targetMatch=/^((?:0|[1-9][0-9]{0,2})(?:\.[0-9]+)?)([+-](?:0|[1-9][0-9]{0,2})(?:\.[0-9]+)?),rs=((?:0|[1-9][0-9]*)(?:\.[0-9]+)?)$/u.exec((target.attrs.value||'').trim());
    if(!targetMatch)throw new Error('SkyBoT complete-empty request target is malformed');
    const echoes=[[targetMatch[1],request.params['-ra']],[targetMatch[2],request.params['-dec']],[targetMatch[3],request.params['-rs']],[match[1],request.params['-ra']],[match[3],request.params['-dec']]];
    if(echoes.some(([a,b])=>!Number.isFinite(Number(a))||!Number.isFinite(Number(b))||Math.abs(Number(a)-Number(b))>Math.max(ulp(Number(a)),ulp(Number(b)))*signature.message_coordinate_max_ulps))throw new Error('SkyBoT complete-empty request target does not match the issued query');
    const epoch=(directInfo(signature.request_epoch_info_id,signature.request_epoch_info_name).attrs.value||'').trim(),decimalNormalize=value=>{const parsed=/^([+-]?)(\d+)(?:\.(\d*))?$/u.exec(String(value));if(!parsed)return null;const [,sign,whole,frac='']=parsed,f=frac.replace(/0+$/u,'');return `${sign==='+'?'':sign}${whole.replace(/^0+(?=\d)/u,'')}${f?`.${f}`:''}`;};
    if(decimalNormalize(epoch)!==decimalNormalize(request.params['-ep']))throw new Error('SkyBoT complete-empty request epoch does not match the issued query');
    const second=Number(match[10]),millis=Date.UTC(Number(match[5]),Number(match[6])-1,Number(match[7]),Number(match[8]),Number(match[9]),Math.min(second,59)),date=new Date(millis);
    if(date.getUTCFullYear()!==Number(match[5])||date.getUTCMonth()!==Number(match[6])-1||date.getUTCDate()!==Number(match[7])||date.getUTCHours()!==Number(match[8])||date.getUTCMinutes()!==Number(match[9]))throw new Error('SkyBoT complete-empty epoch is malformed');
    const messageSeconds=millis/1000+(second===60?1:0)+Number(`0.${match[11]}`),epochSeconds=(Number(epoch)-2440587.5)*86400;
    if(Math.abs(messageSeconds-epochSeconds)>0.5*10**-match[11].length)throw new Error('SkyBoT complete-empty message epoch does not match the issued query');
    const fields=children(table,'FIELD'),rows=children(tabledata[0],'TR'),allRows=[],cells=[];const collect=node=>{if(node.name==='TR')allRows.push(node);if(node.name==='TD')cells.push(node);node.children.forEach(collect);};collect(root);
    if(fields.length!==signature.field_count||rows.length!==signature.actual_rows||allRows.length||cells.length||tabledata[0].children.length)throw new Error('SkyBoT complete-empty response contains candidate fields or rows');
    return {schema_version:'skybot-normalized-response-v2',parse_state:'EMPTY_VOTABLE',empty_signature_version:signature.signature_version,response_completeness:'complete',row_count:0,candidates:[]};
  }
  if(statuses.some(x=>!['OK','OVERFLOW'].includes(x)))throw new Error('SkyBoT query status is an unrecognized error');
  if(statuses.length===2&&statuses[0]!==statuses[1])throw new Error('SkyBoT query statuses conflict');
  const fields=children(table,'FIELD'),byId=new Map(),keys=[];
  if(!fields.length||fields.length>bounds.max_fields)throw new Error('SkyBoT field count is outside the allowed bound');
  for(const field of fields){const id=(field.attrs.ID||field.attrs.name||'').trim();if(!id||Array.from(id).length>bounds.max_string_characters)throw new Error('SkyBoT FIELD has an invalid identifier');const key=id.toLowerCase();if(byId.has(key))throw new Error('SkyBoT FIELD identifiers are duplicated');byId.set(key,field.attrs);keys.push(key);}
  for(const expected of contract.votable_basic_fields){
    const actual=byId.get(expected.id);if(!actual)throw new Error('SkyBoT basic VOTable schema drifted');
    if(expected.unit!==null&&actual.unit!==expected.unit)throw new Error(`SkyBoT ${expected.id} unit is invalid`);
    if(!expected.datatypes.includes(actual.datatype))throw new Error(`SkyBoT ${expected.id} datatype is invalid`);
  }
  const rows=children(tabledata[0],'TR');
  if(table.attrs.nrows!==undefined&&(!/^\d+$/u.test(table.attrs.nrows)||Number(table.attrs.nrows)!==rows.length))throw new Error('SkyBoT declared and actual row counts differ');
  if(rows.length>bounds.max_rows_per_cone)throw new Error('SkyBoT row limit exceeded');
  const candidates=rows.map((row,i)=>{
    const cells=children(row,'TD').map(x=>x.text);
    if(cells.length!==fields.length)throw new Error(`SkyBoT row ${i+1} has the wrong field count`);
    if(cells.some(x=>Array.from(x).length>bounds.max_string_characters))throw new Error('SkyBoT string limit exceeded');
    const r=Object.fromEntries(keys.map((key,j)=>[key,cells[j]]));
    const ra=number(r._raj2000,'predicted RA',0,360);if(ra>=360)throw new Error('predicted RA is outside the allowed range');
    const dec=number(r._decj2000,'predicted Dec',-90,90),displayRa=displayedCoordinate(r.ra,true),displayDec=displayedCoordinate(r.de,false),rad=Math.PI/180;
    const delta=((ra-displayRa+180)%360+360)%360-180;
    const cosine=Math.sin(displayDec*rad)*Math.sin(dec*rad)+Math.cos(displayDec*rad)*Math.cos(dec*rad)*Math.cos(delta*rad);
    const residual=Math.acos(Math.max(-1,Math.min(1,cosine)))/rad*3600;
    if(residual>contract.coordinate_crosschecks.display_coordinate_max_residual_arcsec)throw new Error('SkyBoT hidden and displayed coordinates are inconsistent');
    const raw=r.num.trim(),id=!raw||contract.value_normalization.unnumbered_object_number_sentinels.includes(raw)?null:raw;
    if(raw==='-'&&!['char','unicodeChar'].includes(byId.get('num').datatype))throw new Error('SkyBoT unnumbered identity sentinel has an invalid datatype');
    if(id!==null&&!/^(0|[1-9]\d*)$/u.test(id))throw new Error('SkyBoT numbered identity is invalid');
    const designation=r.name.trim();if(!designation)throw new Error('SkyBoT designation is empty');
    const limitations=id===null?['UNRESOLVED_UNNUMBERED_IDENTITY']:[];
    let external=r.externallink.trim()||null;
    if(external){let valid=false;try{const u=new URL(external);valid=u.protocol==='https:'&&u.hostname==='ssp.imcce.fr'&&!/^https:\/\/[^/]*:\d/u.test(external);}catch{}if(!valid){external=null;limitations.push('UNTRUSTED_EXTERNAL_REFERENCE_EXCLUDED');}}
    const result={canonical_identity:id===null?null:`mpc_number:${id}`,identity_kind:id===null?'UNRESOLVED_DESIGNATION':'MPC_NUMBER',number:id,designation,aliases:[designation],provider_external_reference:external,object_class:r.class.trim()||null,predicted_ra_deg:ra,predicted_dec_deg:dec,display_ra_deg:displayRa,display_dec_deg:displayDec,display_coordinate_residual_arcsec:residual,limitation_codes:limitations};
    for(const [field,target,label,min] of [['errpos','provider_uncertainty_arcsec','provider uncertainty',0],['angdist','provider_reported_distance_arcsec','provider distance',0],['dracosdec','predicted_dra_cosdec_arcsec_per_hour','RA motion',-Infinity],['ddec','predicted_ddec_arcsec_per_hour','Dec motion',-Infinity],['magv','predicted_magnitude_v','V magnitude',-Infinity],['dgeo','observer_distance_au','observer distance',0],['dhelio','heliocentric_distance_au','heliocentric distance',0]])result[target]=r[field].trim()?number(r[field].trim(),label,min):null;
    return result;
  });
  const required=contract.votable_basic_fields.map(x=>x.id).sort();
  return {schema_version:'skybot-normalized-response-v2',parse_state:'PARSED',response_completeness:statuses.includes('OVERFLOW')?'partial':'complete',row_count:candidates.length,trusted_field_ids:required,unknown_field_count:keys.filter(k=>!required.includes(k)).length,candidates};
}
