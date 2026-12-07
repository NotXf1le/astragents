// Staged acquisition adapter; only a server-owned context and acquisition
// implementation may supply target, configuration, raw ZIP and timestamps.
import {sha256Hex} from './json.mjs';
import {projectWebMwReplay} from './web-mw-replay-projection.mjs';
const domains={xray:'X_RAY',infrared:'INFRARED',ultraviolet:'ULTRAVIOLET',radio:'RADIO'};
const max=32*1024*1024;
const key=hash=>'web-mw/sha256/'+hash;
async function readBytes(bucket,hash){
 if(!/^[0-9a-f]{64}$/.test(hash))throw Error('BAD_MW_HASH');
 const obj=await bucket.get(key(hash));
 if(!obj||!Number.isSafeInteger(obj.size)||obj.size<1||obj.size>max)throw Error('MW_ARTIFACT_UNAVAILABLE');
 const bytes=new Uint8Array(await obj.arrayBuffer());
 if(bytes.length!==obj.size||await sha256Hex(bytes)!==hash)throw Error('MW_ARTIFACT_CORRUPT');
 return bytes;
}
const toReceipt=r=>({jobId:r.job_id,callId:r.call_id,domain:r.domain,packetHash:r.packet_hash,artifactSha256:r.artifact_sha256,persistedAt:new Date(r.persisted_at).toISOString()});
export function makeWebMwReceiptTools({repository,bucket,clock,nowMs=()=>Date.now(),loadContext,acquire,authorize}){
 return {async execute(args){
  const {state,pending,lease,revision,signal}=args,domain=domains[pending.purpose];
  if(pending.tool!=='multiwavelength'||!domain)return {status:'UNAVAILABLE'};
  if(!await authorize(args))return {status:'UNAVAILABLE'};
  const context=await loadContext(args);
  if(!context)return {status:'UNAVAILABLE'};
  const c=()=>({lease,revision,domain,callId:pending.id,packetHash:state.packetHash,now:clock()});
  const reservation=await repository.reserve(c());
  if(reservation.status==='STALE'||reservation.status==='ABANDONED')return {status:'UNAVAILABLE'};
  let receipt=reservation.receipt;
  if(reservation.status==='ACQUIRED'){
   signal?.throwIfAborted();
   if(!await authorize(args))return {status:'UNAVAILABLE'};
   const zip=await acquire({context,domain,signal});
   if(!(zip instanceof Uint8Array)||!zip.length||zip.length>max)return {status:'INVALID'};
   const hash=await sha256Hex(zip);
   signal?.throwIfAborted();
   if(!await authorize(args))return {status:'UNAVAILABLE'};
   // Identical bytes only: never overwrite an existing content-addressed object.
   const existing=await bucket.get(key(hash));
   if(!existing)await bucket.put(key(hash),zip,{httpMetadata:{contentType:'application/zip'}});
   const stored=await readBytes(bucket,hash);
   const provisional=toReceipt({...receipt,artifact_sha256:hash,persisted_at:nowMs()});
   // Replay before sealing the receipt; an unavailable provider is still
   // durably recorded, but never counted as a scientific negative.
   const validated=await projectWebMwReplay({...context,state,pending,zipBytes:stored,receipt:provisional});
   if(validated.status==='INVALID')return validated;
   signal?.throwIfAborted();
   if(!await authorize(args))return {status:'UNAVAILABLE'};
   const persistedAtMs=nowMs();
   receipt=await repository.complete({...c(),now:Math.floor(persistedAtMs/1000)},hash,persistedAtMs);
   if(!receipt)return {status:'UNAVAILABLE'};
  }
  if(!receipt?.artifact_sha256||!await authorize(args))return {status:'UNAVAILABLE'};
  const zipBytes=await readBytes(bucket,receipt.artifact_sha256);
  const verified=toReceipt(receipt);
  const result=await projectWebMwReplay({...context,state,pending,zipBytes,receipt:verified});
  if(result.status==='COMPLETE')return {...result,liveReceipt:verified};
  return result;
 }};
}
