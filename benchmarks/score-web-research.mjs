/** Offline comparison against the pre-change, strict scientific policy.
 * This is a scorer-only module. Never supply labels to the inference adapter.
 * Preserved replay summaries establish evidence availability, not model quality.
 */
import {readFile, writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

export const BASELINE_POLICY = 'strict-web-scientific-controller-0c99ba00';
const requiredTools = ['photometry:epochs', 'stamps:morphology', 'solar_system:motion', 'solar_system:known_match'];
const requiredFacts = ['PACKET_POLICY_CHECKED','POSITIVE_SIGNAL','TRIGGER_TRIPLET_PRESENT','MOTION_STATIONARY_RELIABLE','SSO_NO_ELIGIBLE_MATCH'];
const knownFacts = new Set([...requiredFacts,'OTHER','TERMINAL_ARTIFACT','EXPLANATORY_ASSOCIATION']);
const outcomes = new Set(['COMPLETE','PARTIAL','INFRASTRUCTURE_FAILURE']);
const actions = new Set(['LIKELY_ARTIFACT','KNOWN_OBJECT','FOLLOW_UP_CANDIDATE','WATCH']);
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const assert = (ok, code) => {if(!ok) throw Error(code);};
const unique = values => new Set(values).size === values.length;
const divide = (n,d) => ({numerator:n,denominator:d,value:d?n/d:null});
const counts = values => Object.fromEntries([...new Set(values)].sort().map(v=>[v,values.filter(x=>x===v).length]));
const caseKey = record => `${record?.packetSha256}:${record?.sourceHash}`;
const toolKey = e => `${e.test?.tool}:${e.test?.purpose}`;
const factsOf = evidence => new Set(evidence.filter(e=>e.status==='COMPLETE').flatMap(e=>e.facts));

function validateCase(entry){
  assert(['holdout','calibration'].includes(entry.split)&&typeof entry.objectGroup==='string'&&entry.objectGroup,'INVALID_CASE_GROUP');
  assert(sha(entry.replay?.sourceHash)&&sha(entry.replay?.packetSha256),'INVALID_REPLAY_BINDING');
  assert(entry.replay.verification==='PASS'&&Array.isArray(entry.replay.web?.toolOutcomes),'UNVERIFIED_REPLAY');
  const evidence=entry.replay.web.toolOutcomes;
  assert(unique(evidence.map(toolKey)),'DUPLICATE_REPLAY_TOOL');
  for(const e of evidence){
    assert(typeof e.test?.tool==='string'&&typeof e.test?.purpose==='string','INVALID_REPLAY_TOOL');
    assert(['COMPLETE','UNAVAILABLE','INVALID','INDETERMINATE'].includes(e.status),'INVALID_REPLAY_STATUS');
    assert(e.status!=='COMPLETE'||Array.isArray(e.facts)&&unique(e.facts)&&e.facts.every(f=>knownFacts.has(f)),'INVALID_REPLAY_FACTS');
    assert(e.status==='COMPLETE'||!e.facts?.length,'FAILED_TOOL_CANNOT_HAVE_EVIDENCE');
  }
  if(entry.scientificLabel!==undefined){
    const label=entry.scientificLabel;
    assert(typeof label.class==='string'&&typeof label.source==='string'&&label.source,'INVALID_CLASS_LABEL');
  }
  if(entry.followUpAssessment!==undefined){
    assert(typeof entry.followUpAssessment.worthwhile==='boolean'&&typeof entry.followUpAssessment.source==='string'&&entry.followUpAssessment.source&&entry.followUpAssessment.blindedToPostCutoff===true,'INVALID_FOLLOW_UP_ASSESSMENT');
  }
  return evidence;
}

/** Reproduce the frozen strict controller's factual preconditions using only
 * stored COMPLETE outcomes. WATCH availability does not establish its value.
 */
export function frozenEligibility(evidence){
  const facts=factsOf(evidence),complete=new Set(evidence.filter(e=>e.status==='COMPLETE').map(toolKey));
  const missingTools=requiredTools.filter(t=>!complete.has(t));
  const missingFacts=requiredFacts.filter(f=>!facts.has(f));
  const forced=facts.has('TERMINAL_ARTIFACT')?'LIKELY_ARTIFACT':facts.has('EXPLANATORY_ASSOCIATION')?'KNOWN_OBJECT':null;
  const followUp=!forced&&!missingTools.length&&!missingFacts.length;
  const availableActions=forced?[forced]:[...(followUp?['FOLLOW_UP_CANDIDATE']:[]),...(complete.size?['WATCH']:[])];
  // Deliberately do not manufacture a WATCH date or turn missing data into a result.
  return {availableActions,forced,followUp,missingTools,missingFacts,baseline:forced??(followUp?'FOLLOW_UP_CANDIDATE':'ABSTAIN')};
}

function evaluateDecision(decision, evidence, entry, fullEligibility){
  if(!decision) return {outcome:'NOT_RUN'};
  assert(outcomes.has(decision.outcome),'INVALID_DECISION_OUTCOME');
  assert(decision.sourceHash===entry.replay.sourceHash&&decision.packetSha256===entry.replay.packetSha256,'MODEL_REPLAY_BINDING_MISMATCH');
  if(decision.outcome!=='COMPLETE'){
    assert(decision.action===undefined||decision.action===null,'NONCOMPLETE_HAS_ACTION');
    return {outcome:decision.outcome,reason:decision.reason??null};
  }
  assert(actions.has(decision.action),'INVALID_MODEL_ACTION');
  assert(Array.isArray(decision.observedTools)&&Array.isArray(decision.citedTools)&&unique(decision.observedTools)&&unique(decision.citedTools)&&decision.citedTools.length>0,'INVALID_MODEL_TOOLS');
  const available=new Set(evidence.map(toolKey));
  assert(decision.observedTools.every(t=>available.has(t))&&decision.citedTools.every(t=>decision.observedTools.includes(t)),'UNREPLAYED_MODEL_EVIDENCE');
  const observed=evidence.filter(e=>decision.observedTools.includes(toolKey(e)));
  const cited=observed.filter(e=>decision.citedTools.includes(toolKey(e)));
  const observedPolicy=frozenEligibility(observed), citedPolicy=frozenEligibility(cited);
  const citedFacts=factsOf(cited);
  const verifiedCitations=cited.every(e=>e.status==='COMPLETE');
  const nonempty=value=>typeof value==='string'&&value.trim().length>0;
  const watchPlan=nonempty(decision.flipCondition)&&Number.isFinite(Date.parse(decision.revisitBy))&&Number.isFinite(Date.parse(entry.cutoff))&&Date.parse(decision.revisitBy)>Date.parse(entry.cutoff);
  const reason=!verifiedCitations?'INCOMPLETE_CITATION':!observedPolicy.availableActions.includes(decision.action)?'ACTION_NOT_ELIGIBLE':!nonempty(decision.rationale)||!nonempty(decision.limitation)?'MISSING_REPORT_TEXT':decision.action==='FOLLOW_UP_CANDIDATE'&&(!citedPolicy.followUp||!nonempty(decision.flipCondition))?'MISSING_CITED_FOLLOW_UP_EVIDENCE':decision.action==='LIKELY_ARTIFACT'&&!citedFacts.has('TERMINAL_ARTIFACT')?'MISSING_CITED_ARTIFACT':decision.action==='KNOWN_OBJECT'&&!citedFacts.has('EXPLANATORY_ASSOCIATION')?'MISSING_CITED_ASSOCIATION':decision.action==='WATCH'&&!watchPlan?'INVALID_WATCH_PLAN':null;
  return {outcome:'COMPLETE',action:decision.action,frozenPolicyAccepted:reason===null,rejectionReason:reason,missedForcedFact:fullEligibility.forced!==null&&decision.action!==fullEligibility.forced,watchDespiteEligible:decision.action==='WATCH'&&observedPolicy.followUp};
}

function summarize(rows){
  const modelRun=rows.filter(r=>r.model.outcome!=='NOT_RUN');
  const modelCompleted=modelRun.filter(r=>r.model.outcome==='COMPLETE');
  const accepted=modelCompleted.filter(r=>r.model.frozenPolicyAccepted);
  const labelRows=rows.filter(r=>r.worthwhile!==undefined);
  const scoredModelRows=labelRows.filter(r=>r.model.outcome==='COMPLETE'&&r.model.frozenPolicyAccepted);
  const attemptedLabelRows=labelRows.filter(r=>r.model.outcome!=='NOT_RUN');
  const followupMetrics=(list,action)=>{
    const positives=list.filter(r=>r.worthwhile),recommended=list.filter(r=>action(r)==='FOLLOW_UP_CANDIDATE');
    const truePositive=recommended.filter(r=>r.worthwhile).length;
    return {labelled:list.length,recommended:recommended.length,precision:divide(truePositive,recommended.length),recall:divide(truePositive,positives.length)};
  };
  return {windows:rows.length,distinctPackets:new Set(rows.map(r=>r.packetSha256)).size,objectGroups:new Set(rows.map(r=>r.objectGroup)).size,
    classificationLabels:counts(rows.map(r=>r.label??'UNLABELLED')),
    windowsPerObjectGroup:counts([...new Set(rows.map(r=>r.objectGroup))].map(g=>String(rows.filter(r=>r.objectGroup===g).length))),
    baselineActions:counts(rows.map(r=>r.eligibility.baseline)),followUpEligibility:divide(rows.filter(r=>r.eligibility.followUp).length,rows.length),
    missingFollowUpFacts:counts(rows.flatMap(r=>r.eligibility.missingFacts)),missingFollowUpTools:counts(rows.flatMap(r=>r.eligibility.missingTools)),
    evidenceAvailability:{ssoConclusions:counts(rows.map(r=>r.ssoConclusion??'NOT_RECORDED')),historicalSsoUnqueried:rows.filter(r=>r.ssoProvenance==='historical-query-unavailable').length,toolStatuses:counts(rows.flatMap(r=>r.toolStatuses))},
    independentScientificValue:{labelled:labelRows.length,modelLabelCoverage:divide(scoredModelRows.length,labelRows.length),deterministicBaseline:followupMetrics(labelRows,r=>r.eligibility.baseline),modelAcceptedSubset:followupMetrics(scoredModelRows,r=>r.model.action),modelAttemptedEndToEnd:followupMetrics(attemptedLabelRows,r=>r.model.frozenPolicyAccepted?r.model.action:'ABSTAIN')},
    model:{provided:divide(modelRun.length,rows.length),outcomes:counts(rows.map(r=>r.model.outcome)),chosenActions:counts(modelCompleted.map(r=>r.model.action)),acceptedByFrozenPolicy:divide(accepted.length,modelCompleted.length),rejections:counts(modelCompleted.filter(r=>!r.model.frozenPolicyAccepted).map(r=>r.model.rejectionReason)),watchDespiteEligible:accepted.filter(r=>r.model.watchDespiteEligible).length,missedForcedFact:modelCompleted.filter(r=>r.model.missedForcedFact).length,agreesWithDeterministicBaseline:divide(accepted.filter(r=>r.model.action===r.eligibility.baseline).length,modelCompleted.length),partialAndInfrastructureLoss:counts(modelRun.filter(r=>r.model.outcome!=='COMPLETE').map(r=>r.model.outcome))}};
}

export function scoreResearchCases(cases, decisions=[]){
  assert(Array.isArray(cases)&&Array.isArray(decisions),'EXPECTED_ARRAYS');
  assert(unique(cases.map(c=>caseKey(c.replay))),'DUPLICATE_CASE_PACKET');
  assert(unique(decisions.map(caseKey)),'DUPLICATE_MODEL_CASE');
  const decisionMap=new Map(decisions.map(d=>[caseKey(d),d]));
  const rows=cases.map(entry=>{
    const evidence=validateCase(entry),eligibility=frozenEligibility(evidence), decision=decisionMap.get(caseKey(entry.replay));
    decisionMap.delete(caseKey(entry.replay));
    return {split:entry.split,packetSha256:entry.replay.packetSha256,objectGroup:entry.objectGroup,label:entry.scientificLabel?.class,worthwhile:entry.followUpAssessment?.worthwhile,eligibility,model:evaluateDecision(decision,evidence,entry,eligibility),ssoConclusion:entry.replay.web.ssoConclusion,ssoProvenance:entry.ssoProvenance,toolStatuses:evidence.map(e=>`${toolKey(e)}:${e.status}`)};
  });
  assert(decisionMap.size===0,'MODEL_CASE_NOT_IN_MANIFEST');
  const overlap=new Set(rows.filter(r=>r.split==='calibration').map(r=>r.objectGroup));
  assert(!rows.some(r=>r.split==='holdout'&&overlap.has(r.objectGroup)),'PHYSICAL_GROUP_SPLIT_OVERLAP');
  const bySplit={};
  for(const split of ['calibration','holdout']){
    const group=rows.filter(r=>r.split===split);
    const classes=Object.fromEntries([...new Set(group.map(r=>r.label??'UNLABELLED'))].sort().map(label=>[label,summarize(group.filter(r=>(r.label??'UNLABELLED')===label))]));
    bySplit[split]={...summarize(group),classes};
  }
  return {schemaVersion:'web-research-offline-score-v1',policy:BASELINE_POLICY,scope:'Frozen strict factual policy, not report validation, model performance or new scientific data. Physical groups are counted separately from alert windows. Model actions are scored only when separately provided. Follow-up value is scored only against separately blinded scientific judgments.',splits:bySplit};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [manifestPath,outputPath,decisionsPath]=process.argv.slice(2);
  assert(manifestPath&&outputPath,'USAGE: node benchmarks/score-web-research.mjs MANIFEST.json OUTPUT.json [DECISIONS.json]');
  const read=async path=>JSON.parse(await readFile(path,'utf8'));
  const result=scoreResearchCases(await read(manifestPath),decisionsPath?await read(decisionsPath):[]);
  await writeFile(outputPath,JSON.stringify(result,null,2)+'\n');
}
