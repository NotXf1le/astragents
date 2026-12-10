// Bridge to the existing deterministic SkyBoT evidence verifier. The
// loader is a server-owned lookup of the job's immutable scientific bundle;
// no agent-supplied paths, credentials or network endpoints are accepted.
import {sha256Hex,parseJsonBytes,stableJson} from './json.mjs';
import {buildLiveEvidenceArtifacts} from './live-evidence.mjs';
import {parseCsv} from './verifier.mjs';
import {decodeFitsImage} from './fits-image.mjs';
import {descriptiveStampMorphology} from './stamp-morphology-context.mjs';
import {signedDifferenceHistory} from './signed-difference-history.mjs';
import {scientificResources} from './scientific-resources.generated.mjs';
import {deriveToolApplicability} from './web-research-applicability.mjs';
export const WEB_RESEARCH_TESTS = Object.freeze(['photometry:epochs','photometry:onset','stamps:morphology','solar_system:motion','solar_system:known_match']);
export function isWebResearchTest(tool,purpose) {return WEB_RESEARCH_TESTS.includes(tool+':'+purpose);}
// Preserve the existing deterministic scientific policy on every verified packet
// projection, independent of the model's choice of its first tool. Evidence is
// derived from the verifier's immutable packet, not the model's narrative.
async function assessPacket(verified,packet,packetFiles,packetSha256){
 const legacy=await buildLiveEvidenceArtifacts({packet,packetFiles,verification:verified,policy:scientificResources.liveEvidence});
 if(legacy.preflight.status!=='READY')return null;
 const policy=scientificResources.liveScientist;
 const terminal=new Set(policy.terminal_artifact_claim_codes),positive=new Set(policy.valid_positive_signal_claim_codes);
 const claims=legacy.evidence.evidence_items.filter(e=>e.origin==='ASTRAGENTS_DETERMINISTIC'&&e.reliability==='VALID'&&e.conclusion==='SUPPORTS'&&(terminal.has(e.claim_code)||positive.has(e.claim_code))).map(e=>({id:e.id,claimCode:e.claim_code,conclusion:e.conclusion,reliability:e.reliability,measurements:e.measurements,provenance:e.provenance}));
 const triggerEpoch=legacy.manifest.selected_epoch_ids?.[0];
 const triplet=legacy.manifest.visible_sources.filter(e=>e.epoch_id===triggerEpoch&&['science','template','difference'].includes(e.plane)).map(e=>({plane:e.plane,sourceId:e.source_id}));
 const facts=['PACKET_POLICY_CHECKED'];
 if(claims.some(e=>terminal.has(e.claimCode)))facts.push('TERMINAL_ARTIFACT');
 if(claims.some(e=>positive.has(e.claimCode)))facts.push('POSITIVE_SIGNAL');
 if(['science','template','difference'].every(plane=>triplet.some(e=>e.plane===plane)))facts.push('TRIGGER_TRIPLET_PRESENT');
 const historyCodes=new Set(['DETECTION_HISTORY_SUMMARY','TEMPORAL_EPISODE_MODEL_COMPARISON','UPPER_LIMIT_HISTORY_SUMMARY','FORCED_PHOTOMETRY_AVAILABILITY']);
 const history=legacy.evidence.evidence_items.filter(e=>e.origin==='ASTRAGENTS_DETERMINISTIC'&&e.conclusion==='CONTEXT'&&historyCodes.has(e.claim_code)).map(e=>({claimCode:e.claim_code,reliability:e.reliability,measurements:e.measurements,provenance:e.provenance}));
 return {facts,history,historyLimitations:legacy.preflight.scientific_limitation_codes,data:{policyVersion:policy.policy_version,sourceSha256:packetSha256,trigger:legacy.evidence.trigger,claims,triplet,scope:'retained deterministic claim policy and image availability; not visual inspection'}};
}
// A verified SSO replay is not equivalent to an association. Apply the same
// exact trigger corroboration predicate as the sealed Scientist replay.
function exactSso(verification,packetId,triggerCandid){
 const c=verification.trigger_identity_corroboration;
 return verification.schema_version==='sso-investigation-verification-result-v1'&&verification.verifier_version==='sso-investigation-evidence-verifier-v1'&&verification.status==='PASS'&&verification.base_packet_id===packetId&&c?.schema_version==='sso-trigger-identity-corroboration-v1'&&c.policy_version==='sso-known-object-association-v1'&&c.decision_eligibility==='scientist_tool_only'&&c.trigger_candid===triggerCandid&&c.state==='CORROBORATED'&&c.query_state==='COMPLETE'&&c.response_completeness==='complete'&&c.compatible_trigger_identity_count===1&&typeof c.ztf_embedded_canonical_identity==='string'&&c.ztf_embedded_canonical_identity.length>0&&c.ztf_embedded_canonical_identity===c.skybot_compatible_canonical_identity&&stableJson(c.reason_codes)===stableJson(['ZTF_SKYBOT_TRIGGER_IDENTITY_MATCH']);
}
const morphologyFields=['epoch_id','jd','band','isdiffpos','centroid_offset_px','dipole_score','masked_fraction','masked_fraction_center_5x5','masked_fraction_stamp','nneg','nbad','fwhm_px','elong','psf_fit_chi2'];
export function makeVerifiedBundleTools({loadBundle,verifyBundle,readZip}) {
 async function verifiedContext({state,signal,lease,revision}){
  signal?.throwIfAborted();
  const loaded=await loadBundle(state.id,{state,lease,revision});
  if(!loaded||loaded.bundle.packet_id!==state.objectId)return null;
  const verified=await verifyBundle(loaded);
  const packet=verified.artifacts.find(x=>x.kind==='PACKET_ARCHIVE');
  if(packet?.sha256!==state.packetHash)return null;
  signal?.throwIfAborted();
  return {loaded,verified,packet};
 }
 return {async inspectApplicability(args){
  const context=await verifiedContext(args);
  if(!context)throw new Error('TOOL_APPLICABILITY_INVALID');
  return deriveToolApplicability(args.state,context.verified);
 },async execute({state,pending,signal,lease,revision}) {
  const photometry=pending.tool==='photometry'&&pending.purpose==='epochs';
  const history=pending.tool==='photometry'&&pending.purpose==='onset';
  const solar=pending.tool==='solar_system'&&pending.purpose==='known_match';
  const motion=pending.tool==='solar_system'&&pending.purpose==='motion';
  const morphology=pending.tool==='stamps'&&pending.purpose==='morphology';
  if(!isWebResearchTest(pending.tool,pending.purpose))return {status:'UNAVAILABLE'};
  const context=await verifiedContext({state,signal,lease,revision});
  if(!context)return {status:'INVALID'};
  const {loaded,verified,packet}=context;
  const evidence=verified.sso_verification;
  let members,meta,assessment;
  if(photometry||history||motion||morphology||verified.deterministic_verification){
   const bytes=loaded.artifacts.get('PACKET_ARCHIVE');
   if(await sha256Hex(bytes)!==packet.sha256)return {status:'INVALID'};
   members=await readZip(bytes,{maxEntries:1000,maxBytes:64*1024*1024,maxEntryBytes:16*1024*1024});
   meta=parseJsonBytes(members.get('packet.json'),'packet');
   if(verified.deterministic_verification){
    assessment=await assessPacket(verified.deterministic_verification,meta,members,packet.sha256);
    if(!assessment)return {status:'INVALID'};
   }
  }
  const baseFacts=assessment?.facts??['OTHER'];
  const policyData=assessment?{packetAssessment:assessment.data}:{};
  if(photometry||history||motion||morphology){
   const metrics=parseJsonBytes(members.get('timeline/epoch_metrics.json'),'epoch metrics');
   const availableAt=verified.created_at_utc;
   if(!Number.isFinite(Date.parse(availableAt))||Date.parse(availableAt)>Date.parse(state.cutoff)||meta.packet_id!==state.objectId||!Number.isFinite(meta.snapshot?.cutoff_jd)||!Array.isArray(metrics.epochs)||metrics.time_basis!=='absolute_jd')return {status:'INVALID'};
   const cutoffJd=meta.snapshot.cutoff_jd;
   if(metrics.epochs.some(e=>!Number.isFinite(e.jd)||e.jd>cutoffJd))return {status:'INVALID'};
   if(history){
    if(!assessment||assessment.history.length!==4)return {status:'INDETERMINATE'};
    const data={source:'PACKET_ARCHIVE',sourceSha256:packet.sha256,pointer:'timeline/episode_summary.json#',cutoffJd,scope:'verified available pre-trigger difference-photometry history; descriptive temporal fits, not a periodicity or identity classification',history:assessment.history,relativeSignedDifference:signedDifferenceHistory(parseCsv(members.get('timeline/detections.csv'),'detections'),{triggerCandid:meta.snapshot.trigger_candid,cutoffJd}),limitations:assessment.historyLimitations,...policyData};
    if(stableJson(data).length>12000)return {status:'INDETERMINATE'};
    return {status:'COMPLETE',artifact:{id:'history-'+packet.sha256.slice(0,32),sha256:await sha256Hex(stableJson(data)),objectId:state.objectId,packetHash:state.packetHash,availableAt,verifiedFacts:[...baseFacts],data}};
   }
   if(motion){
    const fit=parseJsonBytes(members.get('timeline/motion_fit.json'),'motion fit');
    if(!Array.isArray(fit.input_epochs)||!fit.input_epochs.every(id=>metrics.epochs.some(e=>e.epoch_id===id))||!Array.isArray(fit.limitations)||!fit.parameters||!fit.fit_quality||!fit.input_summary)return {status:'INVALID'};
    if(fit.parameters.reference_jd!==null&&(!Number.isFinite(fit.parameters.reference_jd)||fit.parameters.reference_jd>cutoffJd))return {status:'INVALID'};
    const data={source:'PACKET_ARCHIVE',sourceSha256:packet.sha256,pointer:'timeline/motion_fit.json#',cutoffJd,scope:'deterministic fit to eligible selected alert epochs; not an object association',fit,...policyData};
    const facts=[...baseFacts];
    if(fit.classification==='stationary_supported'&&fit.reliability==='VALID'&&fit.input_summary.epoch_count>=3&&fit.input_summary.h1_residual_degrees_of_freedom>0)facts.push('MOTION_STATIONARY_RELIABLE');
    if(stableJson(data).length>12000)return {status:'INDETERMINATE'};
    return {status:'COMPLETE',artifact:{id:'motion-'+packet.sha256.slice(0,32),sha256:await sha256Hex(stableJson(data)),objectId:state.objectId,packetHash:state.packetHash,availableAt,verifiedFacts:facts,data}};
   }
   if(morphology){
    const epochs=metrics.epochs.map(e=>Object.fromEntries(morphologyFields.map(k=>[k,e[k]??null])));
    const trigger=metrics.epochs.find(e=>e.candid===meta.snapshot.trigger_candid);
    let triggerStampContext={state:'UNAVAILABLE'};
    if(trigger&&/^epoch_[0-9]{3}$/.test(trigger.epoch_id)){
     const stampPath=`observations/${trigger.epoch_id}/difference.fits`,maskPath=`observations/${trigger.epoch_id}/difference_bad_pixel_mask.fits`;
     const stamp=members.get(stampPath),mask=members.get(maskPath);
     if(stamp&&mask)triggerStampContext={...descriptiveStampMorphology(await decodeFitsImage(stamp),await decodeFitsImage(mask)),sourceIds:[stampPath,maskPath],sourceHashes:[await sha256Hex(stamp),await sha256Hex(mask)]};
    }
    const data={source:'PACKET_ARCHIVE',sourceSha256:packet.sha256,pointer:'timeline/epoch_metrics.json#/epochs',fields:morphologyFields,cutoffJd,scope:'selected epoch measurements and trigger pixel morphology; descriptive, no visual stamp inspection',epochs,triggerStampContext,...policyData};
    if(!epochs.length||stableJson(data).length>12000)return {status:'INDETERMINATE'};
    return {status:'COMPLETE',artifact:{id:'morphology-'+packet.sha256.slice(0,32),sha256:await sha256Hex(stableJson(data)),objectId:state.objectId,packetHash:state.packetHash,availableAt,verifiedFacts:[...baseFacts],data}};
   }
   const epochs=metrics.epochs.map(e=>({jd:e.jd,band:e.band,magpsf:e.magpsf,sigmapsf:e.sigmapsf,isdiffpos:e.isdiffpos,snr_psf:e.snr_psf}));
   const data={source:'PACKET_ARCHIVE',sourceSha256:packet.sha256,pointer:'timeline/epoch_metrics.json#/epochs',cutoffJd,scope:'selected alert epochs; not complete light curve',count:epochs.length,epochs,...policyData};
   if(!epochs.length||stableJson(data).length>12000)return {status:'INDETERMINATE'};
   return {status:'COMPLETE',artifact:{id:'epochs-'+packet.sha256.slice(0,32),sha256:await sha256Hex(stableJson(data)),objectId:state.objectId,packetHash:state.packetHash,availableAt,verifiedFacts:[...baseFacts],data}};
  }
  const sso=verified.artifacts.find(x=>x.kind==='SSO_EVIDENCE');
  if(packet?.sha256!==state.packetHash||!sso||evidence?.status!=='PASS'||evidence.artifact_sha256!==sso.sha256||evidence.base_packet_id!==state.objectId)return {status:'INVALID'};
  const bytes=loaded.artifacts.get('SSO_EVIDENCE');
  if(await sha256Hex(bytes)!==sso.sha256)return {status:'INVALID'};
  const ssoMembers=await readZip(bytes,{maxEntries:1000,maxBytes:64*1024*1024,maxEntryBytes:16*1024*1024});
  const manifest=parseJsonBytes(ssoMembers.get('manifest.json'),'SSO manifest');
  const availableAt=manifest.finalized_at_utc;
  const bundleAt=verified.created_at_utc;
  if(!Number.isFinite(Date.parse(availableAt))||!Number.isFinite(Date.parse(bundleAt))||Math.max(Date.parse(availableAt),Date.parse(bundleAt))>Date.parse(state.cutoff))return {status:'INDETERMINATE'};
  const facts=[...baseFacts];
  const exact=meta&&exactSso(evidence,state.objectId,meta.snapshot.trigger_candid);
  if(exact)facts.push('EXPLANATORY_ASSOCIATION');
  // A negative must be a qualified catalog result, never an unavailable or
  // unfenced provider response. It does not exclude all physical moving objects.
  if(evidence.conclusion==='NO_ELIGIBLE_MATCH'&&evidence.summary?.query_scope==='complete'&&evidence.summary?.counts?.planned_query_epochs>0&&evidence.summary.counts.complete_queries===evidence.summary.counts.planned_query_epochs)facts.push('SSO_NO_ELIGIBLE_MATCH');
  const data={source:'SSO_EVIDENCE',sourceSha256:sso.sha256,pointer:'/sso_verification/summary',conclusion:evidence.conclusion,summary:evidence.summary,...(exact?{triggerIdentityCorroboration:evidence.trigger_identity_corroboration}:{}),...policyData};
  if(stableJson(data).length>12000)return {status:'INDETERMINATE'};
  return {status:'COMPLETE',artifact:{id:'sso-'+sso.sha256.slice(0,32),sha256:await sha256Hex(stableJson(data)),objectId:state.objectId,packetHash:state.packetHash,availableAt:new Date(Math.max(Date.parse(availableAt),Date.parse(bundleAt))).toISOString(),verifiedFacts:facts,data}};
 }};
}
export async function buildVerifiedBundleTools(loadBundle) {
 const {verifyCloudBundle}=await import('./protocol.mjs');
 const {readBoundedZip}=await import('./zip.mjs');
 return makeVerifiedBundleTools({loadBundle,verifyBundle:verifyCloudBundle,readZip:readBoundedZip});
}
