import {test} from 'node:test';
import assert from 'node:assert/strict';
import {scoreResearchCases,frozenEligibility} from '../../benchmarks/score-web-research.mjs';

const fact=(tool,purpose,facts,status='COMPLETE')=>({test:{tool,purpose},status,facts});
const unavailable=[fact('photometry','epochs',['PACKET_POLICY_CHECKED','POSITIVE_SIGNAL']),fact('stamps','morphology',['TRIGGER_TRIPLET_PRESENT']),fact('solar_system','motion',[]),fact('solar_system','known_match',[])];
const complete=unavailable.map(item=>({...item,facts:[...item.facts]}));
complete[2].facts.push('MOTION_STATIONARY_RELIABLE');complete[3].facts.push('SSO_NO_ELIGIBLE_MATCH');
const item=(evidence,extra={})=>({split:'holdout',objectGroup:'test-group',cutoff:'2024-01-01T00:00:00Z',scientificLabel:{class:'TRANSIENT',source:'unit fixture, not a real label'},replay:{sourceHash:'a'.repeat(64),packetSha256:'b'.repeat(64),verification:'PASS',web:{ssoConclusion:'INDETERMINATE',toolOutcomes:evidence}},...extra});
const decision=(entry,action,extra={})=>({sourceHash:entry.replay.sourceHash,packetSha256:entry.replay.packetSha256,outcome:'COMPLETE',action,observedTools:entry.replay.web.toolOutcomes.map(e=>`${e.test.tool}:${e.test.purpose}`),citedTools:entry.replay.web.toolOutcomes.map(e=>`${e.test.tool}:${e.test.purpose}`),rationale:'Unit fixture',limitation:'Unit fixture',flipCondition:'New measurement',revisitBy:'2024-01-02T00:00:00Z',...extra});

test('completed tool transport does not invent historical SkyBoT or motion evidence',()=>{
  const entry=item(unavailable,{ssoProvenance:'historical-query-unavailable'});
  const r=scoreResearchCases([entry]).splits.holdout;
  assert.deepEqual(r.baselineActions,{ABSTAIN:1});
  assert.deepEqual(r.missingFollowUpFacts,{MOTION_STATIONARY_RELIABLE:1,SSO_NO_ELIGIBLE_MATCH:1});
  assert.equal(r.evidenceAvailability.historicalSsoUnqueried,1);
  assert.deepEqual(r.model.outcomes,{NOT_RUN:1});
  assert.equal(r.independentScientificValue.deterministicBaseline.recall.value,null);
});

test('deterministic eligibility and observed model action are separate',()=>{
  const entry=item(complete,{followUpAssessment:{worthwhile:true,blindedToPostCutoff:true,source:'unit fixture'}});
  const r=scoreResearchCases([entry],[decision(entry,'WATCH')]).splits.holdout;
  assert.equal(r.followUpEligibility.value,1);
  assert.deepEqual(r.baselineActions,{FOLLOW_UP_CANDIDATE:1});
  assert.equal(r.model.watchDespiteEligible,1);
  assert.equal(r.model.acceptedByFrozenPolicy.value,1);
  assert.equal(r.independentScientificValue.deterministicBaseline.recall.value,1);
  assert.equal(r.independentScientificValue.modelAcceptedSubset.recall.value,0);
});

test('class labels cannot stand in for scientific value or trusted evidence',()=>{
  const entry=item(unavailable);
  const r=scoreResearchCases([entry],[decision(entry,'FOLLOW_UP_CANDIDATE')]).splits.holdout;
  assert.equal(r.model.acceptedByFrozenPolicy.value,0);
  assert.equal(r.independentScientificValue.labelled,0);
  assert.equal(r.model.rejections.ACTION_NOT_ELIGIBLE,1);
});

test('global deterministic forced artifact takes precedence; skipped association is observable',()=>{
  assert.deepEqual(frozenEligibility([...complete,fact('catalog','synthetic-test',['TERMINAL_ARTIFACT','EXPLANATORY_ASSOCIATION'])]).availableActions,['LIKELY_ARTIFACT']);
  const e=item(unavailable.map((x,i)=>i===3?{...x,facts:['EXPLANATORY_ASSOCIATION']}:x));
  const d=decision(e,'WATCH',{observedTools:['photometry:epochs'],citedTools:['photometry:epochs']});
  const r=scoreResearchCases([e],[d]).splits.holdout;
  assert.equal(r.model.missedForcedFact,1);
  assert.deepEqual(r.baselineActions,{KNOWN_OBJECT:1});
});

test('rejects split leakage, duplicate fixtures, and unbound model outcomes',()=>{
  const a=item(complete), b=item(complete,{split:'calibration',replay:{...a.replay,sourceHash:'c'.repeat(64),packetSha256:'d'.repeat(64)}});
  assert.throws(()=>scoreResearchCases([a,b]),/PHYSICAL_GROUP_SPLIT_OVERLAP/);
  assert.throws(()=>scoreResearchCases([a,a]),/DUPLICATE_CASE_PACKET/);
  assert.throws(()=>scoreResearchCases([a],[{...decision(a,'WATCH'),sourceHash:'e'.repeat(64)}]),/MODEL_CASE_NOT_IN_MANIFEST/);
});

test('tool failures, model infrastructure errors and science abstention remain distinct',()=>{
  const evidence=unavailable.map((e,i)=>i===3?{...e,status:'UNAVAILABLE'}:e);
  const entry=item(evidence,{followUpAssessment:{worthwhile:true,source:'unit fixture',blindedToPostCutoff:true}});
  const result=scoreResearchCases([entry],[{sourceHash:entry.replay.sourceHash,packetSha256:entry.replay.packetSha256,outcome:'INFRASTRUCTURE_FAILURE'}]).splits.holdout;
  assert.equal(result.missingFollowUpTools['solar_system:known_match'],1);
  assert.equal(result.model.partialAndInfrastructureLoss.INFRASTRUCTURE_FAILURE,1);
  assert.equal(result.independentScientificValue.modelAcceptedSubset.recall.value,null);
  assert.equal(result.independentScientificValue.modelAttemptedEndToEnd.recall.value,0);
});
