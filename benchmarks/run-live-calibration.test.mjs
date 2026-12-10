import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeBudgetedResponsesFetch,validateBudget} from './live-research-budget.mjs';
import {createRunDatabase,runPreparedCase} from './run-live-calibration.mjs';
import {calibrationPath} from './prepare-calibration-manifest.mjs';
import {makeResponsesResearchModel} from '../cloud/runner-js/web-research-model.mjs';
import {sha256Hex,stableJson} from '../cloud/runner-js/json.mjs';

const config={maxRequests:12,maxEstimatedUsd:1,rates:{inputUsdPerMillion:1,cachedInputUsdPerMillion:.05,conservativeUncachedUsdPerMillion:1.25,outputUsdPerMillion:5,pricingSource:'https://example.invalid/test-fixture',pricingAsOf:'2026-01-01'}};
const usage={input_tokens:100,input_tokens_details:{cached_tokens:20},output_tokens:30,output_tokens_details:{reasoning_tokens:25}};
const endpoint='https://api.openai.com/v1/responses';
const init={method:'POST',redirect:'manual',headers:{authorization:'Bearer fixture-not-a-secret'},body:JSON.stringify({model:'gpt-6.1-terra',reasoning:{effort:'medium'},store:false,input:[{role:'user',content:'fixture'}],max_output_tokens:2048})};
const response=(decision,reportedUsage=usage)=>Response.json({status:'completed',model:'gpt-6.1-terra',usage:reportedUsage,output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(decision)}]}]});

test('meter reserves before any I/O, measures actual tokens, records conservative versus standard cost only',async()=>{
 const log=[];let calls=0;
 const meter=makeBudgetedResponsesFetch(config,{append:async e=>log.push(e),caseId:()=> 'case-001',fetchImpl:async()=>{assert.equal(log[0].event,'REQUEST_RESERVED');calls++;return response({kind:'insufficient',limitation:'Fixture'})}});
 await meter.fetcher(endpoint,init);assert.equal(calls,1);
 const summary=meter.summary();assert.deepEqual(summary.totals,{inputTokens:100,cachedInputTokens:20,outputTokens:30,reasoningTokens:25});
 assert.equal(summary.estimatedAccountedUsd,.000251);assert.equal(log[1].standardTokenPriceEstimateUsd,.000231);assert.equal(log[1].reserveRetained,false);assert.equal(summary.measuredRequests,1);assert(!JSON.stringify(log).includes('fixture-not-a-secret'));
});

test('request and cost caps refuse before network; unknown usage cannot release a reservation',async()=>{
 const events=[];let calls=0;const options={append:async x=>events.push(x),fetchImpl:async()=>{calls++;return Response.json({error:{code:'server_error'}},{status:503})}};
 const exhausted=makeBudgetedResponsesFetch({...config,maxEstimatedUsd:.000001},options);await assert.rejects(exhausted.fetcher(endpoint,init),/BENCHMARK_COST_BUDGET_REACHED/);assert.equal(calls,0);
 const capped=makeBudgetedResponsesFetch({...config,maxRequests:1},options);await capped.fetcher(endpoint,init);const reserved=capped.summary().estimatedAccountedUsd;
 assert(reserved>0);assert.equal(capped.summary().uncertainRequests,1);await assert.rejects(capped.fetcher(endpoint,init),/BENCHMARK_REQUEST_BUDGET_REACHED/);assert.equal(calls,1);assert.equal(capped.summary().estimatedAccountedUsd,reserved);
});

test('missing successful usage and underestimated actual usage stop further spending',async()=>{
 for(const report of [null,{input_tokens:100000,output_tokens:30}]){
  let sent=0;const meter=makeBudgetedResponsesFetch(config,{append:async()=>{},fetchImpl:async()=>{sent++;return response({kind:'tool'},report)}});
  await meter.fetcher(endpoint,init);assert.equal(meter.summary().stopReason,report?'BENCHMARK_ESTIMATE_UNDERBOUNDED':'BENCHMARK_USAGE_NOT_REPORTED');
  await assert.rejects(meter.fetcher(endpoint,init),/BENCHMARK_/);assert.equal(sent,1);
 }
});

test('a response cannot be attributed to Terra when actual model identity is missing or different',async()=>{
 for(const model of [undefined,'gpt-6-luna']){
  const meter=makeBudgetedResponsesFetch(config,{append:async()=>{},fetchImpl:async()=>Response.json({status:'completed',model,usage})});
  await meter.fetcher(endpoint,init);assert.equal(meter.summary().stopReason,'BENCHMARK_PROVIDER_MODEL_UNVERIFIED');
 }
});

