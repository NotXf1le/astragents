import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evaluateEarlyTriage,scoreEarlyTriage} from '../../benchmarks/score-early-triage.mjs';

const fact=(tool,purpose,facts=[],fields={})=>({test:{tool,purpose},status:'COMPLETE',facts,...fields});
const stampContext={state:'AVAILABLE',sourceIds:['trigger-difference.fits','trigger-mask.fits'],sourceHashes:['a'.repeat(64),'b'.repeat(64)]};
function replay({cutouts=1,conclusion='INDETERMINATE',ssoFacts=[],motionFacts=[],fit,stamp=stampContext,signalFacts=['POSITIVE_SIGNAL']}={}){
 return {verification:'PASS',sourceHash:'c'.repeat(64),packetSha256:'d'.repeat(64),counts:{cutout_epochs:cutouts},web:{ssoConclusion:conclusion,toolOutcomes:[
  fact('photometry','epochs',['PACKET_POLICY_CHECKED',...signalFacts]),
  fact('stamps','morphology',['TRIGGER_TRIPLET_PRESENT'],{triggerStampContext:stamp}),
  fact('solar_system','motion',motionFacts,fit?{motionFit:fit}:{}),
  fact('solar_system','known_match',ssoFacts),
 ]}};
}
const qualified={conclusion:'NO_ELIGIBLE_MATCH',ssoFacts:['SSO_NO_ELIGIBLE_MATCH']};

test('single selected cutout may only be shadow-eligible with verified positive evidence and qualified catalog negative',()=>{
 const noCatalog=evaluateEarlyTriage(replay());
 assert.equal(noCatalog.strictEligible,false);
 assert.equal(noCatalog.earlyEligible,false);
 assert.equal(noCatalog.earlyWithoutAssociation,true);
 assert.equal(noCatalog.dispositions.association,'INDETERMINATE');
 const candidate=evaluateEarlyTriage(replay(qualified));
 assert.equal(candidate.strictEligible,false);
 assert.equal(candidate.earlyEligible,true);
 assert.equal(candidate.dispositions.motion,'SINGLE_CUTOUT_NO_MOTION_BASELINE');
 assert.equal(candidate.dispositions.morphology,'DESCRIPTIVE_CONTEXT_AVAILABLE');
 assert(candidate.limitations.includes('DESCRIPTIVE_MORPHOLOGY_NOT_CALIBRATED_ARTIFACT_CLASSIFICATION'));
 assert(candidate.limitations.includes('NO_ELIGIBLE_MATCH_NOT_PROOF_OF_STATIONARITY'));
 assert.equal(evaluateEarlyTriage(replay({conclusion:'NO_ELIGIBLE_MATCH'})).earlyEligible,false);
});

test('no early completion if association or terminal defect is evidenced, or morphology unavailable',()=>{
 for(const fixture of [
  replay({...qualified,signalFacts:['POSITIVE_SIGNAL','TERMINAL_ARTIFACT']}),
  replay({conclusion:'MATCH',ssoFacts:['EXPLANATORY_ASSOCIATION']}),
  replay({...qualified,stamp:{state:'UNAVAILABLE'}}),
  replay({...qualified,signalFacts:[]}),
 ])assert.equal(evaluateEarlyTriage(fixture).earlyEligible,false);
});

test('two selected cutouts without a retained fit cannot be treated as evidence against motion',()=>{
 const missing=evaluateEarlyTriage(replay({...qualified,cutouts:2}));
 assert.equal(missing.earlyEligible,false);
 assert.equal(missing.dispositions.motion,'FIT_OUTCOME_NOT_RECORDED');
 const fit={classification:'moving_supported',reliability:'LIMITED',input_summary:{epoch_count:2}};
 const moving=evaluateEarlyTriage(replay({...qualified,cutouts:2,fit}));
 assert.equal(moving.earlyEligible,false);
 assert.equal(moving.dispositions.motion,'MOTION_INDICATED');
 const unresolved=evaluateEarlyTriage(replay({...qualified,cutouts:2,fit:{...fit,classification:'unresolved'}}));
 assert.equal(unresolved.earlyEligible,true);
 assert.equal(unresolved.dispositions.motion,'SPARSE_ASTROMETRY_UNRESOLVED');
 assert.equal(unresolved.strictEligible,false);
});

test('strict eligibility stays available on its unchanged, corroborated path',()=>{
 const result=evaluateEarlyTriage(replay({...qualified,cutouts:3,motionFacts:['MOTION_STATIONARY_RELIABLE']}));
 assert.equal(result.strictEligible,true);
 assert.equal(result.earlyEligible,false);
 assert.equal(result.eligibleTier,'STRICT_CORROBORATED');
});

test('unavailable checks cannot provide facts and summaries distinguish missingness from eligibility',()=>{
 const fixture=replay(qualified);
 fixture.web.toolOutcomes[3].status='UNAVAILABLE';
 assert.throws(()=>evaluateEarlyTriage(fixture),/INVALID_REPLAY_TOOL_OUTCOMES/);
 fixture.web.toolOutcomes[3].facts=[];
 const score=scoreEarlyTriage([fixture]);
 assert.equal(score.totals.earlyEligible,0);
 assert.equal(score.totals.blockedByAssociationAlone,1);
 assert.deepEqual(score.totals.dispositions.association,{UNAVAILABLE:1});
 assert.throws(()=>scoreEarlyTriage([fixture,fixture]),/DUPLICATE_REPLAY_WINDOW/);
});
