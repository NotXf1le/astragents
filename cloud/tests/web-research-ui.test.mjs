import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

async function loadModule(relative){
 const url=new URL(relative,import.meta.url);
 let output=(await build({entryPoints:[fileURLToPath(url)],bundle:true,write:false,platform:'node',format:'esm',packages:'external',jsx:'automatic',loader:{'.css':'empty'}})).outputFiles[0].text;
 // Preserve the application's React and authentication dependencies in the
 // Node test runtime instead of substituting a renderer or adapter.
 output=output.replace(/from ["'](react(?:\/jsx-runtime)?|@supabase\/supabase-js)["']/g,(_,name)=>`from '${import.meta.resolve(name)}'`);
 return import(`data:text/javascript;base64,${Buffer.from(output).toString('base64')}`);
}
const {researchStartStatus,researchLaunchPresentation,ResearchReport,ResearchJobDate,ResearchFundingMethods,ResearchHistory,WebResearchWorkspace,nextResearchStart,readPendingResearchStart,savePendingResearchStart,researchCancellationNotice,researchTerminalNotice}=await loadModule('../../web-frontend/src/WebResearchWorkspace.tsx');
const {CloudFrontendApi}=await loadModule('../frontend/cloud-adapter.ts');
const localTime=date=>new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(new Date(date));
const id='1c18aed0-9548-4fae-97fb-2e547fa34855';
const job={id,phase:'QUEUED',modelCalls:0,funding:'PLATFORM',stage:'ACQUIRING_CANDIDATE',creditState:'NOT_CHARGED',checksCompleted:0};
const state={balance:4,jobs:[job],byokAvailable:true,byokConfigured:true,platformReady:false,personalReady:true,temporaryModel:true,platformUnavailableReason:'TEMPORARY_LIMIT'};

test('a valid queued/running investigation takes precedence over disabled admission funding',()=>{
 const queued=researchStartStatus(state,'PLATFORM');
 assert.equal(queued.canStart,false);assert.match(queued.note,/Acquiring astronomical data/);assert.match(queued.note,/continues in the background/i);assert.doesNotMatch(queued.note,/unavailable|reached its limit/i);
 const running=researchStartStatus({...state,jobs:[{...job,stage:'CHECKING_EVIDENCE',phase:'RUNNING',modelCalls:2}]},'PLATFORM');
 assert.equal(running.canStart,false);assert.match(running.note,/evidence check/);
});

test('a finished investigation distinguishes pilot cap, credit funding unavailable and personal funding',()=>{
 const terminal={...state,jobs:[{...job,phase:'PARTIAL',stage:'FINISHED'}]};
 assert.match(researchStartStatus(terminal,'PLATFORM').note,/has reached its limit/);
 assert.match(researchStartStatus({...terminal,platformUnavailableReason:'NOT_CONFIGURED'},'PLATFORM').note,/Credit-funded investigations are currently unavailable/);
 assert.equal(researchStartStatus(terminal,'BYOK').canStart,true);
 assert.match(researchStartStatus({...terminal,balance:0},'PLATFORM').note,/No research credits remain/);
 assert.match(researchStartStatus({...terminal,byokConfigured:false},'BYOK').note,/Connect your OpenAI API key/);
 assert.equal(researchStartStatus(null,'PLATFORM').canStart,false);
});
const evidence={id:'epochs-fixture',sha256:'a'.repeat(64),availableAt:'2026-12-03T12:00:00.000Z',data:{source:'PACKET_ARCHIVE',sourceSha256:'b'.repeat(64),pointer:'timeline/epoch_metrics.json#/epochs',scope:'Selected alert epochs; not the complete light curve',epochs:[{jd:2461374.8,band:'g',magpsf:null,sigmapsf:null,isdiffpos:false,snr_psf:8}]}};
const report={action:null,reason:'MODEL_BUDGET_EXHAUSTED',rationale:null,limitation:null,revisitBy:null,flipCondition:null,evidenceIds:[evidence.id]};
const detail={job:{...job,phase:'PARTIAL',modelCalls:5},report,evidence:[evidence],objectLabel:'ZTF26fixture',cutoff:'2026-12-03T12:05:00.000Z',checks:[{tool:'photometry',purpose:'epochs',status:'COMPLETE',evidenceId:evidence.id},{tool:'solar_system',purpose:'motion',status:'UNAVAILABLE',evidenceId:null}]};

test('the real report component renders a private partial dossier with missing values, check outcomes and source hashes',()=>{
 const html=renderToStaticMarkup(React.createElement(ResearchReport,{detail,onClose:()=>{}}));
 for(const wanted of [/ZTF26fixture/,/Model call limit reached/,/ended before a final conclusion/,/without a verified classification/,/Selected alert epochs/,/not the complete light curve/,/<table/,/selected observation/,/<td>—<\/td>/,/<td>No<\/td>/,/Source unavailable/,/don&#x27;t rule anything out/,/Cited in report/,/Source artifact SHA-256/,/a{64}/,/b{64}/])assert.match(html,wanted);
 assert.doesNotMatch(html,/Confirmed discovery|FOLLOW_UP_CANDIDATE/);
 const empty=renderToStaticMarkup(React.createElement(ResearchReport,{detail:{...detail,evidence:[],checks:[],report:{...report,evidenceIds:[]}},onClose:()=>{}}));
 assert.match(empty,/No verified evidence summary is available/);assert.match(empty,/No completed scientific check was recorded/);
});

function api(){return new CloudFrontendApi({authenticated:true,registrationRequired:false,accountState:'NONE',user:null,csrfToken:'fixture'});}
function fixtureResponse(body){return new Response(JSON.stringify(body),{headers:{'content-type':'application/json'}});}
test('the adapter preserves typed persisted research stages, budget, charges and availability through the real API entry',async t=>{
 globalThis.window={location:{origin:'https://fixture.test'}};t.after(()=>{delete globalThis.window;});
 t.mock.method(globalThis,'fetch',async path=>{assert.equal(path,'https://fixture.test/api/v1/me/web-research');return fixtureResponse({...state,jobs:[job]});});
 const parsed=await api().loadWebResearch();
 assert.equal(parsed.jobs[0].stage,'ACQUIRING_CANDIDATE');assert.equal(parsed.jobs[0].creditState,'NOT_CHARGED');assert.equal(parsed.jobs[0].checksCompleted,0);assert.equal(parsed.platformUnavailableReason,'TEMPORARY_LIMIT');
});
test('the adapter accepts only evidence-bound scientific check summaries',async t=>{
 let value=detail;
 globalThis.window={location:{origin:'https://fixture.test'}};t.after(()=>{delete globalThis.window;});
 t.mock.method(globalThis,'fetch',async path=>{assert.equal(path,'https://fixture.test/api/v1/me/web-research/'+id);return fixtureResponse(value);});
 assert.equal((await api().loadWebResearchDetail(id)).checks[1].status,'UNAVAILABLE');
 value={...detail,checks:[{...detail.checks[1],evidenceId:evidence.id}]};
 await assert.rejects(api().loadWebResearchDetail(id),/Research check is invalid/);
 value={...detail,checks:[{...detail.checks[0],evidenceId:'unverified'}]};
 await assert.rejects(api().loadWebResearchDetail(id),/Research check is invalid/);
});

test('private measurement references render exact scalar values and omit inconsistent projections',async t=>{
 const measurement=(pointer,value,jsonType)=>({evidenceId:evidence.id,pointer,value,jsonType,evidenceSha256:evidence.sha256});
 const measurements=[measurement('/epochs/0/isdiffpos',false,'boolean'),measurement('/epochs/0/magpsf',null,'null'),measurement('/epochs/0/snr_psf',8,'number')];
 const complete={...detail,job:{...detail.job,phase:'COMPLETE'},report:{...report,action:'WATCH',reason:null,rationale:'Monitor the observation.',limitation:'Limited history',revisitBy:'2026-12-04',flipCondition:'New data'}};
 let value={...complete,report:{...complete.report,measurements}};
 globalThis.window={location:{origin:'https://fixture.test'}};t.after(()=>{delete globalThis.window;});
 t.mock.method(globalThis,'fetch',async()=>fixtureResponse(value));
 const parsed=await api().loadWebResearchDetail(id);
 assert.deepEqual(parsed.report.measurements,measurements);
 const html=renderToStaticMarkup(React.createElement(ResearchReport,{detail:parsed,onClose:()=>{}}));
 assert.match(html,/Referenced evidence values/);assert.match(html,/<code>false<\/code>/);assert.match(html,/<code>null<\/code>/);assert.match(html,/<code>8<\/code>/);
 for(const invalid of [measurement('/epochs/0/isdiffpos',true,'boolean'),measurement('/epochs/0/snr_psf','8','string'),measurement('/absent',null,'null'),{...measurements[0],evidenceSha256:'b'.repeat(64)}]){
  value={...complete,report:{...complete.report,measurements:[invalid]}};
  const parsed=await api().loadWebResearchDetail(id);
  assert.equal(parsed.report.action,'WATCH');assert.equal(parsed.report.measurements,undefined);
 }
});

test('standard private measurements display without model-selected references and remain separately typed',async t=>{
 const standardMeasurements=[{evidenceId:evidence.id,pointer:'/epochs/0/snr_psf',value:8,jsonType:'number',evidenceSha256:evidence.sha256,label:'Trigger PSF signal-to-noise',unit:null}];
 const complete={...detail,job:{...detail.job,phase:'COMPLETE'},report:{...report,action:'WATCH',reason:null,rationale:'Monitor.',limitation:'Limited observations',revisitBy:'2026-12-04',flipCondition:'New data',standardMeasurements}};
 let value=complete;
 globalThis.window={location:{origin:'https://fixture.test'}};t.after(()=>{delete globalThis.window;});
 t.mock.method(globalThis,'fetch',async()=>fixtureResponse(value));
 const parsed=await api().loadWebResearchDetail(id);
 assert.deepEqual(parsed.report.standardMeasurements,standardMeasurements);
 assert.equal(parsed.report.measurements,undefined);
 const html=renderToStaticMarkup(React.createElement(ResearchReport,{detail:parsed,onClose:()=>{}}));
 assert.match(html,/Standard measurements/);assert.match(html,/Trigger PSF signal-to-noise/);assert.doesNotMatch(html,/agent-selected/);
 value={...complete,report:{...complete.report,measurements:[{evidenceId:evidence.id,pointer:'/absent',value:99,jsonType:'number',evidenceSha256:evidence.sha256}]}};
 const fallback=await api().loadWebResearchDetail(id);
 assert.deepEqual(fallback.report.standardMeasurements,standardMeasurements);assert.equal(fallback.report.measurements,undefined);
 value={...complete,report:{...complete.report,standardMeasurements:[{...standardMeasurements[0],value:99}]}};
 assert.equal((await api().loadWebResearchDetail(id)).report.standardMeasurements,undefined);
});

test('optional experimental WATCH observation plan is private, labeled unscheduled and citation-bound',async t=>{
 const watchObservationPlan={policyVersion:'watch-observation-plan-v1',maxRevisitDays:30,revisitBy:'2026-12-04T00:00:00.000Z',observationType:'REPEAT_PHOTOMETRY',observation:'Obtain an independent same-band observation.',evidenceIds:[evidence.id],alternatives:[{hypothesis:'Coherent signal',expectedOutcome:'Repeat measurement supports the signal.'},{hypothesis:'Subtraction residual',expectedOutcome:'Independent image does not reproduce the residual.'}]};
 const complete={...detail,job:{...detail.job,phase:'COMPLETE'},report:{...report,action:'WATCH',reason:null,rationale:'Monitor.',limitation:'Limited observations',revisitBy:'2026-12-04',flipCondition:'New data',watchObservationPlan}};
 let value=complete;
 globalThis.window={location:{origin:'https://fixture.test'}};t.after(()=>{delete globalThis.window;});
 t.mock.method(globalThis,'fetch',async()=>fixtureResponse(value));
 const parsed=await api().loadWebResearchDetail(id);
 assert.deepEqual(parsed.report.watchObservationPlan,watchObservationPlan);
 const html=renderToStaticMarkup(React.createElement(ResearchReport,{detail:parsed,onClose:()=>{}}));
 assert.match(html,/Suggested next observation \(experimental\)/);assert.match(html,/Coherent signal/);assert.match(html,/No observation is scheduled/);
 value={...complete,report:{...complete.report,watchObservationPlan:{...watchObservationPlan,evidenceIds:['absent']}}};
 const invalid=await api().loadWebResearchDetail(id);
 assert.equal(invalid.report.action,'WATCH');assert.equal(invalid.report.watchObservationPlan,undefined);
});

test('private report displays observation and availability times separately, without changing retained wording',async t=>{
 const cutoff='2000-01-02T00:00:00.000Z',observation={julianDate:2451545,calendarUtcFromJulianDate:'2000-01-01T12:00:00.000Z'};
 const timeContext={frozenEvidenceAvailabilityCutoffUtc:cutoff,observationCutoff:observation,triggerObservation:observation,observationSource:'VERIFIED_PACKET_EVIDENCE'};
 const complete={...detail,cutoff,timeContext,job:{...detail.job,phase:'COMPLETE'},report:{...report,action:'WATCH',reason:null,rationale:'Monitor the observation.',limitation:'Limited observations',revisitBy:'2000-01-03',flipCondition:'New data'}};
 let value=complete;
 globalThis.window={location:{origin:'https://fixture.test'}};t.after(()=>{delete globalThis.window;});
 t.mock.method(globalThis,'fetch',async()=>fixtureResponse(value));
 const parsed=await api().loadWebResearchDetail(id);
 assert.deepEqual(parsed.timeContext,timeContext);
 const html=renderToStaticMarkup(React.createElement(ResearchReport,{detail:parsed,onClose:()=>{}}));
 assert.match(html,/Trigger observation \(JD calendar\)/);assert.match(html,/2000-01-01/);assert.match(html,/Frozen evidence availability cutoff \(UTC\)/);assert.match(html,/2000-01-02T00:00:00\.000Z/);assert.match(html,/model calls used/);
 value={...complete,timeContext:{...timeContext,triggerObservation:{...observation,calendarUtcFromJulianDate:cutoff}}};
 const invalid=await api().loadWebResearchDetail(id);
 assert.equal(invalid.report.action,'WATCH');assert.equal(invalid.timeContext,undefined);
});


test('retry preserves the original request and funding even if a different option is selected',()=>{
 const first=nextResearchStart(null,'PLATFORM',()=>id);
 assert.deepEqual(first,{key:id,funding:'PLATFORM'});
 assert.equal(nextResearchStart(first,'BYOK',()=>{throw new Error('new key generated') }),first);
});
test('opaque retry storage is scoped to the signed-in account and survives reload without retaining secrets',()=>{
 const values=new Map();
 const storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
 const retry={key:'1c18aed0-9548-4fae-97fb-2e547fa34855',funding:'BYOK'};
 savePendingResearchStart('owner-a',retry,storage);
 assert.deepEqual(readPendingResearchStart('owner-a',storage),retry);assert.equal(readPendingResearchStart('owner-b',storage),null);
 assert.equal(readPendingResearchStart(undefined,storage),null);
 assert.equal(values.size,1);assert.deepEqual(Object.keys(JSON.parse([...values.values()][0])).sort(),['funding','key']);
 savePendingResearchStart('owner-a',null,storage);assert.equal(readPendingResearchStart('owner-a',storage),null);
});
test('cancellation and retry notices distinguish uncharged, refunded and already submitted work',()=>{
 assert.match(researchCancellationNotice(job),/No research credit has been charged/);
 assert.match(researchCancellationNotice({...job,creditState:'CHARGED',modelCalls:0}),/before the first model call is reserved/);
 assert.match(researchCancellationNotice({...job,creditState:'CHARGED',modelCalls:1}),/may be retained/);
 assert.match(researchCancellationNotice({...job,funding:'BYOK'}),/OpenAI may still charge/);
 assert.match(researchTerminalNotice({...job,phase:'FAILED',creditState:'REFUNDED'}),/credit was returned/);
 assert.match(researchTerminalNotice({...job,phase:'FAILED'}),/no credit was charged/);
 assert.match(researchTerminalNotice({...job,phase:'PARTIAL'}),/report is available/);
});
test('partial draft separates model inference from evidence and explicit missing checks',()=>{
 const html=renderToStaticMarkup(React.createElement(ResearchReport,{detail:{...detail,report:{...report,rationale:'The available epochs suggest variability but do not establish classification.',limitation:'Motion source unavailable.'}},onClose:()=>{}}));
 assert.match(html,/Partial result/);assert.match(html,/Why the agent thinks so/);assert.match(html,/Technical details/);assert.match(html,/without a result/);assert.match(html,/Solar-system motion fit<span class="sr-only">: Source unavailable/);assert.doesNotMatch(html,/Publish result/);
});


test('job date shows only a validated supplied creation timestamp and never invents one',()=>{
 const createdAt='2026-12-04T01:35:20.000Z';
 const html=renderToStaticMarkup(React.createElement(ResearchJobDate,{job:{...job,createdAt}}));
 assert.match(html,/dateTime="2026-12-04T01:35:20.000Z"/i);assert.ok(html.includes('title="'+localTime(createdAt)+'"'),'job date offers the reader\'s local time');assert.match(html,/ago|[0-9]{4}/);
 assert.equal(renderToStaticMarkup(React.createElement(ResearchJobDate,{job})), '');
 assert.equal(renderToStaticMarkup(React.createElement(ResearchJobDate,{job:{...job,createdAt:'not a date'}})), '');
});

test('start rejection distinguishes a known pre-admission denial from a transport or scheduler ambiguity',async t=>{
  let reply;
  globalThis.window={location:{origin:'https://fixture.test'}};t.after(()=>{delete globalThis.window;});
  t.mock.method(globalThis,'fetch',async()=>reply);
  const failure=(status,code,message='Server message')=>new Response(JSON.stringify({error:{code,message}}),{status,headers:{'content-type':'application/json'}});
  for(const [status,code,expected] of [[409,'INSUFFICIENT_CREDITS',true],[409,'NO_ELIGIBLE_CANDIDATE',true],[503,'BACKGROUND_NOT_READY',true],[503,'SCHEDULER_UNAVAILABLE',false],[409,'IDEMPOTENCY_CONFLICT',false],[500,'INSUFFICIENT_CREDITS',false]]){
    reply=failure(status,code);
    await assert.rejects(api().startWebResearch(id,'PLATFORM'),error=>{assert.equal(error.name==='ResearchStartRejected',expected);return true;});
  }
});

test('research status checks are frequent while active and less frequent while idle',async()=>{
 const {researchPollInterval}=await loadModule('../../web-frontend/src/WebResearchWorkspace.tsx');
 assert.equal(researchPollInterval(null),5000);
 assert.equal(researchPollInterval(state),5000);
 assert.equal(researchPollInterval({...state,jobs:[{...job,phase:'RUNNING'}]}),5000);
 assert.equal(researchPollInterval({...state,jobs:[{...job,phase:'PARTIAL'}]}),20000);
 assert.equal(researchPollInterval({...state,jobs:[]}),20000);
});


test('research funding choices stay visible without a connected key and link only to Settings',()=>{
 const disconnected={...state,jobs:[],platformReady:true,byokConfigured:false};
 const html=renderToStaticMarkup(React.createElement(ResearchFundingMethods,{data:disconnected,funding:'BYOK',locked:false,onChange:()=>{},onOpenFundingSettings:()=>{}}));
 assert.equal((html.match(/type="radio"/g)??[]).length,2);assert.match(html,/Not connected/);assert.match(html,/Connect API key/);assert.match(researchStartStatus(disconnected,'BYOK').note,/Connect your OpenAI API key in Settings/);assert.doesNotMatch(html,/type="password"|name="apiKey"|Remove API key|Connect key/);
 assert.doesNotMatch(html,/disabled=""/);assert.equal(researchStartStatus(disconnected,'BYOK').canStart,false);
 const connected=renderToStaticMarkup(React.createElement(ResearchFundingMethods,{data:{...disconnected,byokConfigured:true},funding:'BYOK',locked:true,onChange:()=>{},onOpenFundingSettings:()=>{}}));
 assert.match(connected,/your OpenAI API key/);assert.match(connected,/no fallback to credits/);assert.doesNotMatch(connected,/Connect an API key/);assert.doesNotMatch(connected,/type="password"|Remove API key/);
});
test('the initial research render does not claim an idle or first-investigation state before the server responds',()=>{
 const initial=renderToStaticMarkup(React.createElement(WebResearchWorkspace,{port:{load:async()=>{throw new Error('SSR did not mount')},detail:async()=>{},start:async()=>{},cancel:async()=>{},connectKey:async()=>{throw new Error('must not connect from research')},removeKey:async()=>{throw new Error('must not remove from research')}},onOpenFundingSettings:()=>{}}));
 assert.match(initial,/Loading[^<]*research/i);
 assert.doesNotMatch(initial,/Funding method|type="radio"|Start your first investigation|Start a new investigation|Start investigation|type="password"|sk-…|Remove API key|Connect key/);
});
test('initial research still permits retrying a persisted owner-scoped request without offering a new start',()=>{
 const priorWindow=Object.getOwnPropertyDescriptor(globalThis,'window');
 const stored=new Map();
 const storage={getItem:key=>stored.get(key)??null,setItem:(key,value)=>stored.set(key,value),removeItem:key=>stored.delete(key)};
 savePendingResearchStart('owner-a',{key:id,funding:'BYOK'},storage);
 try{
  Object.defineProperty(globalThis,'window',{configurable:true,value:{sessionStorage:storage}});
  const html=renderToStaticMarkup(React.createElement(WebResearchWorkspace,{port:{},ownerScope:'owner-a'}));
  assert.match(html,/Confirm previous start request/);const retry=html.match(/<button[^>]*>Retry same start request<\/button>/)?.[0];assert.ok(retry);assert.doesNotMatch(retry,/\bdisabled=/);
  assert.doesNotMatch(html,/Funding method|type="radio"|Start your first investigation|Start a new investigation|Start investigation/);
  const other=renderToStaticMarkup(React.createElement(WebResearchWorkspace,{port:{},ownerScope:'owner-b'}));
  assert.doesNotMatch(other,/Retry same start request/);
 }finally{if(priorWindow)Object.defineProperty(globalThis,'window',priorWindow);else delete globalThis.window;}
});
test('the cloud theme is active in the initial HTML before the JavaScript module runs',()=>{
 const html=readFileSync(new URL('../frontend/index.html',import.meta.url),'utf8');
 assert.match(html,/<html\b[^>]*\bclass="[^"]*\bastragents-cloud-theme\b[^"]*"/);
 assert.match(html,/<meta name="color-scheme" content="dark"\s*\/?>(?=[\s\S]*<script type="module")/);
});
test('history keeps server chronology, actual credit outcome and only terminal report actions',()=>{
 const jobs=[{...job,id:'recent',objectLabel:'ZTF26recent',phase:'PARTIAL',createdAt:'2026-12-04T08:00:00.000Z',creditState:'CHARGED',modelCalls:5},{...job,id:'older',phase:'FAILED',createdAt:'2026-12-03T08:00:00.000Z',creditState:'REFUNDED'}];
 const html=renderToStaticMarkup(React.createElement(ResearchHistory,{jobs,loaded:true,refreshError:'',detailLoading:null,onOpenReport:()=>{}}));
 assert.match(html,/Past investigations/);assert.ok(html.indexOf('ZTF26recent')<html.indexOf('Credit returned'));assert.match(html,/Partial result/);assert.match(html,/1 credit charged/);assert.match(html,/Credit returned/);assert.equal((html.match(/View report/g)??[]).length,1);assert.ok(html.includes('title="'+localTime('2026-12-04T08:00:00.000Z')+'"'));
});
test('the launch workspace has no general refund policy; history records actual refund status once',()=>{
 const initial=renderToStaticMarkup(React.createElement(WebResearchWorkspace,{port:{}}));
 assert.doesNotMatch(initial,/Cancellation and refunds/);
 const html=renderToStaticMarkup(React.createElement(ResearchHistory,{jobs:[{...job,phase:'CANCELLED',creditState:'REFUNDED'}],loaded:true,refreshError:'',detailLoading:null,onOpenReport:()=>{}}));
 assert.equal((html.match(/Credit returned/g)??[]).length,1);
 assert.doesNotMatch(html,/your credit was returned|Cancel investigation/);
});

test('stale funding never suggests a fresh start, while an uncertain idempotent attempt remains retryable',()=>{
 const ready={...state,jobs:[],platformReady:true};
 assert.equal(researchLaunchPresentation(ready,'PLATFORM','',false,false,null).disabled,false);
 const stale=researchLaunchPresentation(ready,'PLATFORM','offline',false,false,null);
 assert.equal(stale.disabled,true);assert.equal(stale.fresh,false);assert.match(stale.note,/Refresh before starting/);assert.doesNotMatch(stale.note,/Continues with/);
 const awaiting=researchLaunchPresentation(ready,'PLATFORM','',true,false,null);
 assert.equal(awaiting.disabled,true);assert.match(awaiting.note,/Waiting for updated/);
 const retry=researchLaunchPresentation(ready,'PLATFORM','offline',false,false,{key:id,funding:'PLATFORM'});
 assert.equal(retry.disabled,false);assert.match(retry.note,/Retry the same request/);
 const active=researchLaunchPresentation(state,'PLATFORM','',false,false,null);
 assert.equal(active.canStart,false);assert.equal(active.disabled,true);
 const activeRetry=researchLaunchPresentation(state,'PLATFORM','',false,false,{key:id,funding:'PLATFORM'});
 assert.equal(activeRetry.canStart,false);assert.equal(activeRetry.disabled,false);assert.match(activeRetry.note,/Retry the same request/);
});

test('report opens as a focused view with raw provenance collapsed and plain-language copy',()=>{
 const html=renderToStaticMarkup(React.createElement(ResearchReport,{detail,onClose:()=>{}}));
 assert.match(html,/Back to research/);assert.match(html,/<details class="web-evidence-provenance"><summary>Provenance<\/summary>/);
 assert.ok(html.indexOf('a'.repeat(64))>html.indexOf('<summary>Provenance'),'hashes stay inside Provenance');
 assert.match(html,/Assessment started/);assert.match(html,/model calls used/);assert.doesNotMatch(html,/Decision started|model calls reserved|independent review|Independent verification/);
});
test('the active job shows a stage stepper and unavailable funding cannot be selected',async()=>{
 const {ResearchStageStepper}=await loadModule('../../web-frontend/src/WebResearchWorkspace.tsx');
 const stepper=renderToStaticMarkup(React.createElement(ResearchStageStepper,{job:{...job,stage:'CHECKING_EVIDENCE',phase:'RUNNING'}}));
 assert.match(stepper,/<li class="is-current" aria-current="step">.*Checking evidence/);assert.equal((stepper.match(/is-done/g)??[]).length,3);
 const unavailable=renderToStaticMarkup(React.createElement(ResearchFundingMethods,{data:{...state,jobs:[]},funding:'BYOK',locked:false,onChange:()=>{},onOpenFundingSettings:()=>{}}));
 assert.match(unavailable,/your OpenAI API key/);assert.doesNotMatch(unavailable,/Use credits instead/);
 const empty=renderToStaticMarkup(React.createElement(ResearchFundingMethods,{data:{...state,jobs:[],platformReady:true,balance:0},funding:'PLATFORM',locked:false,onChange:()=>{},onOpenFundingSettings:()=>{}}));
 assert.doesNotMatch(empty,/Connect an API key/);
 const emptyNoKey=renderToStaticMarkup(React.createElement(ResearchFundingMethods,{data:{...state,jobs:[],platformReady:true,balance:0,byokConfigured:false},funding:'PLATFORM',locked:false,onChange:()=>{},onOpenFundingSettings:()=>{}}));
 assert.match(emptyNoKey,/Connect an API key/);
});

test('owner report renders catalog uncertainty without converting complete, absent or uncited checks into a negative',async t=>{
 const catalogEvidence={...evidence,id:'catalog-evidence',data:{source:'SSO_EVIDENCE',conclusion:'NO_ELIGIBLE_MATCH'}};
 const check={tool:'solar_system',purpose:'known_match',status:'COMPLETE',evidenceId:catalogEvidence.id,facts:['SSO_NO_ELIGIBLE_MATCH']};
 const complete={...detail,job:{...detail.job,phase:'COMPLETE'},evidence:[evidence,catalogEvidence],checks:[...detail.checks,check],report:{...report,action:'FOLLOW_UP_CANDIDATE',reason:null,rationale:'Consider additional observations.',limitation:'Limited observations',flipCondition:'New data',evidenceIds:[evidence.id,catalogEvidence.id],catalogAssociation:{assessment:'QUALIFIED_NO_MATCH',checkStatus:'COMPLETE'}}};
 let value=complete;
 globalThis.window={location:{origin:'https://fixture.test'}};t.after(()=>{delete globalThis.window;});t.mock.method(globalThis,'fetch',async()=>fixtureResponse(value));
 const render=async()=>renderToStaticMarkup(React.createElement(ResearchReport,{detail:await api().loadWebResearchDetail(id),onClose:()=>{}}));
 assert.match(await render(),/No eligible known catalog match/);assert.match(await render(),/Other moving objects are not ruled out/);
 value={...complete,report:{...complete.report,catalogAssociation:{assessment:'UNRESOLVED',checkStatus:'COMPLETE'}}};assert.match(await render(),/Catalog association unresolved/);assert.doesNotMatch(await render(),/No eligible known catalog match/);
 value={...complete,report:{...complete.report,evidenceIds:[evidence.id]}};assert.equal((await api().loadWebResearchDetail(id)).report.catalogAssociation,undefined);assert.match(await render(),/Catalog association unresolved/);
 value={...complete,report:{...complete.report,catalogAssociation:{assessment:'QUALIFIED_NO_MATCH',checkStatus:'NOT_APPLICABLE'}}};assert.match(await render(),/Catalog association unresolved/);
 value={...complete,report:{...complete.report,catalogAssociation:undefined}};assert.match(await render(),/Catalog association unresolved/);
});

test('owner details link directly to the exact published report, independent of grouped Feed or page limit',async t=>{
 const exactId='e'.repeat(64),otherId='f'.repeat(64);
 const complete={...detail,job:{...detail.job,phase:'COMPLETE'},publication:'PUBLIC',publicationId:exactId,report:{...report,action:'WATCH',reason:null,rationale:'Monitor.',limitation:'Limited observations',revisitBy:'2026-12-04',flipCondition:'New data'}};
 const other={id:otherId,object:detail.objectLabel,author:'test_user',palette:['#123456','#abcdef','#ffffff'],phase:'COMPLETE',outcome:'WATCH',publishedAt:'2026-12-06T00:00:00.000Z',checks:[],epochs:[{jd:2461374.8,band:'g',mag:12.345,error:null}]};
 let value=complete;
 globalThis.window={location:{origin:'https://fixture.test'}};t.after(()=>{delete globalThis.window;});t.mock.method(globalThis,'fetch',async()=>fixtureResponse(value));
 const render=async publication=>renderToStaticMarkup(React.createElement(ResearchReport,{detail:await api().loadWebResearchDetail(id),publication,onClose:()=>{}}));
 const html=await render(other);assert.match(html,new RegExp('/feed\\?publication='+exactId));assert.doesNotMatch(html,new RegExp(otherId+'|12\\.345 mag'));
 assert.match(await render(undefined),new RegExp('/feed\\?publication='+exactId));
 value={...complete,publication:'PRIVATE_DRAFT'};assert.doesNotMatch(await render(other),/View on Feed/);
});