test('invalid model/destination/config rejected; calibration path cannot reach held-out records',async()=>{
 const meter=makeBudgetedResponsesFetch(config,{append:async()=>{},fetchImpl:async()=>assert.fail('Must not call provider')});
 await assert.rejects(meter.fetcher('https://example.invalid/',init),/BENCHMARK_UNEXPECTED_DESTINATION/);
 await assert.rejects(meter.fetcher(endpoint,{...init,body:JSON.stringify({...JSON.parse(init.body),model:'another'})}),/BENCHMARK_UNEXPECTED_MODEL_REQUEST/);
 assert.throws(()=>validateBudget({...config,rates:{...config.rates,pricingSource:null}}),/MISSING_PRICING_PROVENANCE/);
 for(const path of ['../other.json','/etc/passwd','bts-frozen-v1/test-acquisition/offline-inputs/fixture.json'])assert.throws(()=>calibrationPath('/tmp/calibration-root',path),/CALIBRATION_PATH_INVALID/);
});

async function setupCase(t,{drift=false}={}){
 const {db,repository}=await createRunDatabase(':memory:');t.after(()=>db.close());
 const record={id:'case-001',packetSha256:'a'.repeat(64),sourceHash:'b'.repeat(64)},at='2026-01-01T00:00:00.000Z',data={count:1},hash=await sha256Hex(stableJson(data));
 const facts=['PACKET_POLICY_CHECKED','POSITIVE_SIGNAL'];
 const prepared={fixture:{packet:{packetId:'ZTFfixture'},at,tools:{async execute(){return {status:'COMPLETE',artifact:{id:'evidence-1',sha256:hash,objectId:'ZTFfixture',packetHash:record.packetSha256,availableAt:at,verifiedFacts:facts,data}}}}},baseline:{evidence:[{test:{tool:'photometry',purpose:'epochs'},status:'COMPLETE',facts,sha256:drift?'c'.repeat(64):hash,data}]}};
 return {db,repository,record,prepared};
}

test('full production runner path with stub provider is scored against fixed evidence and logs usage',async t=>{
 const setup=await setupCase(t),events=[];let requests=0,preflights=0;
 setup.prepared.fixture.tools.inspectApplicability=async({state})=>{
  preflights++;
  return {schemaVersion:'web-research-tool-applicability-v1',objectId:state.objectId,availableAt:state.cutoff,
   artifactHashes:{PACKET_ARCHIVE:state.packetHash,PACKET_MANIFEST:'b'.repeat(64),SSO_EVIDENCE:'c'.repeat(64),SSO_SUMMARY:'d'.repeat(64),PROTOCOL_MANIFEST:'e'.repeat(64)},eligibleAstrometricEpochs:1,plannedSsoQueries:0};
 };
 const append=async e=>events.push(e);
 const meter=makeBudgetedResponsesFetch(config,{append,caseId:()=>setup.record.id,fetchImpl:async(_url,request)=>{
  requests++;const input=JSON.parse(JSON.parse(request.body).input[1].content);
  assert(!('scientificLabel' in input));assert(!('followUpAssessment' in input));
  assert.deepEqual(input.unavailableTests.map(x=>x.purpose),['motion','known_match']);assert(!input.availableTests.some(x=>x.tool==='solar_system'));
  const decision=requests===1?{kind:'tool',tool:'photometry',purpose:'epochs',question:'Measure?',hypothesis:'Transient?',expectedEvidence:'Brightness change'}:{kind:'finish',action:'WATCH',evidenceIds:['evidence-1'],rationale:'A signal merits further review.',limitation:'Only one epoch; association unverified.',revisitBy:'2026-01-02T00:00:00.000Z',flipCondition:'A new clean detection.'};
  return response(decision);
 }});
 const model=makeResponsesResearchModel({apiKey:'sk-fixture',fetcher:meter.fetcher});
 const {decision,state}=await runPreparedCase({...setup,meter,model,append});
 assert.equal(decision.outcome,'COMPLETE');assert.equal(decision.action,'WATCH');assert.deepEqual(decision.citedTools,['photometry:epochs']);assert.equal(decision.modelCalls,2);assert.equal(decision.toolCalls,1);assert.equal(meter.summary().measuredRequests,2);assert.equal(state.evidence.length,1);assert.equal(preflights,1);assert(events.some(e=>e.event==='TOOL_VERIFIED'));
});

test('evidence drift is infrastructure failure, does not send another model request',async t=>{
 const setup=await setupCase(t,{drift:true});const append=async()=>{};let sent=0;
 const meter=makeBudgetedResponsesFetch(config,{append,fetchImpl:async()=>{sent++;return response({kind:'tool',tool:'photometry',purpose:'epochs',question:'Measure?',hypothesis:'Transient?',expectedEvidence:'Brightness change'})}});
 const model=makeResponsesResearchModel({apiKey:'sk-fixture',fetcher:meter.fetcher});
 const {decision}=await runPreparedCase({...setup,meter,model,append});assert.equal(decision.outcome,'INFRASTRUCTURE_FAILURE');assert.equal(decision.reason,'BENCHMARK_EVIDENCE_DRIFT');assert.equal(sent,1);
});
