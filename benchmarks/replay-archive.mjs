import {readFile,writeFile} from 'node:fs/promises';
import {buildPacket} from '../cloud/runner-js/packet.mjs';
import {verifySciencePacket} from '../cloud/runner-js/verifier.mjs';
import {buildLiveEvidenceArtifacts} from '../cloud/runner-js/live-evidence.mjs';
import {scientificResources,scientificResourceBytes} from '../cloud/runner-js/scientific-resources.generated.mjs';
import {sha256Hex,jsonBytes,parseJsonBytes} from '../cloud/runner-js/json.mjs';
import {acquireSsoEvidence,planSsoQueries} from '../cloud/runner-js/sso-acquisition.mjs';
import {assembleSsoArtifact,verifySsoZip} from '../cloud/runner-js/sso-artifact.mjs';
import {makeResponsesResearchModel} from '../cloud/runner-js/web-research-model.mjs';
import {buildVerifiedBundleTools,WEB_RESEARCH_TESTS} from '../cloud/runner-js/web-verified-bundle-tools.mjs';
import {createResearch,propose,recordTool} from '../cloud/runner-js/web-scientific-controller.mjs';
const input=JSON.parse(await readFile(process.argv[2],'utf8'));
const {alert,source_sha256:sourceHash}=input;
const alerts=input.alerts??[alert];
if(!/^[a-f0-9]{64}$/.test(sourceHash)||!/^ZTF\d{2}[a-z]{7}$/.test(alert.objectId)||!/^\d+$/.test(alert.candid)||alert.candidate.candid!==alert.candid)throw Error('INVALID_ARCHIVE_IDENTITY');
if(!Number.isFinite(alert.candidate.jd)||[...alert.prv_candidates,...alert.prv_nondetections].some(x=>!Number.isFinite(x.jd)||x.jd>alert.candidate.jd))throw Error('FUTURE_EVIDENCE');
for(const a of alerts){if(a.objectId!==alert.objectId||a.candid!==a.candidate.candid||!/^\d+$/.test(a.candid)||!Number.isFinite(a.candidate.jd)||a.candidate.jd>alert.candidate.jd)throw Error('ARCHIVE_HISTORY_IDENTITY_OR_CUTOFF');}
if(!alerts.some(a=>a.candid===alert.candid))throw Error('ARCHIVE_TRIGGER_MISSING');
const cutoutSource=input.cutouts_by_candid??{[alert.candid]:input.cutouts};
const cuts=new Map(Object.entries(cutoutSource).map(([candid,planes])=>[candid,Object.fromEntries(Object.entries(planes).map(([k,v])=>[k,Buffer.from(v,'base64')]))]));
const checkObject=(survey,oid)=>{if(survey!=='ZTF'||oid!==alert.objectId)throw Error('ARCHIVE_SCOPE_MISMATCH')};
const provider=[async(s,p)=>{checkObject(s,p.object_id);return alerts},async()=>{throw Error('NO_HISTORICAL_CROSSMATCH')},async(s,c)=>{if(s!=='ZTF'||!cuts.has(c))throw Error('ARCHIVE_CANDID_MISMATCH');return cuts.get(c)},async(s,o)=>{checkObject(s,o);return alert},async()=>{throw Error('ARCHIVE_ONLY')}];
let packet=await buildPacket({objectId:alert.objectId,snapshotJd:alert.candidate.jd,triggerCandid:alert.candid,providerClient:provider,maxCutoutEpochs:Math.min(8,alerts.length),includeBrokerScores:false,archiveSource:true,knownHistoryPartialReasons:['ARCHIVE_PRESELECTED_ALERTS_ONLY','ARCHIVE_PROVIDER_CONTRACT_UNVERIFIED'],secret:'offline-benchmark-v1',decisionStartedAtUtc:new Date((alert.candidate.jd-2440587.5)*86400000).toISOString()});
let verification=await verifySciencePacket(packet.files);
let result={sourceHash,packetSha256:await sha256Hex(packet.zipBytes),packetId:packet.packetId,verification:verification.status,hardBlocks:verification.hard_blocks,discrepancies:verification.discrepancies,counts:packet.counts,warnings:verification.warnings};
if(verification.status==='PASS'){
 let legacy=await buildLiveEvidenceArtifacts({packet:packet.packet,packetFiles:packet.files,verification,policy:scientificResources.liveEvidence});
 result.legacy={preflight:legacy.preflight.status,claims:legacy.evidence.evidence_items.map(x=>({claimCode:x.claim_code,conclusion:x.conclusion,reliability:x.reliability}))};
 const at=packet.packet.created_at_utc, packetHash=result.packetSha256, protocol=scientificResources.protocolManifest;
 const attempt='22222222-2222-4222-8222-222222222222';
 const binding={schema_version:'live-decision-binding-v2',mode:'live',packet_id:packet.packetId,packet_sha256:packetHash,trigger_candid:alert.candid,trigger_jd:alert.candidate.jd,object_fingerprint:sourceHash,session_id:attempt,decision_attempt_id:attempt,provider_contract_sha256:protocol.sso.provider_contract_sha256,matcher_policy_sha256:protocol.sso.matcher_policy_sha256,created_at_utc:at};
 const indexBytes=packet.files.get('timeline/association_epoch_index.json'), index=parseJsonBytes(indexBytes,'index');
 const plan=planSsoQueries(index,alert.candid);
 const acquisition=await acquireSsoEvidence({plan,attemptId:attempt,fetch:async()=>{throw Error('OFFLINE_NO_HISTORICAL_CATALOG_QUERY')},pause:async()=>{}});
 const context={binding,packet:packet.packet,packetFiles:packet.files,basePacketSha256:packetHash,associationEpochIndexSha256:await sha256Hex(indexBytes)};
 const sso=await assembleSsoArtifact({acquisition,...context,index,bindingBytes:jsonBytes(binding),queryStartedAt:at,queryCompletedAt:at,finalizedAt:at});
 const ssoVerification=await verifySsoZip(sso.zipBytes,index,alert.candid,attempt,context);
 const summary={schema_version:'cloud-scientific-summary-v2',packet_id:packet.packetId,packet_content_sha256:packet.contentSha256,deterministic_verification:verification,sso_verification:ssoVerification};
 const artifacts=new Map([['PACKET_ARCHIVE',packet.zipBytes],['PACKET_MANIFEST',packet.manifestBytes],['SSO_EVIDENCE',sso.zipBytes],['SSO_SUMMARY',jsonBytes(summary)],['PROTOCOL_MANIFEST',scientificResourceBytes.protocolManifest]]);
 const items=[];for(const [kind,bytes] of artifacts)items.push({kind,sha256:await sha256Hex(bytes),byte_length:bytes.length,media_type:kind==='PACKET_MANIFEST'?'text/plain':['PACKET_ARCHIVE','SSO_EVIDENCE'].includes(kind)?'application/zip':'application/json'});
 const bundle={schema_version:'cloud-scientific-bundle-v2',object_round_id:'11111111-1111-4111-8111-111111111111',packet_id:packet.packetId,packet_content_sha256:packet.contentSha256,protocol_version:'cloud-analysis-protocol-v3',trigger_candid:alert.candid,created_at_utc:at,artifacts:items};
 const tools=await buildVerifiedBundleTools(async()=>({bundle,artifacts}));
 let state=createResearch({id:'archive-replay',objectId:packet.packetId,packetHash,cutoff:at,maxSteps:WEB_RESEARCH_TESTS.length+1});
 for(const key of WEB_RESEARCH_TESTS){const [tool,purpose]=key.split(':');state=propose(state,state.revision,{kind:'tool',tool,purpose,question:'What evidence is available at the trigger?',hypothesis:'Indeterminate',expectedEvidence:'Verified measurements and limitations'});let r=await tools.execute({state,pending:state.pending});state=recordTool(state,state.revision,state.pending.id,r);}
 let modelInputBytes=null,modelInputError=null;
 try{
  // No outbound request: the actual model adapter serializes into this local capture.
  const model=makeResponsesResearchModel({apiKey:'offline-fixture',fetcher:async(_url,init)=>{
   const request=JSON.parse(init.body);modelInputBytes=new TextEncoder().encode(request.input).length;
   return {ok:true,redirected:false,json:async()=>({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify({kind:'insufficient',limitation:'Offline serialization check only'})}]}]})};
  }});await model.decide({state});
 }catch(e){modelInputError=e.message;}
 let followUp;
 try{propose(state,state.revision,{kind:'finish',action:'FOLLOW_UP_CANDIDATE',evidenceIds:state.evidence.map(x=>x.id),rationale:'Scripted policy gate check only.',limitation:'Only preselected archived alerts and their embedded history.',revisitBy:new Date(Date.parse(at)+86400000).toISOString(),flipCondition:'New observations'});followUp='ACCEPTED'}catch(e){followUp=e.message}
 result.web={modelInputBytes,modelInputError,ssoConclusion:ssoVerification.conclusion,toolOutcomes:state.evidence.map(e=>({test:e.test,status:e.status,facts:e.verifiedFacts,...(e.test.tool==='photometry'&&e.test.purpose==='onset'?{history:e.data?.history,relativeSignedDifference:e.data?.relativeSignedDifference,limitations:e.data?.limitations}: {}),...(e.test.tool==='stamps'&&e.test.purpose==='morphology'?{triggerStampContext:e.data?.triggerStampContext}: {})})),scriptedFollowUpGate:followUp};
}
await writeFile(process.argv[3],JSON.stringify(result,null,2));if(process.argv[4])await writeFile(process.argv[4],packet.zipBytes);
console.log(JSON.stringify(result));
