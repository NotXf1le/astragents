import policy from '../../resources/pipeline/config/native_astrometry.json' with {type:'json'};
import {integer,finite,positiveDifference} from './detection-quality.mjs';
import {measureNativePositionCovariance} from './native-fit.mjs';
import {canonicalCandid} from './provider-boundaries.mjs';

const sha256=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');

// Rebuild a JS native artifact exclusively from captured responses. This does
// not grant a publication PASS: the enclosing scientific replay must also pass.
export async function replayNativeAstrometry(files){
  const artifactBytes=files.get('native_astrometry.json');
  if(!artifactBytes)throw new Error('NATIVE_ARTIFACT_MISSING');
  const stored=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(artifactBytes));
  if(stored.schema_version!=='ztf-native-astrometry-v1'||stored.status!=='AVAILABLE')throw new Error('NATIVE_REPLAY_STATUS_UNSUPPORTED');
  const policyBytes=new TextEncoder().encode(JSON.stringify(policy,Object.keys(policy).sort()));
  if(stored.policy_sha256!==await sha256(policyBytes)||JSON.stringify(stored.policy)!==JSON.stringify(policy))throw new Error('NATIVE_REPLAY_POLICY_MISMATCH');
  const descriptors=[{path:stored.metadata?.response_path,source_url:stored.metadata?.endpoint,source_query:stored.metadata?.query,sha256:stored.metadata?.response_sha256,bytes:stored.metadata?.response_bytes},...stored.products];
  const allowed=['native_metadata.csv','native_difference.fits','native_difference_psf.fits','native_science_mask.fits'];
  if(descriptors.length!==allowed.length||new Set(descriptors.map(x=>x.path)).size!==allowed.length||descriptors.some(x=>!allowed.includes(x.path)))throw new Error('NATIVE_REPLAY_PRODUCT_SET_INVALID');
  for(const descriptor of descriptors){
    const bytes=files.get(descriptor.path);
    if(!bytes||bytes.length!==descriptor.bytes||await sha256(bytes)!==descriptor.sha256)throw new Error('NATIVE_REPLAY_PRODUCT_HASH_MISMATCH');
  }
  const consumed=new Set();
  const fetch=async requested=>{
    const match=descriptors.find(item=>{
      const expected=new URL(item.source_url);
      for(const [key,value] of Object.entries(item.source_query??{}))expected.searchParams.set(key,value);
      return expected.href===requested.href;
    });
    if(!match||consumed.has(match.path))throw new Error('NATIVE_REPLAY_QUERY_MISMATCH');
    consumed.add(match.path);return new Response(files.get(match.path));
  };
  const rebuilt=await acquireNativeAstrometry({pid:stored.pid,field:stored.field,rcid:stored.rcid,fid:stored.fid,jd:stored.jd,ra:stored.alert_ra_deg,dec:stored.alert_dec_deg,isdiffpos:true},{epochId:stored.epoch_id,candid:stored.candid,fetch});
  if(consumed.size!==allowed.length||JSON.stringify(rebuilt.artifact)!==JSON.stringify(stored))throw new Error('NATIVE_REPLAY_ARTIFACT_MISMATCH');
  return rebuilt.artifact;
}
export async function acquireNativeAstrometry(candidate,{epochId,candid,...options}){
  const captured=await acquireNativeProducts(candidate,options);
  const metadata=captured.files.get('native_metadata.csv');
  // JS serialization is explicit; cross-language policy hash/release binding
  // must be resolved before this artifact is eligible for production replay.
  const policyBytes=new TextEncoder().encode(JSON.stringify(policy,Object.keys(policy).sort()));
  const artifact={schema_version:'ztf-native-astrometry-v1',algorithm_version:policy.algorithm_version,provider_version:policy.provider_version,policy_version:policy.schema_version,policy_sha256:await sha256(policyBytes),policy,epoch_id:epochId,candid:canonicalCandid(candid),pid:integer(candidate.pid),field:integer(candidate.field),rcid:integer(candidate.rcid),fid:integer(candidate.fid),jd:finite(candidate.jd),alert_ra_deg:finite(candidate.ra),alert_dec_deg:finite(candidate.dec),...captured.result,
    metadata:metadata?{endpoint:policy.metadata_endpoint,query:captured.metadataQuery,response_path:'native_metadata.csv',response_sha256:await sha256(metadata),response_bytes:metadata.length,matched_row:captured.metadataRow?Object.fromEntries(['pid','filefracday','field','ccdid','qid','filtercode','imgtypecode','obsjd','seeing'].map(key=>[key,captured.metadataRow[key]??null])):null}:null,
    products:captured.products};
  if(artifact.status==='UNAVAILABLE'&&metadata)artifact.diagnostics={unavailable_detail:artifact.limitation_codes[0]};
  if(artifact.status==='REJECTED')artifact.diagnostics={rejection_detail:artifact.limitation_codes[0]};
  captured.files.set('native_astrometry.json',new TextEncoder().encode(JSON.stringify(artifact,null,2)+'\n'));
  return {artifact,files:captured.files};
}

