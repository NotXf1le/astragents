import {useEffect,useRef,useState} from 'react';
import './web-research-workspace.css';
import {ResearchStartRejected} from './lib/research-start';

export type WebResearchPhase='QUEUED'|'RUNNING'|'COMPLETE'|'PARTIAL'|'FAILED'|'CANCELLED';
export type WebResearchStage='QUEUED'|'CANDIDATE_QUEUED'|'ACQUIRING_CANDIDATE'|'PREPARING_CANDIDATE'|'CHECKING_EVIDENCE'|'ASSESSING_EVIDENCE'|'FINISHED';
export type WebResearchJob={id:string;phase:WebResearchPhase;modelCalls:number;funding:'PLATFORM'|'BYOK';objectLabel?:string;stage?:WebResearchStage;checksCompleted?:number;maxModelCalls?:number;creditState?:'BYOK'|'NOT_CHARGED'|'CHARGED'|'REFUNDED';createdAt?:string};
export type WebResearchFunding='PLATFORM'|'BYOK';
export type PendingResearchStart={key:string;funding:WebResearchFunding};
export type WebResearchState={balance:number;jobs:WebResearchJob[];byokAvailable:boolean;byokConfigured:boolean;platformReady?:boolean;personalReady?:boolean;recordedTestOnly?:boolean;temporaryModel?:boolean;platformUnavailableReason?:'NOT_CONFIGURED'|'TEMPORARY_LIMIT'};
export type WebResearchCheck={tool:string;purpose:string;status:'COMPLETE'|'UNAVAILABLE'|'INVALID'|'OUTSIDE_COVERAGE'|'INDETERMINATE';evidenceId:string|null};
export type WebResearchEvidence={id:string;sha256:string;availableAt:string;data:Record<string,unknown>};
export type WebResearchDetail={job:WebResearchJob;report:{action:string|null;reason:string|null;rationale:string|null;limitation:string|null;revisitBy:string|null;flipCondition:string|null;evidenceIds:string[]}|null;evidence:WebResearchEvidence[];cutoff?:string;objectLabel?:string;checks?:WebResearchCheck[];publication?:'PUBLIC'|'PRIVATE_DRAFT';publicationReason?:'NO_CONSENT'|'VERIFICATION_FAILED'|'INCOMPLETE'|null};
export interface WebResearchPort{
  detail(jobId:string):Promise<WebResearchDetail>;
  publish?(jobId:string):Promise<void>;
  load(signal?:AbortSignal):Promise<WebResearchState>;
  start(requestKey:string,funding:WebResearchFunding):Promise<void>;
  connectKey(apiKey:string):Promise<void>;
  removeKey():Promise<void>;
  cancel(jobId:string):Promise<void>;
}
const labels:Record<WebResearchPhase,string>={
  QUEUED:'Queued',RUNNING:'Investigating',COMPLETE:'Completed',PARTIAL:'Partial result',FAILED:'Failed',CANCELLED:'Cancelled',
};
const stages:Record<WebResearchStage,string>={QUEUED:'Waiting to start',CANDIDATE_QUEUED:'Waiting for candidate acquisition',ACQUIRING_CANDIDATE:'Acquiring astronomical data',PREPARING_CANDIDATE:'Preparing verified candidate',CHECKING_EVIDENCE:'Carrying out an evidence check',ASSESSING_EVIDENCE:'Assessing the available evidence',FINISHED:'Finished'};
const active=(job:WebResearchJob)=>job.phase==='QUEUED'||job.phase==='RUNNING';
export const isActiveResearchJob=active;
const stepLabels=['Queued','Acquiring data','Preparing candidate','Checking evidence','Assessing','Done'] as const;
const stageStep:Record<WebResearchStage,number>={QUEUED:0,CANDIDATE_QUEUED:0,ACQUIRING_CANDIDATE:1,PREPARING_CANDIDATE:2,CHECKING_EVIDENCE:3,ASSESSING_EVIDENCE:4,FINISHED:5};
export function researchStepIndex(job:WebResearchJob){
  if(job.stage)return stageStep[job.stage];
  return job.phase==='QUEUED'?0:active(job)?1:5;
}
export function ResearchStageStepper({job}:{job:WebResearchJob}){
  const current=researchStepIndex(job);
  return <ol className="web-research-stepper" aria-label="Investigation progress">{stepLabels.map((label,i)=><li key={label} className={i<current?'is-done':i===current?'is-current':''} aria-current={i===current?'step':undefined}><span aria-hidden="true" className="web-research-step-dot"/>{label}</li>)}</ol>;
}
export function researchPollInterval(data:WebResearchState|null){return !data||data.jobs.some(active)?5000:20000;}
const message=(reason:unknown)=>reason instanceof Error?reason.message:'Research could not be updated.';

