// Offline shadow policy over preserved, verified replay summaries.
// No model inference, catalog requests, production verdicts, or label access.
import {readFile,readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {frozenEligibility} from './score-web-research.mjs';

const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const testKey=e=>e.test?.tool+':'+e.test?.purpose;
const completed=e=>e?.status==='COMPLETE';
const hasFact=(e,fact)=>completed(e)&&e.facts?.includes(fact);
const countBy=values=>Object.fromEntries([...new Set(values)].sort().map(value=>[value,values.filter(item=>item===value).length]));
const validStatuses=new Set(['COMPLETE','UNAVAILABLE','INVALID','INDETERMINATE','OUTSIDE_COVERAGE']);

export function evaluateEarlyTriage(replay){
 if(replay?.verification!=='PASS'||!hash(replay.sourceHash)||!hash(replay.packetSha256)||!Array.isArray(replay.web?.toolOutcomes))throw Error('UNVERIFIED_REPLAY_SUMMARY');
 const outcomes=replay.web.toolOutcomes,tests=new Map(outcomes.map(e=>[testKey(e),e]));
 if(tests.size!==outcomes.length||outcomes.some(e=>!validStatuses.has(e.status)||(completed(e)?!Array.isArray(e.facts):e.facts?.length>0)))throw Error('INVALID_REPLAY_TOOL_OUTCOMES');
 const strict=frozenEligibility(outcomes);
 const photometry=tests.get('photometry:epochs'),morphology=tests.get('stamps:morphology');
 const motion=tests.get('solar_system:motion'),sso=tests.get('solar_system:known_match');
 const anyFact=code=>outcomes.some(e=>hasFact(e,code));
 const packet=anyFact('PACKET_POLICY_CHECKED')?'VERIFIED':'MISSING';
 const signalClaim=replay.legacy?.claims?.find(c=>c.claimCode==='TRIGGER_POSITIVE_DETECTION_QUALITY_FAIL'&&c.reliability==='VALID'&&c.conclusion==='CONTRADICTS');
 const positiveSignal=hasFact(photometry,'POSITIVE_SIGNAL')?'VERIFIED_POSITIVE':signalClaim?'QUALITY_FAIL':!completed(photometry)?photometry?.status??'NOT_RECORDED':'NO_POSITIVE_FACT';
 const triplet=hasFact(morphology,'TRIGGER_TRIPLET_PRESENT')?'VERIFIED_PRESENT':'NOT_ESTABLISHED';
 const context=morphology?.triggerStampContext;
 // AVAILABLE signed-peak descriptors are not a calibrated artifact classifier.
 // Their exact sources must be retained; never turn a missing descriptor into
 // an apparently clean image or a null pattern into an absence of artifacts.
 const morphologyState=completed(morphology)&&context?.state==='AVAILABLE'&&context.sourceIds?.length===2&&context.sourceHashes?.length===2&&context.sourceHashes.every(hash)
  ?'DESCRIPTIVE_CONTEXT_AVAILABLE':!completed(morphology)?morphology?.status??'NOT_RECORDED':'DESCRIPTIVE_CONTEXT_UNAVAILABLE';
 const triggerDefect=anyFact('TERMINAL_ARTIFACT')?'VERIFIED_TERMINAL_DEFECT':packet==='VERIFIED'?'NO_TERMINAL_DEFECT_RECORDED':'UNKNOWN';
 const association=anyFact('EXPLANATORY_ASSOCIATION')?'VERIFIED_EXPLANATORY_ASSOCIATION':
  !completed(sso)?sso?.status??'NOT_RECORDED':
  hasFact(sso,'SSO_NO_ELIGIBLE_MATCH')&&replay.web.ssoConclusion==='NO_ELIGIBLE_MATCH'?'QUALIFIED_NO_ELIGIBLE_MATCH':
  replay.web.ssoConclusion==='NO_ELIGIBLE_MATCH'?'UNQUALIFIED_NEGATIVE':replay.web.ssoConclusion==='INDETERMINATE'?'INDETERMINATE':'UNRESOLVED';
 const selectedCutouts=replay.counts?.cutout_epochs;
 const sparse=Number.isSafeInteger(selectedCutouts)&&selectedCutouts>=1&&selectedCutouts<=2;
 // Old summaries expose the reliable-stationarity fact, not the actual fit.
 // Exactly one selected cutout bounds the fit inputs to one epoch (packet.mjs
 // constructs epochMetrics from selected cutouts). Two epochs could support
 // apparent motion, so their missing fit is unknown, not evidence against it.
 // Newer summaries may optionally preserve the verified tool's motion fit.
 const fit=motion?.motionFit;
 let motionState;
 if(!completed(motion))motionState=motion?.status??'NOT_RECORDED';
 else if(hasFact(motion,'MOTION_STATIONARY_RELIABLE'))motionState='RELIABLE_STATIONARITY';
 else if(fit?.classification==='moving_supported')motionState='MOTION_INDICATED';
 else if(sparse&&fit&&Number.isSafeInteger(fit.input_summary?.epoch_count)&&fit.input_summary.epoch_count>=0&&fit.input_summary.epoch_count<=selectedCutouts&&fit.reliability==='LIMITED'&&['unresolved','stationary_supported'].includes(fit.classification))motionState='SPARSE_ASTROMETRY_UNRESOLVED';
 else if(selectedCutouts===1)motionState='SINGLE_CUTOUT_NO_MOTION_BASELINE';
 else motionState='FIT_OUTCOME_NOT_RECORDED';
 const earlyWithoutAssociation=packet==='VERIFIED'&&positiveSignal==='VERIFIED_POSITIVE'&&triplet==='VERIFIED_PRESENT'&&morphologyState==='DESCRIPTIVE_CONTEXT_AVAILABLE'&&triggerDefect==='NO_TERMINAL_DEFECT_RECORDED'&&sparse&&['SINGLE_CUTOUT_NO_MOTION_BASELINE','SPARSE_ASTROMETRY_UNRESOLVED'].includes(motionState);
 const early=earlyWithoutAssociation&&association==='QUALIFIED_NO_ELIGIBLE_MATCH';
 return {packetSha256:replay.packetSha256,sourceHash:replay.sourceHash,strictEligible:strict.followUp,earlyEligible:early,
  earlyWithoutAssociation,eligibleTier:strict.followUp?'STRICT_CORROBORATED':early?'SHADOW_EARLY_UNRESOLVED':null,
  selectedCutouts:Number.isSafeInteger(selectedCutouts)?selectedCutouts:null,
  dispositions:{packet,positiveSignal,triplet,morphology:morphologyState,triggerDefect,association,motion:motionState},
  limitations:['DESCRIPTIVE_MORPHOLOGY_NOT_CALIBRATED_ARTIFACT_CLASSIFICATION','NO_ELIGIBLE_MATCH_NOT_PROOF_OF_STATIONARITY','ELIGIBILITY_NOT_SCIENTIFIC_VALUE_OR_IDENTITY']};
}

export function scoreEarlyTriage(replays){
 if(!Array.isArray(replays))throw Error('EXPECTED_REPLAY_ARRAY');
 const windows=replays.map(evaluateEarlyTriage);
 if(new Set(windows.map(w=>w.packetSha256+':'+w.sourceHash)).size!==windows.length)throw Error('DUPLICATE_REPLAY_WINDOW');
 return {schemaVersion:'early-triage-offline-shadow-v1',scope:'Policy reachability on verified replay summaries; no live SkyBoT or model calls, no labels, no claim of clean morphology or confirmed identity. This is a window-level eligibility audit, not classification or follow-up recall.',
  totals:{windows:windows.length,strictEligible:windows.filter(w=>w.strictEligible).length,earlyEligible:windows.filter(w=>w.earlyEligible).length,
   earlyRequirementsExceptAssociation:windows.filter(w=>w.earlyWithoutAssociation).length,
   blockedByAssociationAlone:windows.filter(w=>w.earlyWithoutAssociation&&!w.earlyEligible).length,
   selectedCutouts:countBy(windows.map(w=>String(w.selectedCutouts))),
   dispositions:Object.fromEntries(['packet','positiveSignal','triplet','morphology','triggerDefect','association','motion'].map(key=>[key,countBy(windows.map(w=>w.dispositions[key]))]))},
  windows};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [directory,output]=process.argv.slice(2);
 if(!directory)throw Error('USAGE: node benchmarks/score-early-triage.mjs REPLAY_DIRECTORY [OUTPUT.json]');
 const files=(await readdir(directory)).filter(name=>name.endsWith('.json')).sort();
 const score=scoreEarlyTriage(await Promise.all(files.map(async name=>JSON.parse(await readFile(join(directory,name),'utf8')))));
 if(output)await writeFile(output,JSON.stringify(score,null,2)+'\n');
 console.log(JSON.stringify(score.totals,null,2));
}