function metadataRows(bytes){
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes),rows=[];
  let row=[],field='',quoted=false;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quoted){if(c==='"'&&text[i+1]==='"'){field+='"';i++;}else if(c==='"')quoted=false;else field+=c;}
    else if(c==='"'&&!field)quoted=true;
    else if(c===','){row.push(field);field='';}
    else if(c==='\r'||c==='\n'){row.push(field);if(row.some(x=>x!==''))rows.push(row);row=[];field='';if(c==='\r'&&text[i+1]==='\n')i++;}
    else field+=c;
  }
  if(field||row.length){row.push(field);rows.push(row);}
  const headers=rows.shift()??[];
  return rows.map(values=>Object.fromEntries(headers.map((key,i)=>[key,values[i]??null])));
}

// Composed acquisition/measurement stage; returns immutable response bytes for
// the packet builder to register, not a ready-to-publish artifact.
export async function acquireNativeProducts(candidate,{signal,fetch:fetcher=globalThis.fetch,eligible=true}={}){
  const files=new Map(),products=[];
  let metadataRow=null,metadataQuery=null;
  const failed=(status,code)=>({files,products,metadataRow,metadataQuery,result:{status,limitation_codes:[code],measurement:null,diagnostics:null}});
  signal?.throwIfAborted();
  if(!eligible||positiveDifference(candidate.isdiffpos)!==true)return failed('NOT_APPLICABLE','NATIVE_ASTROMETRY_REQUIRES_VALID_POSITIVE_ALERT');
  if(['pid','field','rcid','fid'].some(k=>integer(candidate[k])===null)||['jd','ra','dec'].some(k=>finite(candidate[k])===null))return failed('UNAVAILABLE','NATIVE_PRODUCT_IDENTITY_FIELDS_UNAVAILABLE');
  if(!fetcher||policy.enabled!==true)return failed('UNAVAILABLE','NATIVE_PRODUCT_ACQUISITION_DISABLED');
  try{
  const query={WHERE:`pid=${candidate.pid}`,COLUMNS:'pid,filefracday,field,ccdid,qid,filtercode,imgtypecode,obsjd,seeing',ct:'csv'};
  metadataQuery=query;
  const bytes=await fetchNativeProduct(policy.metadata_endpoint,query,{maximumBytes:policy.max_metadata_bytes,signal,fetch:fetcher});
  files.set('native_metadata.csv',bytes);
  let rows;
  try{rows=metadataRows(bytes);}catch{throw new NativeProductUnavailable('NATIVE_METADATA_UNREADABLE');}
  const row=selectNativeMetadata(rows,candidate),base=nativeProductBase(row);
  metadataRow=row;
  const significant=x=>String(Number(Number(x).toPrecision(12)));
  const cutout={center:`${significant(candidate.ra)},${significant(candidate.dec)}`,size:`${policy.cutout_size_pixels}pix`,gzip:'false'};
  const specs=[['native_difference.fits','scimrefdiffimg.fits.fz',cutout],['native_difference_psf.fits','diffimgpsf.fits',null],['native_science_mask.fits','mskimg.fits',cutout]];
  for(const [name,suffix,params] of specs){
    signal?.throwIfAborted();
    const payload=await fetchNativeProduct(base+suffix,params,{maximumBytes:policy.max_product_bytes,signal,fetch:fetcher});
    files.set(name,payload);
    const digest=await crypto.subtle.digest('SHA-256',payload);
    products.push({path:name,source_url:base+suffix,source_query:params,sha256:Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join(''),bytes:payload.length});
  }
  let result;
  try{result=await measureNativePositionCovariance(...specs.map(([name])=>files.get(name)),{ra:Number(candidate.ra),dec:Number(candidate.dec)});}
  catch(error){
    signal?.throwIfAborted();
    if(!/^NATIVE_[A-Z_]+$/u.test(error.message))throw error;
    return failed('REJECTED',error.message);
  }
  return {files,metadataRow:row,metadataQuery:query,products,result};
  }catch(error){
    signal?.throwIfAborted();
    if(error instanceof NativeProductUnavailable)return failed('UNAVAILABLE',error.code);
    throw error;
  }
}