// A funding availability flag concerns NEW admissions. In particular, the
// single-run pilot sets it false as soon as a valid investigation is queued.
export function researchStartStatus(data:WebResearchState|null,funding:WebResearchFunding){
  if(!data)return {canStart:false,note:'Loading your research availability…'};
  const job=data.jobs.find(active);
  if(job){
    const stage=job.stage&&job.stage!=='FINISHED'?stages[job.stage]:job.phase==='QUEUED'?'Your investigation is queued':'Your investigation is running';
    return {canStart:false,note:`${stage}. Continues in the background.`};
  }
  if(data.recordedTestOnly&&data.jobs.length>0)return {canStart:false,note:'The single recorded staging investigation has already been used.'};
  if(funding==='PLATFORM'){
    if(data.balance<1)return {canStart:false,note:'No research credits remain. You can connect a personal API key in Settings instead.'};
    if(data.platformReady===false)return {canStart:false,note:data.platformUnavailableReason==='TEMPORARY_LIMIT'?'The temporary model is busy or has reached its limit. No new credit will be charged.':'Credit-funded investigations are currently unavailable. No new credit will be charged.'};
  }else{
    if(!data.byokAvailable||data.personalReady===false)return {canStart:false,note:'Personal API investigations are currently unavailable.'};
    if(!data.byokConfigured)return {canStart:false,note:'Connect your OpenAI API key in Settings to start a personal API investigation.'};
  }
  return {canStart:true,note:'Continues with the tab closed.'};
}

export function researchLaunchPresentation(data:WebResearchState|null,funding:WebResearchFunding,refreshError:string,awaitingState:boolean,busy:boolean,pendingStart:PendingResearchStart|null){
  const status=researchStartStatus(data,funding);
  const fresh=!!data&&!refreshError&&!awaitingState;
  const disabled=busy||(!pendingStart&&(!status.canStart||!fresh));
  const note=busy?'Updating investigation…':pendingStart?'Retry the same request to confirm its outcome.':refreshError?'Research status is unavailable. Refresh before starting a new investigation.':awaitingState?'Waiting for updated account and investigation status…':status.note;
  return {disabled,note,fresh,canStart:status.canStart};
}

