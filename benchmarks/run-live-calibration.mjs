// Compare actual Terra decisions with a fixed deterministic policy on the
// same archival evidence. Default preparation and all tests are network-free.
// Live inference requires an explicit flag, separate verified pricing, an
// estimated cost cap, a call cap, and a secret supplied only via environment.
import {readFile,writeFile,mkdir,open,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {sha256Hex,stableJson} from '../cloud/runner-js/json.mjs';
import {checkpoint,createResearch,restore,researchRejectionCounts} from '../cloud/runner-js/web-scientific-controller.mjs';
import {runResearchTurn} from '../cloud/runner-js/web-research-turn.mjs';
import {makeResponsesResearchModel} from '../cloud/runner-js/web-research-model.mjs';
import {frozenEligibility,BASELINE_POLICY} from './score-web-research.mjs';
import {ARCHIVE_HISTORY_NORMALIZATION,createArchiveResearchFixture,replayAllArchiveTools} from './archive-research-fixture.mjs';
import {verifyCalibrationManifest,calibrationPath} from './prepare-calibration-manifest.mjs';
import {makeBudgetedResponsesFetch,validateBudget} from './live-research-budget.mjs';

const check=(ok,code)=>{if(!ok)throw Error(code);};
const modelCallsPerCase=12,testStepsPerCase=8;
const terminal=new Set(['COMPLETE','PARTIAL','FAILED','CANCELLED']);
const toolKey=e=>`${e.test.tool}:${e.test.purpose}`;
const read=async path=>JSON.parse(await readFile(path,'utf8'));
async function dump(path,value){const pending=path+'.tmp';await writeFile(pending,JSON.stringify(value,null,2)+'\n',{mode:0o600});await rename(pending,path);}
function databaseAdapter(db){return {prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)??null},async run(){return {success:true,meta:{changes:db.prepare(sql).run(...args).changes}}}}}}}}}
async function sourceBindings(){
 const runtime=['web-scientific-controller.mjs','web-research-turn.mjs','web-research-model.mjs','web-verified-bundle-tools.mjs','web-research-applicability.mjs','research-time-context.mjs','protocol.mjs','packet.mjs','timeline.mjs','episode.mjs','verifier.mjs','scientific-resources.generated.mjs'];
 const paths=['archive-research-fixture.mjs','prepare-calibration-manifest.mjs','score-web-research.mjs','run-live-calibration.mjs','live-research-budget.mjs',...runtime.map(path=>'../cloud/runner-js/'+path),'../resources/pipeline/PACKAGE_MANIFEST.json'];
 return Object.fromEntries(await Promise.all(paths.map(async path=>[path,await sha256Hex(await readFile(new URL(path,import.meta.url)))])));
}

export async function prepareCalibrationCase(root,record){
 const raw=await readFile(calibrationPath(root,record.inputPath));check(await sha256Hex(raw)===record.inputSha256,'CALIBRATION_INPUT_CHANGED');
 const fixture=await createArchiveResearchFixture(JSON.parse(raw)),result=fixture.result;
 check(result.verification==='PASS'&&result.packetSha256===record.packetSha256&&result.sourceHash===record.sourceHash,'BENCHMARK_PACKET_BINDING_MISMATCH');
 check(fixture.ssoVerification.conclusion==='INDETERMINATE','BENCHMARK_HISTORICAL_SSO_NOT_AVAILABLE');
 const baseline=await replayAllArchiveTools(fixture);
 const projected=baseline.evidence.map(e=>({test:{tool:e.test.tool,purpose:e.test.purpose},status:e.status,...(e.verifiedFacts?{facts:e.verifiedFacts}:{}),...(e.sha256?{sha256:e.sha256}:{}),...(e.data?{data:e.data}:{})}));
 const savedReplay=await readFile(calibrationPath(root,record.replayPath));check(await sha256Hex(savedReplay)===record.replaySha256,'CALIBRATION_REPLAY_CHANGED');
 const prior=JSON.parse(savedReplay).web.toolOutcomes;
 check(stableJson(projected.map(e=>({test:e.test,status:e.status,facts:e.facts??[]})))===stableJson(prior.map(e=>({test:{tool:e.test.tool,purpose:e.test.purpose},status:e.status,facts:e.facts??[]}))),'BENCHMARK_BASELINE_FACT_DRIFT');
 return {fixture,baseline:{caseId:record.id,sourceHash:record.sourceHash,packetSha256:record.packetSha256,cutoff:fixture.at,policy:BASELINE_POLICY,eligibility:frozenEligibility(projected),toolCalls:baseline.stepsUsed,bundleArtifacts:fixture.bundle.artifacts,evidence:projected}};
}

