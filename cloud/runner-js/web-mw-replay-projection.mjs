// Staging projection of a previously captured, deterministically replayed MW
// artifact. Not wired to live acquisition until the durable receipt exists.
import {replayMwArtifact} from './mw-artifact.mjs';
import {sha256Hex,stableJson} from './json.mjs';
const domains={xray:'X_RAY',infrared:'INFRARED',ultraviolet:'ULTRAVIOLET',radio:'RADIO'};
export async function projectWebMwReplay({state,pending,packet,verifiedPacketHash,binding,bindingBytes,target,trustedConfig,zipBytes,receipt}) {
 const domain=domains[pending.purpose];
 if(pending.tool!=='multiwavelength'||!domain)return {status:'UNAVAILABLE'};
 if(packet.packet_id!==state.objectId||verifiedPacketHash!==state.packetHash||
    binding.packet_id!==state.objectId||binding.decision_attempt_id!==state.id||
    binding.created_at_utc!==state.cutoff||receipt?.jobId!==state.id||
    receipt?.callId!==pending.id||receipt.domain!==domain||receipt.packetHash!==state.packetHash||
    !Number.isFinite(target.trigger_jd)||target.trigger_jd!==packet.snapshot?.cutoff_jd||
    target.trigger_mjd!==target.trigger_jd-2400000.5)return {status:'INVALID'};
 const receivedAt=Date.parse(receipt.persistedAt);
 if(!Number.isFinite(receivedAt)||receivedAt<Date.parse(state.cutoff)||
    await sha256Hex(zipBytes)!==receipt.artifactSha256)return {status:'INVALID'};
 const replay=await replayMwArtifact(zipBytes,{packet,binding,bindingBytes,target,trustedConfig});
 if(replay.status!=='PASS'||replay.artifactSha256!==receipt.artifactSha256)return {status:'INVALID'};
 const i=replay.investigation,k=i.knowledge_boundary;
 const started=Date.parse(k.tool_query_started_at_utc),completed=Date.parse(k.tool_query_completed_at_utc);
 if(i.request.domains.length!==1||i.request.domains[0]!==domain||
    i.providers.length!==1||i.providers[0].domain!==domain||
    i.records.some(r=>r.domain!==domain)||!Number.isFinite(started)||!Number.isFinite(completed)||
    started<Date.parse(state.cutoff)||completed<started||completed>receivedAt)return {status:'INVALID'};
 const provider=i.providers[0];
 if(['UNAVAILABLE','NOT_CONFIGURED'].includes(provider.state))return {status:'UNAVAILABLE'};
 // Do not present future observations in the frozen observational snapshot.
 // Archive the original capture, but select only time-bounded records here.
 const records=[];
 for(const [index,r] of i.records.entries()){
  const o=r.observation,a=r.availability;
  const query=Date.parse(a.provider_query_started_at_utc),retrieved=Date.parse(a.retrieved_at_utc);
  if(!Number.isFinite(query)||!Number.isFinite(retrieved)||query<started||retrieved<query||retrieved>completed)return {status:'INVALID'};
  if(!Number.isFinite(o.start_mjd)||!Number.isFinite(o.stop_mjd)||
     o.start_mjd>o.stop_mjd||o.stop_mjd>target.trigger_mjd||
     a.available_at_query!==true)continue;
  records.push({pointer:'/records/'+index,record:r});
 }
 if(!records.length)return {status:'INDETERMINATE'};
 const data={source:'MULTIWAVELENGTH_EVIDENCE',sourceSha256:receipt.artifactSha256,pointer:'investigation.json#/records',
   scope:'live query retrieved after decision start; pre-trigger observations only, not a historical catalog snapshot',
   observationCutoffJd:target.trigger_jd,decisionStartedAt:state.cutoff,
   queryStartedAt:k.tool_query_started_at_utc,queryCompletedAt:k.tool_query_completed_at_utc,
   persistedAt:receipt.persistedAt,domain,providerState:provider.state,records,
   excludedRecordCount:i.records.length-records.length};
 if(stableJson(data).length>12000)return {status:'INDETERMINATE'};
 return {status:'COMPLETE',artifact:{id:'mw-'+domain.toLowerCase()+'-'+receipt.artifactSha256.slice(0,32),
   sha256:await sha256Hex(stableJson(data)),objectId:state.objectId,packetHash:state.packetHash,
   availableAt:receipt.persistedAt,verifiedFacts:['OTHER'],data}};
}