function fundingLabel(job:WebResearchJob){
  if(job.funding==='BYOK')return 'Personal API · no credits used';
  if(job.creditState==='NOT_CHARGED')return active(job)?'No credit charged yet':'No credit charged';
  if(job.creditState==='REFUNDED')return 'Credit returned';
  if(job.creditState==='CHARGED')return '1 credit charged';
  return 'Credit-funded';
}
function spendLabel(job:WebResearchJob){return `${job.modelCalls}${job.maxModelCalls===undefined?'':` / ${job.maxModelCalls}`} model calls used`;}
export function nextResearchStart(pending:PendingResearchStart|null,funding:WebResearchFunding,createKey:()=>string):PendingResearchStart{
  // Reconcile an ambiguous POST with its original funding and idempotency key.
  // A new funding choice must never silently create a second investigation.
  return pending??{key:createKey(),funding};
}
const pendingStorageKey=(ownerScope:string)=>`astragents.research.pending.v1:${encodeURIComponent(ownerScope)}`;
export function readPendingResearchStart(ownerScope?:string,storage?:Pick<Storage,'getItem'>):PendingResearchStart|null{
  if(!ownerScope)return null;
  try{
    const raw=(storage??window.sessionStorage).getItem(pendingStorageKey(ownerScope));
    if(!raw)return null;
    const value=JSON.parse(raw);
    return typeof value?.key==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.key)&&(value.funding==='PLATFORM'||value.funding==='BYOK')?{key:value.key,funding:value.funding}:null;
  }catch{return null;}
}
export function savePendingResearchStart(ownerScope:string|undefined,pending:PendingResearchStart|null,storage?:Pick<Storage,'setItem'|'removeItem'>){
  if(!ownerScope)return;
  try{
    const target=storage??window.sessionStorage,key=pendingStorageKey(ownerScope);
    if(pending)target.setItem(key,JSON.stringify({key:pending.key,funding:pending.funding}));
    else target.removeItem(key);
  }catch{/* In-memory idempotency remains available without browser storage. */}
}
export function researchCancellationNotice(job:WebResearchJob){
  if(job.funding==='BYOK')return 'No Astragents credits are used. OpenAI may still charge for a request already submitted.';
  if(job.creditState==='NOT_CHARGED')return 'No research credit has been charged. The final credit status will be shown after cancellation.';
  if(job.modelCalls===0)return 'An unused credit is returned if cancellation finishes before the first model call is reserved.';
  return 'A credit may be retained because model work has already started. The final credit status will be shown after cancellation.';
}
export function researchTerminalNotice(job:WebResearchJob){
  if(job.funding==='BYOK'&&(job.phase==='FAILED'||job.phase==='CANCELLED'))return 'Investigation did not finish. OpenAI may still bill requests already submitted; no Astragents credit was used.';
  if(job.phase==='FAILED')return job.creditState==='REFUNDED'?'The investigation could not finish; your credit was returned.':job.creditState==='NOT_CHARGED'?'The investigation could not start; no credit was charged.':'The investigation could not finish. Review the recorded funding status before starting another.';
  if(job.phase==='CANCELLED')return job.creditState==='REFUNDED'?'Investigation stopped; your credit was returned.':job.creditState==='NOT_CHARGED'?'Investigation stopped before a credit was charged.':'Investigation stopped. Requests already submitted may have incurred costs.';
  if(job.phase==='PARTIAL')return 'A report is available, with the evidence collected and its limitations.';
  return '';
}
function checkLabel(tool:string,purpose:string){
  const key=tool+':'+purpose;
  const names:Record<string,string>={'photometry:epochs':'Photometry · selected epochs','stamps:morphology':'Image morphology · measurements','solar_system:motion':'Solar-system motion fit','solar_system:known_match':'Known solar-system object check','multiwavelength:xray':'X-ray archive check','multiwavelength:infrared':'Infrared archive check','multiwavelength:ultraviolet':'Ultraviolet archive check','multiwavelength:radio':'Radio archive check'};
  return names[key]??`${tool.replaceAll('_',' ')} · ${purpose.replaceAll('_',' ')}`;
}
const dispositions:Record<WebResearchCheck['status'],string>={COMPLETE:'Check finished',UNAVAILABLE:'Source unavailable',INVALID:'Evidence failed validation',OUTSIDE_COVERAGE:'Outside source coverage',INDETERMINATE:'Inconclusive'};
const outcomes:Record<string,string>={LIKELY_ARTIFACT:'Likely artifact',KNOWN_OBJECT:'Known object',WATCH:'Watch',FOLLOW_UP_CANDIDATE:'Follow-up candidate',INSUFFICIENT_EVIDENCE:'Insufficient evidence',BUDGET_EXHAUSTED:'Scientific check limit reached',MODEL_BUDGET_EXHAUSTED:'Model call limit reached'};
// Show times in the reader's own time zone and locale.
export function localTime(date:string){
  if(!Number.isFinite(Date.parse(date)))return date;
  try{return new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(new Date(date));}
  catch{return new Date(date).toLocaleString();}
}
const cutoffText=localTime;
export function ResearchJobDate({job}:{job:WebResearchJob}){
  if(!job.createdAt||!Number.isFinite(Date.parse(job.createdAt)))return null;
  return <time className="web-research-job-date" dateTime={job.createdAt}>Created {cutoffText(job.createdAt)}</time>;
}
export function ResearchFundingMethods({data,funding,locked,onChange,onOpenFundingSettings}:{data:WebResearchState|null;funding:WebResearchFunding;locked:boolean;onChange:(funding:WebResearchFunding)=>void;onOpenFundingSettings?:()=>void}){
  const configured=data?.byokConfigured===true;
  const available=data?data.byokAvailable&&data.personalReady!==false:null;
  const personalState=!data?'Checking availability':!available?'Unavailable':configured?'Connected':'Not connected';
  const platformState=!data?'Checking availability':data.platformReady===false?'Unavailable':data.balance<1?'No credits':data.temporaryModel?'Temporary model':'Available';
  const platformUnavailable=platformState==='Unavailable';
  const personalUnavailable=personalState==='Unavailable';
  const platformWhy=data?.platformUnavailableReason==='TEMPORARY_LIMIT'?'The shared model is busy or at its limit right now.':'Credit-funded research is not available right now.';
  return <fieldset className="web-research-funding" aria-label="Funding method">
    <legend>Funding method</legend>
    <div className="web-funding-options">
      <label className={'web-funding-option '+(funding==='PLATFORM'?'is-selected':'')}><input type="radio" name="research-funding" checked={funding==='PLATFORM'} onChange={()=>onChange('PLATFORM')} disabled={locked||platformUnavailable}/><span className="web-funding-copy"><strong>Credits</strong><small>{platformUnavailable?platformWhy:'1 credit per started investigation'}</small></span><span className="web-funding-state">{platformState}</span></label>
      <label className={'web-funding-option '+(funding==='BYOK'?'is-selected':'')}><input type="radio" name="research-funding" checked={funding==='BYOK'} onChange={()=>onChange('BYOK')} disabled={locked||personalUnavailable}/><span className="web-funding-copy"><strong>Personal OpenAI API</strong><small>{personalUnavailable?'Personal API research is not available right now.':'Pay OpenAI for usage; no credits used'}</small></span><span className="web-funding-state">{personalState}</span></label>
    </div>
    {data&&funding==='PLATFORM'&&platformState==='No credits'&&onOpenFundingSettings&&!personalUnavailable&&<div className="web-funding-settings-link">
      <p>You have no credits left. Use your own OpenAI API key to keep researching.</p>
      <button type="button" className="secondary-button" onClick={onOpenFundingSettings}>Connect an API key</button>
    </div>}
    {data&&funding==='BYOK'&&<div className="web-funding-settings-link">
      {configured&&available&&<p>Requests use your key, with no fallback to credits.</p>}
      {onOpenFundingSettings&&<button type="button" className="web-research-text-action" onClick={onOpenFundingSettings}>{!configured&&available?'Connect API key':'Funding settings'}</button>}
    </div>}
  </fieldset>;
}
export function ResearchHistory({jobs,loaded,refreshError,detailLoading,onOpenReport}:{jobs:WebResearchJob[];loaded:boolean;refreshError:string;detailLoading:string|null;onOpenReport:(id:string)=>void}){
  const completed=jobs.filter(job=>job.phase==='COMPLETE');
  const unfinished=jobs.filter(job=>job.phase!=='COMPLETE');
  const renderRows=(items:WebResearchJob[])=><ul>{items.map((job)=><li key={job.id} className="web-history-row">
      <span aria-hidden="true" className={'web-history-status-dot is-'+job.phase.toLowerCase()}/>
      <div className="web-job-info"><strong>{job.objectLabel??labels[job.phase]}</strong><div className="web-history-meta"><span className={'web-history-status is-'+job.phase.toLowerCase()}>{labels[job.phase]}</span><ResearchJobDate job={job}/><span>{fundingLabel(job)}</span></div><small>{spendLabel(job)}{job.checksCompleted!==undefined?` · ${job.checksCompleted} checks finished`:null}</small>{(job.funding==='BYOK'||job.phase==='PARTIAL')&&researchTerminalNotice(job)&&<span className="web-job-terminal-note">{researchTerminalNotice(job)}</span>}</div>
      <div className="web-history-action">{(job.phase==='COMPLETE'||job.phase==='PARTIAL')&&<button className="web-research-text-action" type="button" data-report-job={job.id} disabled={detailLoading===job.id} onClick={()=>onOpenReport(job.id)}>{detailLoading===job.id?'Loading report…':'View report'} <span aria-hidden="true">→</span></button>}</div>
    </li>)}</ul>;
  return <section className="web-research-history" aria-label="Past investigations">
    <div className="web-history-heading"><h3>Past investigations</h3></div>
    {!loaded?<p role="status">{refreshError?'Research history unavailable.':'Loading research…'}</p>:completed.length?renderRows(completed):<p className="web-history-empty">No completed investigations yet.</p>}
    {loaded&&unfinished.length>0&&<details className="web-unfinished-history"><summary>Unfinished investigations <span>{unfinished.length}</span></summary>{renderRows(unfinished)}</details>}
  </section>;
}
const scalar=(value:unknown)=>value===null||value===undefined?'—':typeof value==='boolean'?(value?'Yes':'No'):typeof value==='number'||typeof value==='string'?String(value):'—';
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const measurementLabels:Record<string,string>={jd:'Julian date',magpsf:'PSF mag',sigmapsf:'PSF mag uncertainty',isdiffpos:'Positive subtraction',snr_psf:'PSF S/N',centroid_offset_px:'Centroid offset (px)',fwhm_px:'FWHM (px)',psf_fit_chi2:'PSF fit χ²'};
const labelField=(key:string)=>measurementLabels[key]??key.replaceAll('_',' ').replace(/([a-z])([A-Z])/g,'$1 $2');
const evidenceTitle=(e:WebResearchEvidence)=>{
  if(e.id.startsWith('epochs-'))return 'Selected alert epochs';
  if(e.id.startsWith('morphology-'))return 'Image morphology measurements';
  if(e.id.startsWith('motion-'))return 'Motion fit';
  if(e.id.startsWith('sso-'))return 'Solar-system association check';
  if(e.data.source==='MULTIWAVELENGTH_EVIDENCE')return `${String(e.data.domain??'Multiwavelength').replaceAll('_',' ')} archive evidence`;
  return typeof e.data.source==='string'?e.data.source.replaceAll('_',' '):'Verified evidence';
};