export async function createRunDatabase(path){
 const {WebResearchRepository}=await import('../cloud/dist/db/web-research-repository.js');
 const db=new DatabaseSync(path);db.exec('CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES(\'benchmark\');');
 db.exec(await readFile(new URL('../cloud/migrations/0019_web_research.sql',import.meta.url),'utf8'));
 return {db,repository:new WebResearchRepository(databaseAdapter(db))};
}

// Reuse the production transition/function contracts and CAS repository with
// a private local database, not an alternate agent implementation.
export async function runPreparedCase({record,prepared,db,repository,model,meter,append,clock=()=>Math.floor(Date.now()/1000),sleep=pause}){
 const {fixture,baseline}=prepared;
 const initial=await checkpoint(createResearch({id:record.id,objectId:fixture.packet.packetId,packetHash:record.packetSha256,cutoff:fixture.at,maxSteps:testStepsPerCase}));
 const now=clock();db.prepare("INSERT INTO web_research_jobs(id,user_id,request_key,phase,snapshot,max_model_calls,created_at,updated_at) VALUES(?,'benchmark',?,'QUEUED',?,?,?,?)").run(record.id,record.id,JSON.stringify(initial),modelCallsPerCase,now,now);
 const readRow=()=>db.prepare('SELECT * FROM web_research_jobs WHERE id=?').get(record.id);
 let row=readRow(),state=await restore(JSON.parse(row.snapshot)),drift=false,fatal=null;
 const diagnostics=[],started=Date.now(),baselineByKey=new Map(baseline.evidence.map(e=>[toolKey(e),e]));
 const tools={...(typeof fixture.tools.inspectApplicability==='function'?{inspectApplicability:args=>fixture.tools.inspectApplicability(args)}:{}),async execute(args){
  const result=await fixture.tools.execute(args),key=`${args.pending.tool}:${args.pending.purpose}`,expected=baselineByKey.get(key);
  if(!expected||result.status!==expected.status||result.artifact?.sha256!==expected.sha256||stableJson(result.artifact?.verifiedFacts??[])!==stableJson(expected.facts??[])){
   drift=true;throw Error('BENCHMARK_EVIDENCE_DRIFT');
  }
  await append({event:'TOOL_VERIFIED',caseId:record.id,tool:key,status:result.status,evidenceSha256:result.artifact?.sha256??null});return result;
 }};
 let turns=0;
 while(!terminal.has(row.phase)&&!meter.summary().stopReason&&!drift){
  check(turns++<modelCallsPerCase+testStepsPerCase*2+2,'BENCHMARK_TURN_BOUND');
  if((state.retryNotBefore??0)>clock())await sleep(Math.max(0,(state.retryNotBefore-clock())*1000));
  const turn=await runResearchTurn({repository,owner:'benchmark',clock,model,tools,onDiagnostic:code=>diagnostics.push(code)});
  row=readRow();state=await restore(JSON.parse(row.snapshot));
  await append({event:'TURN_CHECKPOINT',caseId:record.id,phase:turn.status,modelCalls:row.model_calls,modelRejectionCounts:researchRejectionCounts(state),snapshotSha256:JSON.parse(row.snapshot).sha256});
  if(turn.status==='IDLE'||turn.status==='STALE'){fatal='BENCHMARK_UNEXPECTED_LOCAL_LEASE';break;}
 }
 const stop=meter.summary().stopReason;
 const completed=row.phase==='COMPLETE'&&!drift&&!fatal&&stop!=='BENCHMARK_PROVIDER_MODEL_UNVERIFIED', outcome=completed?'COMPLETE':row.phase==='PARTIAL'&&!stop&&!drift&&!fatal?'PARTIAL':'INFRASTRUCTURE_FAILURE';
 const decision={sourceHash:record.sourceHash,packetSha256:record.packetSha256,outcome,reason:drift?'BENCHMARK_EVIDENCE_DRIFT':fatal??(!completed&&stop?stop:state.report?.reason??null),
  observedTools:state.evidence.map(toolKey),citedTools:state.evidence.filter(e=>state.report?.evidenceIds?.includes(e.id)).map(toolKey),modelCalls:row.model_calls,toolCalls:state.stepsUsed,elapsedMs:Date.now()-started,rejectionCounts:researchRejectionCounts(state),diagnostics,
  ...(completed?{action:state.report.action,rationale:state.report.rationale,limitation:state.report.limitation,revisitBy:state.report.revisitBy,flipCondition:state.report.flipCondition}: {})};
 return {decision,state,snapshot:JSON.parse(row.snapshot),fatal:!!fatal||drift};
}