export function selectNativeMetadata(rows,candidate){
  if(!rows.length)throw new NativeProductUnavailable('NATIVE_ARCHIVE_METADATA_NOT_AVAILABLE');
  const rcid=integer(candidate.rcid),jd=finite(candidate.jd);
  const matching=rows.filter(row=>integer(row.pid)===integer(candidate.pid)&&integer(row.field)===integer(candidate.field)
    &&integer(row.ccdid)===(rcid===null?null:Math.floor(rcid/4)+1)&&integer(row.qid)===(rcid===null?null:((rcid%4)+4)%4+1)
    &&row.filtercode===({1:'zg',2:'zr',3:'zi'}[integer(candidate.fid)]??null)&&row.imgtypecode==='o'
    &&finite(row.obsjd)!==null&&jd!==null&&Math.abs(finite(row.obsjd)-jd)<=policy.metadata_jd_tolerance_days);
  if(matching.length!==1)throw new NativeProductUnavailable('NATIVE_METADATA_IDENTITY_MISMATCH');
  const row=matching[0];
  if(!/^[0-9]{14}$/u.test(row.filefracday??'')||(row.filefracday??'').length!==14)throw new NativeProductUnavailable('NATIVE_METADATA_FILEFRACDAY_INVALID');
  return row;
}

export function nativeProductBase(row){
  const date=String(row.filefracday),field=integer(row.field),ccd=integer(row.ccdid),qid=integer(row.qid);
  if(field===null||ccd===null||qid===null)throw new NativeProductUnavailable('NATIVE_METADATA_IDENTITY_MISMATCH');
  if(!/^z[gri]$/u.test(row.filtercode)||row.imgtypecode!=='o')throw new NativeProductUnavailable('NATIVE_METADATA_PRODUCT_CODE_INVALID');
  const padded=(value,size)=>value<0?'-'+String(-value).padStart(size-1,'0'):String(value).padStart(size,'0');
  return `${policy.product_root}/${date.slice(0,4)}/${date.slice(4,8)}/${date.slice(8)}/ztf_${date}_${padded(field,6)}_${row.filtercode}_c${padded(ccd,2)}_o_q${qid}_`;
}

export class NativeProductUnavailable extends Error{
  constructor(code){super(code);this.code=code;}
}
export async function fetchNativeProduct(url,params,{maximumBytes,timeoutSeconds=policy.request_timeout_seconds,signal,fetch:fetcher=globalThis.fetch}){
  if(!(url===policy.metadata_endpoint||url.startsWith(policy.product_root+'/')))throw new NativeProductUnavailable('UNPINNED_NATIVE_PRODUCT_HOST');
  signal?.throwIfAborted();
  const target=new URL(url);for(const [key,value] of Object.entries(params??{}))target.searchParams.set(key,value);
  const timeout=AbortSignal.timeout(timeoutSeconds*1000);
  try{
    const response=await fetcher(target,{method:'GET',redirect:'manual',headers:{Accept:'application/fits,text/csv,application/octet-stream'},signal:signal?AbortSignal.any([signal,timeout]):timeout});
    if(response.status===404){await response.body?.cancel();throw new NativeProductUnavailable('NATIVE_PRODUCT_NOT_FOUND');}
    if(!response.ok){await response.body?.cancel();throw new NativeProductUnavailable('NATIVE_PRODUCT_REQUEST_FAILED');}
    const declared=response.headers.get('content-length');
    if(declared!==null){
      if(!/^[+-]?\d+$/u.test(declared.trim())){await response.body?.cancel();throw new NativeProductUnavailable('NATIVE_PRODUCT_REQUEST_FAILED');}
      if(Number(declared)>maximumBytes){await response.body?.cancel();throw new NativeProductUnavailable('NATIVE_PRODUCT_TOO_LARGE');}
    }
    if(!response.body)return new Uint8Array();
    const reader=response.body.getReader(),chunks=[];let size=0;
    try{
      while(true){
        signal?.throwIfAborted();
        const {done,value}=await reader.read();if(done)break;
        size+=value.length;
        if(size>maximumBytes){await reader.cancel();throw new NativeProductUnavailable('NATIVE_PRODUCT_TOO_LARGE');}
        chunks.push(value);
      }
    }finally{reader.releaseLock();}
    const result=new Uint8Array(size);let offset=0;
    for(const chunk of chunks){result.set(chunk,offset);offset+=chunk.length;}
    return result;
  }catch(error){
    signal?.throwIfAborted();
    if(error instanceof NativeProductUnavailable)throw error;
    throw new NativeProductUnavailable('NATIVE_PRODUCT_REQUEST_FAILED');
  }
}