function ScalarFields({data}:{data:Record<string,unknown>}){
  const fields=Object.entries(data).filter(([,v])=>v===null||['string','number','boolean'].includes(typeof v));
  return fields.length?<dl className="web-report-fields">{fields.map(([k,v])=><div key={k}><dt>{labelField(k)}</dt><dd>{scalar(v)}</dd></div>)}</dl>:null;
}
function PacketAssessment({data}:{data:Record<string,unknown>}){
  if(!record(data.packetAssessment))return null;
  const assessment=data.packetAssessment;
  const claims=Array.isArray(assessment.claims)?assessment.claims.filter(record):[];
  return <div className="web-packet-assessment"><h5>Automated image checks</h5>
    {typeof assessment.scope==='string'&&<p>{assessment.scope}</p>}
    {claims.length===0?<p>No automated image check produced a qualifying finding.</p>:claims.map((claim,i)=><div key={i} className="web-report-explanation">
      <h5>{typeof claim.claimCode==='string'?claim.claimCode.replaceAll('_',' ').toLowerCase():'Packet finding'}</h5>
      <p>{scalar(claim.conclusion)} · {scalar(claim.reliability)}</p>
      {record(claim.measurements)&&<ScalarFields data={claim.measurements}/>}
    </div>)}
  </div>;
}
function EvidenceMeasurements({evidence:e}:{evidence:WebResearchEvidence}){
  if(Array.isArray(e.data.epochs)&&e.data.epochs.length&&e.data.epochs.every(record)){
    const rows=e.data.epochs as Record<string,unknown>[];
    const possible=e.id.startsWith('morphology-')?['epoch_id','jd','band','isdiffpos','centroid_offset_px','dipole_score','masked_fraction','fwhm_px','elong','psf_fit_chi2']:['jd','band','magpsf','sigmapsf','isdiffpos','snr_psf'];
    const cols=possible.filter(k=>rows.some(row=>Object.hasOwn(row,k)));
    if(cols.length)return <div tabIndex={0} aria-label="Evidence measurements, scroll horizontally if needed" className="web-evidence-table-wrap"><table className="web-evidence-table"><caption>{rows.length} selected epochs · missing values shown as —</caption><thead><tr>{cols.map(c=><th scope="col" key={c}>{labelField(c)}</th>)}</tr></thead><tbody>{rows.map((row,i)=><tr key={i}>{cols.map(c=><td key={c}>{scalar(row[c])}</td>)}</tr>)}</tbody></table></div>;
  }
  if(record(e.data.fit))return <>{record(e.data.fit.parameters)&&<><h5>Fit parameters</h5><ScalarFields data={e.data.fit.parameters}/></>}{record(e.data.fit.fit_quality)&&<><h5>Fit quality</h5><ScalarFields data={e.data.fit.fit_quality}/></>}{Array.isArray(e.data.fit.limitations)&&e.data.fit.limitations.filter(x=>typeof x==='string').length>0&&<p>{e.data.fit.limitations.filter(x=>typeof x==='string').join(' ')}</p>}</>;
  if(record(e.data.summary))return <ScalarFields data={e.data.summary}/>;
  if(Array.isArray(e.data.records))return <p>{e.data.records.length} time-bounded archive records. Full records are under Provenance.</p>;
  return null;
}
export function ResearchReport({detail,onClose,onPublish,publishing=false}:{detail:WebResearchDetail;onClose:()=>void;onPublish?:()=>void;publishing?:boolean}){
  const report=detail.report;
  const back=<button type="button" className="web-research-back" onClick={onClose}><span aria-hidden="true">←</span> Back to research</button>;
  if(!report)return <section className="web-private-report" aria-label="Research report">{back}<div className="web-report-heading"><h3>Research report</h3></div><p>A verified report is not available for this investigation.</p></section>;
  const result=report.action??report.reason;
  const partial=detail.job.phase==='PARTIAL';
  return <section className="web-private-report" aria-label="Research report">
    {back}
    <div className="web-report-heading"><div><p className="web-research-kicker">{partial?'UNFINISHED RESEARCH':detail.publication==='PUBLIC'?'PUBLIC RESEARCH REPORT':'PRIVATE RESEARCH REPORT'}</p><h3>{detail.objectLabel??'Astronomical investigation'}</h3></div></div>
    <p className="web-report-warning">{partial?'Private report. No final scientific conclusion was reached.':detail.publication==='PUBLIC'?'Published to the Feed under your public profile.':'Private report. Not published to the Feed.'} The recommendation is an AI assessment, not a confirmed discovery; it is shown separately from the verified evidence.</p>
    {!partial&&detail.publication==='PRIVATE_DRAFT'&&detail.publicationReason==='NO_CONSENT'&&<div className="web-research-retry"><p>This report was created before automatic publishing. You can publish its scientific summary to the Feed under your public profile, at no additional cost.</p>{onPublish&&<button type="button" className="primary-button" disabled={publishing} onClick={onPublish}>{publishing?'Publishing…':'Publish report'}</button>}</div>}
    {!partial&&detail.publication==='PRIVATE_DRAFT'&&detail.publicationReason==='VERIFICATION_FAILED'&&<p className="web-research-error" role="status">This report did not pass the automatic checks required for publishing, so it stays private. The report itself is kept.</p>}
    {detail.cutoff&&<p className="web-report-meta">Assessment started {cutoffText(detail.cutoff)} · {spendLabel(detail.job)}</p>}
    <div className="web-report-result"><p className="web-research-kicker">{partial?'PARTIAL RESULT':'MODEL RECOMMENDATION'}</p><h2>{result?(outcomes[result]??result.replaceAll('_',' ')):'Result unavailable'}</h2>
      {partial&&<p>The investigation ended without a verified classification or follow-up recommendation.</p>}
      {report.rationale&&<div className="web-report-explanation"><h4>Model interpretation</h4><p>{report.rationale}</p></div>}
      {!report.rationale&&partial&&<p>No model interpretation was recorded. See observations and missing checks below.</p>}
      {report.limitation&&<div className="web-report-explanation"><h4>Limitations</h4><p>{report.limitation}</p></div>}
      {report.revisitBy&&<div className="web-report-explanation"><h4>Revisit by</h4><p>{cutoffText(report.revisitBy)}</p></div>}
      {report.flipCondition&&<div className="web-report-explanation"><h4>What would change this decision?</h4><p>{report.flipCondition}</p></div>}
    </div>
    {detail.checks&&<div className="web-report-checks"><h3>Scientific checks</h3>{detail.checks.length===0?<p>No completed scientific check was recorded.</p>:<ol>{detail.checks.map((check,i)=>{
      const evidenceIndex=detail.evidence.findIndex(e=>e.id===check.evidenceId);
      const evidenceAnchor='research-evidence-'+evidenceIndex;
      return <li key={i}><span>{checkLabel(check.tool,check.purpose)}</span><span className="web-check-disposition">{dispositions[check.status]}{check.status==='COMPLETE'&&!check.evidenceId?' · no verified summary':''}</span>{evidenceIndex>=0&&<a href={'#'+evidenceAnchor} onClick={event=>{event.preventDefault();const target=document.getElementById(evidenceAnchor);target?.focus();target?.scrollIntoView({block:'start'});}}>Evidence</a>}</li>;
    })}</ol>}
    {detail.checks.some(c=>c.status!=='COMPLETE'||!c.evidenceId)&&<div className="web-research-missing"><h4>Missing or inconclusive evidence</h4><ul>{detail.checks.filter(c=>c.status!=='COMPLETE'||!c.evidenceId).map((check,i)=><li key={i}>{checkLabel(check.tool,check.purpose)}: {check.status==='COMPLETE'?'No verified summary':dispositions[check.status]}</li>)}</ul></div>}
    <p>Unavailable, invalid or inconclusive checks do not establish a non-detection.</p></div>}
    <h3>Verified evidence summaries <small>({detail.evidence.length})</small></h3>
    {detail.evidence.length===0&&<p>No verified evidence summary is available.</p>}
    {detail.evidence.map((e,i)=><article id={'research-evidence-'+i} key={e.id} tabIndex={-1} className="web-evidence-card">
      <div className="web-evidence-heading"><h4>{evidenceTitle(e)}</h4><span>{report.evidenceIds.includes(e.id)?'Cited in report':'Collected evidence'}</span></div>
      <p className="web-report-meta">Evidence available {cutoffText(e.availableAt)}</p>
      {typeof e.data.scope==='string'&&<p>{e.data.scope}</p>}
      {typeof e.data.conclusion==='string'&&<p><strong>Source conclusion:</strong> {e.data.conclusion.replaceAll('_',' ')}</p>}
      <EvidenceMeasurements evidence={e}/>
      <PacketAssessment data={e.data}/>
      <details className="web-evidence-provenance"><summary>Provenance</summary>
        <dl className="web-report-fields">{record(e.data.packetAssessment)&&typeof e.data.packetAssessment.policyVersion==='string'&&<div><dt>Policy version</dt><dd><code>{e.data.packetAssessment.policyVersion}</code></dd></div>}<div><dt>Source pointer</dt><dd><code>{scalar(e.data.pointer)}</code></dd></div><div><dt>Summary SHA-256</dt><dd><code>{e.sha256}</code></dd></div>{typeof e.data.sourceSha256==='string'&&<div><dt>Source artifact SHA-256</dt><dd><code>{e.data.sourceSha256}</code></dd></div>}<div><dt>Evidence ID</dt><dd><code>{e.id}</code></dd></div></dl>
        <pre>{JSON.stringify(e.data,null,2)}</pre>
      </details>
    </article>)}
  </section>
}

