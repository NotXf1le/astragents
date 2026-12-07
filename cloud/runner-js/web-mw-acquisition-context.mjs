// Server-owned, verified bundle context. Initially expose only Swift LSXPS;
// no model-supplied target, endpoint, request parameters, or timestamps.
import {verifyCloudBundle} from './protocol.mjs';
import {readBoundedZip} from './zip.mjs';
import {parseJsonBytes,sha256Hex,utf8,stableJson} from './json.mjs';
import {scientificResources} from './scientific-resources.generated.mjs';
import {canonicalCandid} from './provider-boundaries.mjs';
import {acquireMwProvider} from './mw-acquisition.mjs';
import {assembleMwArtifact} from './mw-artifact.mjs';
export const WEB_MW_TESTS=Object.freeze(['multiwavelength:xray']);
export function makeWebMwContext(loader){
 return async args=>{
  const {state,pending}=args;
  if(pending.tool!=='multiwavelength'||pending.purpose!=='xray')return null;
  const loaded=await loader.load(args);
  if(!loaded)return null;
  const verified=await verifyCloudBundle(loaded);
  const desc=verified.artifacts.find(x=>x.kind==='PACKET_ARCHIVE'),bytes=loaded.artifacts.get('PACKET_ARCHIVE');
  if(!desc||desc.sha256!==state.packetHash||await sha256Hex(bytes)!==state.packetHash||Date.parse(verified.created_at_utc)>Date.parse(state.cutoff))return null;
  const files=await readBoundedZip(bytes,{maxEntries:1000,maxBytes:64*1024*1024,maxEntryBytes:16*1024*1024});
  const packet=parseJsonBytes(files.get('packet.json'),'packet');
  const ra=packet.coordinates?.ra_deg,dec=packet.coordinates?.dec_deg,jd=packet.snapshot?.cutoff_jd;
  if(packet.packet_id!==state.objectId||!Number.isFinite(ra)||ra<0||ra>=360||!Number.isFinite(dec)||dec<-90||dec>90||!Number.isFinite(jd))return null;
  const trigger=canonicalCandid(packet.snapshot.trigger_candid);
  if(trigger!==verified.trigger_candid)return null;
  const target={ra_deg:ra,dec_deg:dec,trigger_jd:jd,trigger_mjd:jd-2400000.5,trigger_candid:trigger};
  const binding={schema_version:'web-mw-decision-binding-v1',packet_id:state.objectId,packet_archive_sha256:state.packetHash,decision_attempt_id:state.id,created_at_utc:state.cutoff};
  return {packet,verifiedPacketHash:state.packetHash,binding,bindingBytes:utf8(stableJson(binding)),target,trustedConfig:scientificResources.multiwavelength};
 };
}
export function makeWebMwAcquisition({fetcher=globalThis.fetch,now=()=>new Date().toISOString()}={}){
 return async ({context,domain,signal})=>{
  if(domain!=='X_RAY')throw Error('WEB_MW_DOMAIN_UNAVAILABLE');
  const {packet,binding,bindingBytes,target,trustedConfig:config}=context;
  const queryStartedAt=now();
  const acquisition=await acquireMwProvider('SWIFT_LSXPS',{target,config,fetch:fetcher,signal,now});
  const queryCompletedAt=now();
  return (await assembleMwArtifact({packet,binding,bindingBytes,target,request:{domains:[domain],window_before_days:30,window_after_days:0},config,acquisitions:[acquisition],queryStartedAt,queryCompletedAt})).zipBytes;
 };
}