async function main(){
 const [root,manifestPath,outDir,mode='--prepare',configPath]=process.argv.slice(2);
 check(root&&manifestPath&&outDir&&['--prepare','--live'].includes(mode)&&(mode==='--prepare'?!configPath:!!configPath),'USAGE: node benchmarks/run-live-calibration.mjs ARCHIVE_ROOT MANIFEST.json NEW_OUTPUT_DIR [--prepare | --live BUDGET.json]');
 const manifest=await verifyCalibrationManifest(root,await read(manifestPath));
 let config=null,selected=new Set(manifest.cases.map(c=>c.id));
 if(mode==='--live'){
  config=await read(configPath);validateBudget(config);check(typeof process.env.OPENAI_API_KEY==='string'&&process.env.OPENAI_API_KEY.startsWith('sk-'),'BENCHMARK_API_KEY_MISSING');
  check(typeof config.projectId==='string'&&/^proj_[A-Za-z0-9]+$/.test(config.projectId)&&process.env.OPENAI_PROJECT_ID===config.projectId,'BENCHMARK_PROJECT_METADATA_MISMATCH');
  if(config.caseIds!==undefined){check(Array.isArray(config.caseIds)&&config.caseIds.length>0&&config.caseIds.every(id=>selected.has(id))&&new Set(config.caseIds).size===config.caseIds.length,'INVALID_CALIBRATION_SELECTION');selected=new Set(config.caseIds);}
 }
 // Never overwrite an earlier run or silently repeat an ambiguous API call.
 await mkdir(outDir,{mode:0o700});await mkdir(join(outDir,'snapshots'),{mode:0o700});
 await dump(join(outDir,'manifest.json'),manifest);
 const sourceHashes=await sourceBindings(),startedAt=new Date().toISOString();
 await dump(join(outDir,'run.json'),{schemaVersion:'astragents-terra-calibration-run-v1',mode,startedAt,manifestSha256:manifest.manifestSha256,sourceHashes,archiveHistoryNormalization:ARCHIVE_HISTORY_NORMALIZATION,model:'gpt-6.1-terra',reasoningEffort:'medium',maxModelCallsPerCase:modelCallsPerCase,maxScientificStepsPerCase:testStepsPerCase,selectedCaseIds:[...selected],...(config?{budget:validateBudget(config),projectIdSha256:await sha256Hex(new TextEncoder().encode(config.projectId))}:{})});
 const allBaselines=[],preparedCases=new Map();
 // Verify every selected packet and every immutable tool result before a
 // paid provider call; retained reports are used only by the offline scorer.
 for(const record of manifest.cases){
  const prepared=await prepareCalibrationCase(root,record);allBaselines.push(prepared.baseline);
  if(selected.has(record.id)&&mode==='--live')preparedCases.set(record.id,prepared);
 }
 await dump(join(outDir,'baselines.json'),allBaselines);
 if(mode==='--prepare'){console.log(JSON.stringify({windows:allBaselines.length,modelRequests:0,manifestSha256:manifest.manifestSha256}));return;}
 const handle=await open(join(outDir,'usage.jsonl'),'wx',0o600);
 const append=async event=>{await handle.writeFile(JSON.stringify(event)+'\n');await handle.sync();};
 let currentCase=null;
 const projectFetch=(url,init)=>globalThis.fetch(url,{...init,headers:{...init.headers,'OpenAI-Project':config.projectId}});
 const meter=makeBudgetedResponsesFetch(config,{append,caseId:()=>currentCase,fetchImpl:projectFetch});
 const model=makeResponsesResearchModel({apiKey:process.env.OPENAI_API_KEY,fetcher:meter.fetcher});
 const {db,repository}=await createRunDatabase(join(outDir,'jobs.sqlite'));
 const decisions=[],caseStatus=[];
 try{
  for(const record of manifest.cases.filter(c=>selected.has(c.id))){
   if(meter.summary().stopReason)break;
   currentCase=record.id;await append({event:'CASE_START',caseId:record.id,packetSha256:record.packetSha256,sourceHash:record.sourceHash});
   const {decision,snapshot,fatal}=await runPreparedCase({record,prepared:preparedCases.get(record.id),db,repository,model,meter,append});
   decisions.push(decision);caseStatus.push({caseId:record.id,outcome:decision.outcome,action:decision.action??null});
   await dump(join(outDir,'snapshots',record.id+'.json'),snapshot);await dump(join(outDir,'decisions.json'),decisions);
   await dump(join(outDir,'summary.json'),{caseStatus,budget:meter.summary()});
   await append({event:'CASE_END',caseId:record.id,outcome:decision.outcome,action:decision.action??null});
   if(fatal)break;
  }
 }finally{db.close();await handle.close();}
 await dump(join(outDir,'summary.json'),{caseStatus,notRun:[...selected].filter(id=>!caseStatus.some(c=>c.caseId===id)),budget:meter.summary()});
 console.log(JSON.stringify({completedCases:caseStatus.length,budget:meter.summary()}));
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main();