export function WebResearchWorkspace({port,ownerScope,onOpenFundingSettings,fundingRevision,onStateChange}:{port:WebResearchPort;ownerScope?:string;onOpenFundingSettings?:()=>void;fundingRevision?:number;onStateChange?:(state:WebResearchState)=>void}){
  const [data,setData]=useState<WebResearchState|null>(null);
  const [error,setError]=useState('');
  const [refreshError,setRefreshError]=useState('');
  const [busy,setBusy]=useState(false);
  const [detail,setDetail]=useState<WebResearchDetail|null>(null);
  const [detailLoading,setDetailLoading]=useState<string|null>(null);
  const [pendingStart,setPendingStart]=useState<PendingResearchStart|null>(()=>readPendingResearchStart(ownerScope));
  const pendingKey=useRef<PendingResearchStart|null>(pendingStart);
  const [funding,setFunding]=useState<WebResearchFunding>(pendingStart?.funding??'PLATFORM');
  const [lastChecked,setLastChecked]=useState<string|null>(null);
  const [awaitingState,setAwaitingState]=useState(false);
  const [cancelId,setCancelId]=useState<string|null>(null);
  const [forgetRetry,setForgetRetry]=useState(false);
  const lastFundingRevision=useRef(fundingRevision);
  const requestGeneration=useRef(0);
  const detailGeneration=useRef(0);
  const reportRef=useRef<HTMLDivElement>(null);
  const mounted=useRef(false);
  const mutationBusy=useRef(false);
  const latestState=useRef<WebResearchState|null>(null);
  const reschedulePoll=useRef<()=>void>(()=>{});
  const onStateChangeRef=useRef(onStateChange);
  onStateChangeRef.current=onStateChange;
  const reportOpener=useRef<string|null>(null);
  const refresh=async(signal?:AbortSignal)=>{
    const generation=++requestGeneration.current;
    try{
      const value=await port.load(signal);
      if(mounted.current&&generation===requestGeneration.current&&!signal?.aborted){latestState.current=value;setData(value);setLastChecked(new Date().toISOString());setRefreshError('');setAwaitingState(false);onStateChangeRef.current?.(value);}
    }catch(reason){
      if(mounted.current&&generation===requestGeneration.current&&!signal?.aborted)setRefreshError(message(reason));
    }
  };
  useEffect(()=>{
    mounted.current=true;
    const controller=new AbortController();
    let timer:number|undefined, polling=false;
    const schedule=()=>{if(timer!==undefined)window.clearTimeout(timer);if(!controller.signal.aborted&&!document.hidden)timer=window.setTimeout(poll,researchPollInterval(latestState.current));};
    const poll=async()=>{
      if(polling||controller.signal.aborted||document.hidden)return;
      polling=true;
      try{await refresh(controller.signal);}finally{polling=false;schedule();}
    };
    const visible=()=>{if(document.hidden){if(timer!==undefined)window.clearTimeout(timer);}else void poll();};
    reschedulePoll.current=schedule;
    document.addEventListener('visibilitychange',visible);
    window.addEventListener('online',visible);
    void poll();
    return()=>{mounted.current=false;reschedulePoll.current=()=>{};controller.abort();detailGeneration.current++;if(timer!==undefined)window.clearTimeout(timer);document.removeEventListener('visibilitychange',visible);window.removeEventListener('online',visible);};
  },[port]);
  useEffect(()=>{
    // Key setup belongs to Settings. Refresh its availability without
    // remounting the workspace, losing a selected report or clearing retry.
    if(lastFundingRevision.current===fundingRevision)return;
    lastFundingRevision.current=fundingRevision;
    setAwaitingState(true);
    void refresh().finally(()=>reschedulePoll.current());
  },[fundingRevision,port]);
  useEffect(()=>{
    if(detail){reportRef.current?.focus();window.scrollTo?.({top:0});return;}
    // Return focus to the row that opened the report.
    const id=reportOpener.current;
    if(id)document.querySelector<HTMLButtonElement>(`[data-report-job="${CSS.escape(id)}"]`)?.focus();
  },[detail]);
  const mutate=async(action:()=>Promise<void>)=>{
    if(mutationBusy.current)return;
    mutationBusy.current=true;setBusy(true);setAwaitingState(true);setError('');
    try{await action();}
    catch(reason){if(mounted.current)setError(message(reason));}
    finally{if(mounted.current){await refresh();reschedulePoll.current();}mutationBusy.current=false;if(mounted.current)setBusy(false);}
  };
  const updatePending=(value:PendingResearchStart|null)=>{
    pendingKey.current=value;
    savePendingResearchStart(ownerScope,value);
    if(mounted.current)setPendingStart(value);
  };
  const start=()=>void mutate(async()=>{
    // Preserve the same request key after an ambiguous network failure.
    const prior=pendingKey.current;
    if(!prior&&(!launch.canStart||!fresh))return;
    const request=nextResearchStart(prior,funding,()=>crypto.randomUUID());
    updatePending(request);
    try{await port.start(request.key,request.funding);}
    catch(reason){
      // A prior uncertain attempt must retain its key even when a later request
      // is rejected; only the first authoritative rejection can clear it.
      if(!prior&&reason instanceof ResearchStartRejected)updatePending(null);
      throw reason;
    }
    updatePending(null);
    if(mounted.current)setForgetRetry(false);
  });
  const openReport=async(id:string)=>{
    const generation=++detailGeneration.current;
    setDetailLoading(id);setError('');
    try{const value=await port.detail(id);if(mounted.current&&generation===detailGeneration.current){reportOpener.current=id;setDetail(value);}}catch(reason){if(mounted.current&&generation===detailGeneration.current)setError(message(reason));}
    finally{if(mounted.current&&generation===detailGeneration.current)setDetailLoading(null);}
  };
  const closeReport=()=>{detailGeneration.current++;setDetail(null);setDetailLoading(null);};
  const launch=researchLaunchPresentation(data,funding,refreshError,awaitingState,busy,pendingStart);
  const {fresh}=launch;
  const activeJob=data?.jobs.find(active);
  const history=data?.jobs.filter(job=>!active(job))??[];
  const cancellation=activeJob&&cancelId===activeJob.id;
  const confirmedCancel=()=>{if(!activeJob||!cancellation||!fresh)return;const id=activeJob.id;setCancelId(null);void mutate(()=>port.cancel(id));};
  if(detail)return <section className="web-research-workspace" aria-label="Cloud research">
    {error&&<p className="web-research-error" role="alert">{error}</p>}
    <div className="web-report-focus" ref={reportRef} tabIndex={-1}><ResearchReport detail={detail} onClose={closeReport} publishing={busy} onPublish={port.publish?()=>{const id=detail.job.id;void mutate(async()=>{await port.publish!(id);await openReport(id);});}:undefined}/></div>
  </section>;
  return <section className="web-research-workspace" aria-label="Cloud research">
    <header className="web-research-header">
      <div><h2>Research</h2><p>{data?.recordedTestOnly?'Recorded test candidate.':'Investigate astronomical candidates and review your findings.'}</p></div>
      <div className="web-balance-inline" aria-label={data?`${data.balance} credits available`:'Loading credit balance'}><span>Credits</span><strong>{data?.balance??'—'}</strong></div>
    </header>
    {activeJob&&<section className="web-current-research" aria-label="Current investigation">
      <div className="web-current-research-heading"><div><p className="web-research-kicker">CURRENT INVESTIGATION</p><h3>{activeJob.objectLabel??'Candidate acquisition'}</h3></div><span className="web-current-phase"><span aria-hidden="true" className="web-active-indicator"/>{labels[activeJob.phase]}</span></div>
      <ResearchStageStepper job={activeJob}/>
      <p className="web-current-stage">{activeJob.stage&&activeJob.stage!=='FINISHED'?stages[activeJob.stage]:activeJob.phase==='QUEUED'?'Waiting to start':'Investigating'}</p>
      <p className="web-current-meta">{spendLabel(activeJob)}{activeJob.checksCompleted!==undefined?` · ${activeJob.checksCompleted} checks finished`:''} · {fundingLabel(activeJob)}</p>
      <ResearchJobDate job={activeJob}/>
      {cancellation?<div role="group" aria-label="Confirm cancellation" className="web-current-cancel"><p><strong>Stop this investigation?</strong> {researchCancellationNotice(activeJob)}</p>{!fresh&&<p role="status">Refresh investigation status before stopping.</p>}<div className="web-research-actions"><button type="button" className="secondary-button" disabled={busy||!fresh} onClick={confirmedCancel}>Stop investigation</button><button type="button" className="secondary-button" onClick={()=>setCancelId(null)}>Keep running</button></div></div>:<button className="web-research-text-action" disabled={busy} type="button" onClick={()=>setCancelId(activeJob.id)}>Cancel investigation</button>}
    </section>}
    <section className="web-new-investigation" aria-labelledby="web-new-investigation-title">
      <div className="web-new-investigation-heading"><h3 id="web-new-investigation-title">New investigation</h3><p>Astragents picks an available ZTF candidate for you. When an investigation completes and passes the automatic publishing checks, its report is published to the Feed under your public profile. Unfinished investigations stay private.</p></div>
      <ResearchFundingMethods data={data} funding={funding} locked={busy||!!pendingStart||!data} onChange={setFunding} onOpenFundingSettings={onOpenFundingSettings}/>
      <div className="web-research-cost"><p>{funding==='PLATFORM'?'No credit is charged until an investigation starts.':'Actual charges depend on API usage.'}</p></div>
      <div className="web-research-start-row"><button className="primary-button" type="button" aria-describedby="web-research-start-status" disabled={launch.disabled} onClick={start}>{busy?'Working…':pendingStart?'Retry same start request':'Start investigation'}</button><p id="web-research-start-status" className="web-research-note" role="status">{launch.note}</p></div>
    </section>
    <div className="web-refresh-line">{lastChecked&&<p className="web-research-last-check">Last checked: <time dateTime={lastChecked}>{cutoffText(lastChecked)}</time></p>}<button className="web-research-text-action" type="button" disabled={busy} onClick={()=>void refresh()}>Refresh <span aria-hidden="true">↻</span></button></div>
    {refreshError&&<p className="web-research-error" role="alert">{data?'Could not refresh live status. Showing the last successful check. New starts are disabled until status is refreshed. ':''}{refreshError}</p>}
    {error&&<p className="web-research-error" role="alert">{error}</p>}
    {pendingStart&&!busy&&<div className="web-research-retry"><p>The previous start request has not been confirmed. Retrying uses the same request and funding method, so it cannot create a second charge for that request. If it was not accepted previously, the normal cost applies.</p>
      {forgetRetry?<><p>Forgetting this retry does not cancel any accepted investigation. A new start may incur a separate charge.</p><div className="web-research-actions"><button type="button" className="secondary-button" onClick={()=>{updatePending(null);setForgetRetry(false);setAwaitingState(true);void refresh();}}>Forget retry</button><button type="button" className="secondary-button" onClick={()=>setForgetRetry(false)}>Keep retry</button></div></>:<button type="button" className="secondary-button" onClick={()=>setForgetRetry(true)}>Use a new request instead</button>}
    </div>}
    <ResearchHistory jobs={history} loaded={!!data} refreshError={refreshError} detailLoading={detailLoading} onOpenReport={id=>void openReport(id)}/>
  </section>
}
