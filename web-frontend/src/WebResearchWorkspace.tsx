import {createContext,useContext,useEffect,useMemo,useRef,useState} from 'react';
import './web-research-workspace.css';
import {ResearchStartRejected} from './lib/research-start';
import {catalogAssociationDescription,catalogAssociationLabel,type CatalogAssociation} from './lib/catalog-association';
import {LightCurve,VerdictChip,factLabels,navigateInApp,publicPublicationPath,summaryLabels,useWebPublications,type Publication} from './WebPublications';
export const researchImageUrl=(jobId:string,plane:string)=>'/api/v1/me/web-research/'+encodeURIComponent(jobId)+'/images/'+plane;
/** Owner-only images need the signed-in request headers, so they are fetched and shown as blob URLs when the port can load them. */
type ResearchImageLoader=(jobId:string,plane:string,signal?:AbortSignal)=>Promise<Blob>;
const ResearchImageContext=createContext<ResearchImageLoader|undefined>(undefined);
const imageCache=new Map<string,Promise<string|null>>();
function useResearchImage(jobId:string,plane:string):string|null|false{
  const loader=useContext(ResearchImageContext);
  const [src,setSrc]=useState<string|null|false>(loader?null:researchImageUrl(jobId,plane));
  useEffect(()=>{
    if(!loader){setSrc(researchImageUrl(jobId,plane));return;}
    let live=true;const key=jobId+':'+plane;
    let pending=imageCache.get(key);
    if(!pending){pending=loader(jobId,plane).then(blob=>blob.size&&blob.type.startsWith('image/')?URL.createObjectURL(blob):null,()=>null);imageCache.set(key,pending);void pending.then(url=>{if(!url)imageCache.delete(key);});}
    setSrc(null);
    void pending.then(url=>{if(live)setSrc(url??false);});
    return()=>{live=false;};
  },[loader,jobId,plane]);
  return src;
}
function ResearchImage({jobId,plane,className,alt='',onFail}:{jobId:string;plane:string;className?:string;alt?:string;onFail:()=>void}){
  const src=useResearchImage(jobId,plane);
  useEffect(()=>{if(src===false)onFail();},[src]);
  return src?<img className={className} src={src} alt={alt} decoding="async" onError={onFail}/>:null;
}
function HistoryThumb({jobId}:{jobId:string}){const [failed,setFailed]=useState(false);return failed?<span aria-hidden="true" className="web-history-status-dot is-complete"/>:<span className="web-history-thumb-slot"><ResearchImage className="web-history-thumb" jobId={jobId} plane="difference" onFail={()=>setFailed(true)}/><span className="object-reticle" aria-hidden="true"/></span>;}
function ResearchThumb({jobId,className}:{jobId:string;className:string}){const [failed,setFailed]=useState(false);return failed?null:<ResearchImage className={className} jobId={jobId} plane="difference" onFail={()=>setFailed(true)}/>;}
const planeNames:Record<string,string>={science:'Science',template:'Reference',difference:'Difference'};
function ResearchTripletImage({jobId,plane}:{jobId:string;plane:string}){const [failed,setFailed]=useState(false);return <figure>{failed?<span className="feed-science-unavailable">Unavailable</span>:<span className="object-cutout"><ResearchImage jobId={jobId} plane={plane} alt={planeNames[plane]+' cutout'} onFail={()=>setFailed(true)}/><span className="object-reticle" aria-hidden="true"/></span>}<figcaption>{planeNames[plane]}</figcaption></figure>;}
function ResearchTriplet({jobId}:{jobId:string}){return <div className="object-triplet">{['science','template','difference'].map(plane=><ResearchTripletImage key={plane} jobId={jobId} plane={plane}/>)}</div>;}
function reportEpochs(evidence:WebResearchEvidence[]){
  const rows=evidence.find(e=>e.id.startsWith('epochs-')&&Array.isArray(e.data.epochs))?.data.epochs as Record<string,unknown>[]|undefined;
  return (rows??[]).filter(r=>typeof r.jd==='number'&&typeof r.magpsf==='number'&&typeof r.band==='string'&&['g','r','i'].includes(r.band)&&[true,'t','1',1].includes(r.isdiffpos as never)).map(r=>({jd:r.jd as number,band:r.band as string,mag:r.magpsf as number,error:typeof r.sigmapsf==='number'?r.sigmapsf:null}));
}

export type WebResearchPhase='QUEUED'|'RUNNING'|'COMPLETE'|'PARTIAL'|'FAILED'|'CANCELLED';
export type WebResearchStage='QUEUED'|'CANDIDATE_QUEUED'|'ACQUIRING_CANDIDATE'|'PREPARING_CANDIDATE'|'CHECKING_EVIDENCE'|'ASSESSING_EVIDENCE'|'FINISHED';
export type WebResearchJob={id:string;phase:WebResearchPhase;modelCalls:number;funding:'PLATFORM'|'BYOK';objectLabel?:string;stage?:WebResearchStage;checksCompleted?:number;maxModelCalls?:number;creditState?:'BYOK'|'NOT_CHARGED'|'CHARGED'|'REFUNDED';createdAt?:string;outcome?:string};
export type WebResearchFunding='PLATFORM'|'BYOK';
export type PendingResearchStart={key:string;funding:WebResearchFunding};
export type WebResearchState={balance:number;jobs:WebResearchJob[];byokAvailable:boolean;byokConfigured:boolean;platformReady?:boolean;personalReady?:boolean;recordedTestOnly?:boolean;temporaryModel?:boolean;platformUnavailableReason?:'NOT_CONFIGURED'|'TEMPORARY_LIMIT'};
export type WebResearchCheck={tool:string;purpose:string;status:'COMPLETE'|'UNAVAILABLE'|'INVALID'|'OUTSIDE_COVERAGE'|'INDETERMINATE';evidenceId:string|null;facts?:string[]};
export type WebResearchEvidence={id:string;sha256:string;availableAt:string;data:Record<string,unknown>};
export type WebResearchMeasurement={evidenceId:string;pointer:string;value:string|number|boolean|null;jsonType:'string'|'number'|'boolean'|'null';evidenceSha256:string};
export type WebResearchStandardMeasurement=WebResearchMeasurement&{label:string;unit:string|null};
export type WebResearchWatchObservationPlan={policyVersion:string;maxRevisitDays:number;revisitBy:string;observationType:string;observation:string;evidenceIds:string[];alternatives:Array<{hypothesis:string;expectedOutcome:string}>};
type WebResearchObservationTime={julianDate:number;calendarUtcFromJulianDate:string};
export type WebResearchTimeContext={frozenEvidenceAvailabilityCutoffUtc:string;observationCutoff:WebResearchObservationTime|null;triggerObservation:WebResearchObservationTime|null;observationSource:'VERIFIED_PACKET_PREFLIGHT'|'VERIFIED_PACKET_EVIDENCE'|'UNAVAILABLE'};
export type WebResearchDetail={job:WebResearchJob;report:{action:string|null;reason:string|null;rationale:string|null;limitation:string|null;revisitBy:string|null;flipCondition:string|null;evidenceIds:string[];measurements?:WebResearchMeasurement[];standardMeasurements?:WebResearchStandardMeasurement[];watchObservationPlan?:WebResearchWatchObservationPlan;catalogAssociation?:CatalogAssociation}|null;evidence:WebResearchEvidence[];cutoff?:string;timeContext?:WebResearchTimeContext;objectLabel?:string;checks?:WebResearchCheck[];publication?:'PUBLIC'|'PRIVATE_DRAFT';publicationId?:string;publicationReason?:'NO_CONSENT'|'VERIFICATION_FAILED'|'INCOMPLETE'|null};
export interface WebResearchPort{
  detail(jobId:string):Promise<WebResearchDetail>;
  publish?(jobId:string):Promise<void>;
  load(signal?:AbortSignal):Promise<WebResearchState>;
  start(requestKey:string,funding:WebResearchFunding):Promise<void>;
  connectKey(apiKey:string):Promise<void>;
  removeKey():Promise<void>;
  cancel(jobId:string):Promise<void>;
  image?(jobId:string,plane:string,signal?:AbortSignal):Promise<Blob>;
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
  return {canStart:true,note:''};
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
export function localTime(date:string){
  if(!Number.isFinite(Date.parse(date)))return date;
  try{return new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(new Date(date));}
  catch{return new Date(date).toLocaleString();}
}
const cutoffText=localTime;
export function relativeTime(date:string,now=Date.now()){
  const minutes=Math.max(0,Math.floor((now-Date.parse(date))/60000));
  if(minutes<1)return 'just now';
  if(minutes<60)return minutes+' min ago';
  if(minutes<1440)return Math.floor(minutes/60)+' h ago';
  const days=Math.floor(minutes/1440);
  return days<7?days+(days===1?' day ago':' days ago'):localTime(date);
}
export function ResearchJobDate({job,prefix=''}:{job:WebResearchJob;prefix?:string}){
  if(!job.createdAt||!Number.isFinite(Date.parse(job.createdAt)))return null;
  return <time className="web-research-job-date" dateTime={job.createdAt} title={cutoffText(job.createdAt)}>{prefix}{relativeTime(job.createdAt)}</time>;
}
const ownPublication=(items:readonly Publication[]|undefined,object:string|undefined)=>object?items?.find(p=>p.object===object):undefined;
export function ResearchFundingMethods({data,funding,locked,onChange,onOpenFundingSettings}:{data:WebResearchState|null;funding:WebResearchFunding;locked:boolean;onChange:(funding:WebResearchFunding)=>void;onOpenFundingSettings?:()=>void}){
  if(!data)return null;
  const configured=data.byokConfigured===true;
  const available=data.byokAvailable&&data.personalReady!==false;
  const personalState=!available?'Unavailable':configured?'Connected':'Not connected';
  const platformState=data.platformReady===false?'Unavailable':data.balance<1?'No credits':data.temporaryModel?'Temporary model':'Available';
  const platformUnavailable=platformState==='Unavailable';
  const personalUnavailable=personalState==='Unavailable';
  const platformWhy=data.platformUnavailableReason==='TEMPORARY_LIMIT'?'The shared model is busy or at its limit right now.':'Credit-funded research is not available right now.';
  if(funding==='BYOK'&&configured&&available)return <div className="web-funding-compact">
    <p>Uses your OpenAI API key, with no fallback to credits.</p>
    {!platformUnavailable&&data.balance>0?<button type="button" className="web-research-text-action" disabled={locked} onClick={()=>onChange('PLATFORM')}>Use credits instead ({data.balance} left)</button>:onOpenFundingSettings&&<button type="button" className="web-research-text-action" onClick={onOpenFundingSettings}>Funding settings</button>}
  </div>;
  if(funding==='PLATFORM'&&configured&&available&&!platformUnavailable&&data.balance>0)return <div className="web-funding-compact">
    <p>Uses 1 credit · {data.balance} left</p>
    <button type="button" className="web-research-text-action" disabled={locked} onClick={()=>onChange('BYOK')}>Use your API key instead</button>
  </div>;
  if(funding==='PLATFORM'&&!configured)return <div className="web-funding-compact">
    <p>{platformUnavailable?platformWhy:data.balance<1?'You have no credits left.':`Uses 1 credit · ${data.balance} left`}</p>
    {onOpenFundingSettings&&!personalUnavailable&&(data.balance<1?<button type="button" className="secondary-button" onClick={onOpenFundingSettings}>Connect an API key</button>:<button type="button" className="web-research-text-action" onClick={onOpenFundingSettings}>Use your own API key</button>)}
  </div>;
  return <fieldset className="web-research-funding" aria-label="Funding method">
    <legend>Funding method</legend>
    <div className="web-funding-options">
      <label className={'web-funding-option '+(funding==='PLATFORM'?'is-selected':'')}><input type="radio" name="research-funding" checked={funding==='PLATFORM'} onChange={()=>onChange('PLATFORM')} disabled={locked||platformUnavailable}/><span className="web-funding-copy"><strong>Credits</strong><small>{platformUnavailable?platformWhy:'1 credit per started investigation'}</small></span><span className="web-funding-state">{platformState}</span></label>
      <label className={'web-funding-option '+(funding==='BYOK'?'is-selected':'')}><input type="radio" name="research-funding" checked={funding==='BYOK'} onChange={()=>onChange('BYOK')} disabled={locked||personalUnavailable}/><span className="web-funding-copy"><strong>Personal OpenAI API</strong><small>{personalUnavailable?'Personal API research is not available right now.':'Pay OpenAI for usage; no credits used'}</small></span><span className="web-funding-state">{personalState}</span></label>
    </div>
    {funding==='BYOK'&&<div className="web-funding-settings-link">
      {configured&&available&&<p>Requests use your key, with no fallback to credits.</p>}
      {onOpenFundingSettings&&<button type="button" className="web-research-text-action" onClick={onOpenFundingSettings}>{!configured&&available?'Connect API key':'Funding settings'}</button>}
    </div>}
  </fieldset>;
}
export function ResearchHistory({jobs,loaded,refreshError,detailLoading,onOpenReport,publications}:{jobs:WebResearchJob[];loaded:boolean;refreshError:string;detailLoading:string|null;onOpenReport:(id:string)=>void;publications?:readonly Publication[]}){
  const finished=jobs.filter(job=>!active(job));
  const renderRows=(items:WebResearchJob[])=><ul>{items.map((job)=>{
    const outcome=job.outcome??ownPublication(publications,job.objectLabel)?.outcome;
    const hasReport=job.phase==='COMPLETE'||job.phase==='PARTIAL';
    return <li key={job.id} className={'web-history-row'+(hasReport&&job.objectLabel?' has-thumb':'')}>
      {hasReport&&job.objectLabel?<HistoryThumb jobId={job.id}/>:<span aria-hidden="true" className={'web-history-status-dot is-'+job.phase.toLowerCase()}/>}
      <div className="web-job-info"><div className="web-history-title"><strong>{job.objectLabel??labels[job.phase]}</strong>{outcome&&outcomes[outcome]&&<VerdictChip outcome={outcome}/>}</div><div className="web-history-meta">{!outcome&&<span className={'web-history-status is-'+job.phase.toLowerCase()}>{labels[job.phase]}</span>}<ResearchJobDate job={job}/>{job.phase!=='COMPLETE'&&<span>{fundingLabel(job)}</span>}</div>{job.funding==='BYOK'&&job.phase!=='PARTIAL'&&researchTerminalNotice(job)&&<span className="web-job-terminal-note">{researchTerminalNotice(job)}</span>}</div>
      <div className="web-history-action">{(job.phase==='COMPLETE'||job.phase==='PARTIAL')&&<button className="web-research-text-action" type="button" data-report-job={job.id} disabled={detailLoading===job.id} onClick={()=>onOpenReport(job.id)}>{detailLoading===job.id?'Loading report…':'View report'} <span aria-hidden="true">→</span></button>}</div>
    </li>;})}</ul>;
  return <section className="web-research-history" aria-label="Past investigations">
    <div className="web-history-heading"><h3>Past investigations</h3></div>
    {!loaded?<p role="status">{refreshError?'Research history unavailable.':'Loading research…'}</p>:finished.length?renderRows(finished):<p className="web-history-empty">Your first result will appear here.</p>}
  </section>;
}
const scalar=(value:unknown)=>value===null||value===undefined?'—':typeof value==='boolean'?(value?'Yes':'No'):typeof value==='number'||typeof value==='string'?String(value):'—';
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const measurementLabels:Record<string,string>={jd:'Observed',magpsf:'PSF mag',sigmapsf:'PSF mag uncertainty',isdiffpos:'Positive subtraction',snr_psf:'PSF S/N',centroid_offset_px:'Centroid offset (px)',fwhm_px:'FWHM (px)',psf_fit_chi2:'PSF fit χ²'};
const sentence=(text:string)=>{const s=text.replaceAll('_',' ').replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase();return s.charAt(0).toUpperCase()+s.slice(1);};
const labelField=(key:string)=>measurementLabels[key]??sentence(key);
const jdText=(jd:unknown)=>typeof jd==='number'&&jd>2400000&&jd<2600000?new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short',timeZone:'UTC'}).format(new Date((jd-2440587.5)*86400000))+' UTC':scalar(jd);
const cell=(key:string,value:unknown)=>key==='jd'?jdText(value):scalar(value);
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
  return fields.length?<dl className="web-report-fields">{fields.map(([k,v])=><div key={k}><dt>{labelField(k)}</dt><dd>{cell(k,v)}</dd></div>)}</dl>:null;
}
function PacketAssessment({data}:{data:Record<string,unknown>}){
  if(!record(data.packetAssessment))return null;
  const assessment=data.packetAssessment;
  const claims=Array.isArray(assessment.claims)?assessment.claims.filter(record):[];
  return <div className="web-packet-assessment"><h5>Automated image checks</h5>
    {typeof assessment.scope==='string'&&<p>{assessment.scope}</p>}
    {claims.length===0?<p>No automated image check produced a qualifying finding.</p>:claims.map((claim,i)=><div key={i} className="web-report-explanation">
      <h5>{typeof claim.claimCode==='string'?sentence(claim.claimCode):'Image finding'}</h5>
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
    if(cols.length)return <div tabIndex={0} aria-label="Evidence measurements, scroll horizontally if needed" className="web-evidence-table-wrap"><table className="web-evidence-table"><caption>{rows.length} selected {rows.length===1?'observation':'observations'}</caption><thead><tr>{cols.map(c=><th scope="col" key={c}>{labelField(c)}</th>)}</tr></thead><tbody>{rows.map((row,i)=><tr key={i}>{cols.map(c=><td key={c}>{cell(c,row[c])}</td>)}</tr>)}</tbody></table></div>;
  }
  if(record(e.data.fit))return <>{record(e.data.fit.parameters)&&<><h5>Fit parameters</h5><ScalarFields data={e.data.fit.parameters}/></>}{record(e.data.fit.fit_quality)&&<><h5>Fit quality</h5><ScalarFields data={e.data.fit.fit_quality}/></>}{Array.isArray(e.data.fit.limitations)&&e.data.fit.limitations.filter(x=>typeof x==='string').length>0&&<p>{e.data.fit.limitations.filter(x=>typeof x==='string').join(' ')}</p>}</>;
  if(record(e.data.summary))return <ScalarFields data={e.data.summary}/>;
  if(Array.isArray(e.data.records))return <p>{e.data.records.length} time-bounded archive records. Full records are under Provenance.</p>;
  return null;
}
export function ResearchReport({detail,onClose,onPublish,publishing=false,publication}:{detail:WebResearchDetail;onClose:()=>void;onPublish?:()=>void;publishing?:boolean;publication?:Publication}){
  const report=detail.report;
  const back=<button type="button" className="web-research-back" onClick={onClose}><span aria-hidden="true">←</span> Back to research</button>;
  if(!report)return <section className="web-private-report" aria-label="Research report">{back}<div className="web-report-heading"><h3>{detail.objectLabel??'Research report'}</h3></div><p>A verified report is not available for this investigation.</p></section>;
  const result=report.action??report.reason;
  const partial=detail.job.phase==='PARTIAL';
  const matchingPublication=detail.publicationId&&publication?.id!==detail.publicationId?undefined:publication;
  const feedId=detail.publicationId??matchingPublication?.id;
  const feedPath=feedId&&detail.publication==='PUBLIC'?publicPublicationPath(feedId):null;
  const openChecks=(detail.checks??[]).filter(c=>c.status!=='COMPLETE'||!c.evidenceId).length;
  return <section className="web-private-report" aria-label="Research report">
    {back}
    <div className="web-report-heading"><h3>{detail.objectLabel??'Astronomical investigation'}</h3>{partial?<span className="verdict-chip verdict-muted">Partial result</span>:result&&outcomes[result]?<VerdictChip outcome={result}/>:null}</div>
    {detail.timeContext?.triggerObservation&&<p className="web-report-meta">Trigger observation (JD calendar): <time dateTime={detail.timeContext.triggerObservation.calendarUtcFromJulianDate}>{detail.timeContext.triggerObservation.calendarUtcFromJulianDate.slice(0,10)}</time></p>}
    <p className="web-report-status">{partial?'Private. The investigation ended before a final conclusion.':detail.publication==='PUBLIC'?'Published to the Feed under your profile.':'Private. Not on the Feed.'} AI assessment, not a confirmed discovery.{feedPath&&<> <a href={feedPath} onClick={event=>navigateInApp(feedPath,event)}>View on Feed →</a></>}</p>
    {!partial&&detail.publication==='PRIVATE_DRAFT'&&detail.publicationReason==='NO_CONSENT'&&<div className="web-research-retry"><p>This report was created before automatic publishing. You can publish its scientific summary to the Feed under your public profile, at no additional cost.</p>{onPublish&&<button type="button" className="primary-button" disabled={publishing} onClick={onPublish}>{publishing?'Publishing…':'Publish report'}</button>}</div>}
    {!partial&&detail.publication==='PRIVATE_DRAFT'&&detail.publicationReason==='VERIFICATION_FAILED'&&<p className="web-research-error" role="status">This report did not pass the automatic checks required for publishing, so it stays private. The report itself is kept.</p>}
    <div className="web-report-visuals"><ResearchTriplet jobId={detail.job.id}/><LightCurve epochs={Array.isArray(matchingPublication?.epochs)&&matchingPublication.epochs.length?matchingPublication.epochs:reportEpochs(detail.evidence)}/></div>
    <div className="web-report-result">
      {!result&&!partial&&<p className="web-report-summary">Result unavailable.</p>}
      {!partial&&result&&summaryLabels[result]&&<p className="web-report-summary">{summaryLabels[result]}</p>}
      {!partial&&result==='FOLLOW_UP_CANDIDATE'&&<div className="web-report-explanation"><h4>{catalogAssociationLabel(report.catalogAssociation)}</h4><p>{catalogAssociationDescription(report.catalogAssociation)}</p></div>}
      {partial&&<p>The investigation ended without a verified classification or follow-up recommendation.{result&&outcomes[result]?<> Reason: {outcomes[result]}.</>:null}</p>}
      {report.rationale&&<div className="web-report-explanation"><h4>Why the agent thinks so</h4><p>{report.rationale}</p></div>}
      {!report.rationale&&partial&&<p>No model interpretation was recorded. See the checks below.</p>}
      {(report.flipCondition||report.limitation)&&<div className="web-report-aside">
        {report.flipCondition&&<div><h4>What would change this</h4><p>{report.flipCondition}</p></div>}
        {report.limitation&&<div><h4>Limitations</h4><p>{report.limitation}</p></div>}
      </div>}
      {report.revisitBy&&<p className="web-report-revisit">Look again by {cutoffText(report.revisitBy)}</p>}
      {report.watchObservationPlan&&<details className="web-evidence-provenance"><summary>Suggested next observation (experimental)</summary>
        <p>{report.watchObservationPlan.observation}</p>
        <dl className="web-report-fields">{report.watchObservationPlan.alternatives.map(alt=><div key={alt.hypothesis}><dt>{alt.hypothesis}</dt><dd>{alt.expectedOutcome}</dd></div>)}</dl>
        <p className="web-report-note">Suggestion only. No observation is scheduled.</p>
      </details>}
    </div>
    {detail.checks&&<div className="web-report-checks">{detail.checks.length===0?<p>No completed scientific check was recorded.</p>:<ul className="object-check-chips" aria-label="Scientific checks">{detail.checks.map((check,i)=>{
      const done=check.status==='COMPLETE'&&!!check.evidenceId;
      const why=check.status==='COMPLETE'&&!check.evidenceId?'No verified summary':dispositions[check.status];
      return <li key={i} className={'object-check-chip '+(done?'check-complete':'check-unavailable')} title={why}><span aria-hidden="true">{done?'✓':'–'}</span>{checkLabel(check.tool,check.purpose)}<span className="sr-only">: {why}</span></li>;
    })}</ul>}
    {openChecks>0&&<p className="web-report-note">{openChecks} {openChecks===1?'check':'checks'} without a result. They don't rule anything out.</p>}</div>}
    <details className="web-report-technical"><summary>Technical details <small>{detail.evidence.length} verified evidence {detail.evidence.length===1?'summary':'summaries'}</small></summary>
    {detail.timeContext?<dl className="web-report-fields">
      {detail.timeContext.triggerObservation&&<div><dt>Trigger observation JD</dt><dd>{detail.timeContext.triggerObservation.julianDate}</dd></div>}
      <div><dt>Observation cutoff (JD calendar)</dt><dd>{detail.timeContext.observationCutoff?<>{detail.timeContext.observationCutoff.julianDate} · {detail.timeContext.observationCutoff.calendarUtcFromJulianDate}</>:'Unavailable'}</dd></div>
      <div><dt>Frozen evidence availability cutoff (UTC)</dt><dd>{detail.timeContext.frozenEvidenceAvailabilityCutoffUtc}</dd></div>
      <div><dt>Research usage</dt><dd>{spendLabel(detail.job)}</dd></div>
    </dl>:detail.cutoff&&<p className="web-report-meta">Assessment started {cutoffText(detail.cutoff)} · {spendLabel(detail.job)}</p>}
    {!!report.standardMeasurements?.length&&<details className="web-evidence-provenance"><summary>Standard measurements <small>{report.standardMeasurements.length}</small></summary>
      <dl className="web-report-fields">{report.standardMeasurements.map(m=><div key={JSON.stringify([m.evidenceId,m.pointer])}><dt title={m.evidenceId+': '+m.pointer}>{m.label}</dt><dd>{String(m.value)}{m.unit?' '+m.unit:''}</dd></div>)}</dl>
    </details>}
    {!!report.measurements?.length&&<details className="web-evidence-provenance"><summary>Referenced evidence values (agent-selected) <small>{report.measurements.length}</small></summary>
      <dl className="web-report-fields">{report.measurements.map(m=><div key={JSON.stringify([m.evidenceId,m.pointer])}><dt><code>{m.pointer||'/'}</code></dt><dd><code>{JSON.stringify(m.value)}</code><small> · {m.evidenceId}</small></dd></div>)}</dl>
    </details>}
    {detail.evidence.length===0&&<p>No verified evidence summary is available.</p>}
    {detail.evidence.map((e,i)=><article id={'research-evidence-'+i} key={e.id} tabIndex={-1} className="web-evidence-card">
      <div className="web-evidence-heading"><h4>{evidenceTitle(e)}</h4><span>{report.evidenceIds.includes(e.id)?'Cited in report':'Collected evidence'}</span></div>
      {typeof e.data.scope==='string'&&<p>{e.data.scope}</p>}
      {typeof e.data.conclusion==='string'&&<p><strong>Result:</strong> {sentence(e.data.conclusion)}</p>}
      <EvidenceMeasurements evidence={e}/>
      <PacketAssessment data={e.data}/>
      <details className="web-evidence-provenance"><summary>Provenance</summary>
        <dl className="web-report-fields"><div><dt>Evidence available</dt><dd>{cutoffText(e.availableAt)}</dd></div>{record(e.data.packetAssessment)&&typeof e.data.packetAssessment.policyVersion==='string'&&<div><dt>Policy version</dt><dd><code>{e.data.packetAssessment.policyVersion}</code></dd></div>}<div><dt>Source pointer</dt><dd><code>{scalar(e.data.pointer)}</code></dd></div><div><dt>Summary SHA-256</dt><dd><code>{e.sha256}</code></dd></div>{typeof e.data.sourceSha256==='string'&&<div><dt>Source artifact SHA-256</dt><dd><code>{e.data.sourceSha256}</code></dd></div>}<div><dt>Evidence ID</dt><dd><code>{e.id}</code></dd></div></dl>
        <p className="web-raw-label">Raw evidence data</p><pre>{JSON.stringify(e.data,null,2)}</pre>
      </details>
    </article>)}
    </details>
  </section>
}
function ResultReveal({job,publication,fresh,onOpen,onDismiss}:{job:WebResearchJob;publication?:Publication;fresh:boolean;onOpen:()=>void;onDismiss:()=>void}){
  const result=job.outcome??publication?.outcome??null;
  const partial=job.phase==='PARTIAL';
  const highlight=result==='FOLLOW_UP_CANDIDATE'||result==='WATCH';
  const feedPath=publication?publicPublicationPath(publication.id):null;
  return <section className={'web-result-reveal'+(highlight?' is-highlight':'')+(fresh?' is-fresh':'')} aria-label="Latest result" aria-live="polite">
    <ResearchThumb jobId={job.id} className="web-reveal-thumb"/>
    <div className="web-reveal-copy">
      <p className="web-research-kicker">{fresh?'Investigation finished':'Latest result'} · <ResearchJobDate job={job}/></p>
      <div className="web-reveal-title"><h3>{job.objectLabel??'Investigation'}</h3>{partial?<span className="verdict-chip verdict-muted">Partial result</span>:result&&outcomes[result]?<VerdictChip outcome={result}/>:null}</div>
      <p>{partial?'It ended before a final conclusion. The report shows what was found.':result&&summaryLabels[result]?summaryLabels[result]:'The report is ready.'}</p>
      <div className="web-research-actions"><button type="button" className="primary-button" onClick={onOpen}>View report</button>{feedPath&&<a className="secondary-button" href={feedPath} onClick={event=>navigateInApp(feedPath,event)}>See it on the Feed</a>}</div>
    </div>
    <button type="button" className="web-reveal-dismiss" onClick={onDismiss} aria-label="Dismiss latest result">×</button>
  </section>;
}
function liveFinding(check:WebResearchCheck){
  const fact=check.facts?.find(f=>factLabels[f]&&f!=='TRIGGER_TRIPLET_PRESENT');
  return fact?factLabels[fact]!:check.status==='COMPLETE'?'Checked.':dispositions[check.status];
}
function LiveCase({job,checks}:{job:WebResearchJob;checks:WebResearchCheck[]}){
  return <>
    {job.objectLabel&&<div className="web-live-object">{(['science','template','difference'] as const).map(plane=><LiveImage key={plane} jobId={job.id} plane={plane}/>)}</div>}
    {checks.length>0&&<ol className="web-live-findings" aria-label="Findings so far">{checks.map((check,i)=><li key={i} className={check.status==='COMPLETE'?'is-done':'is-open'}><span className="web-check-icon" aria-hidden="true">{check.status==='COMPLETE'?'✓':'–'}</span><span><strong>{checkLabel(check.tool,check.purpose)}</strong><br/><small>{liveFinding(check)}</small></span></li>)}</ol>}
  </>;
}
function LiveImage({jobId,plane}:{jobId:string;plane:string}){
  const [failed,setFailed]=useState(false);
  if(failed)return null;
  return <figure><ResearchImage jobId={jobId} plane={plane} alt={plane+' image'} onFail={()=>setFailed(true)}/><figcaption>{plane==='template'?'Reference':plane==='science'?'Science':'Difference'}</figcaption></figure>;
}
export function WebResearchWorkspace({port,ownerScope,author,onOpenFundingSettings,fundingRevision,onStateChange}:{port:WebResearchPort;ownerScope?:string;author?:string;onOpenFundingSettings?:()=>void;fundingRevision?:number;onStateChange?:(state:WebResearchState)=>void}){
  const own=useWebPublications(author,{active:!!author,poll:false});
  const imageLoader=useMemo<ResearchImageLoader|undefined>(()=>port.image?(jobId,plane,signal)=>port.image!(jobId,plane,signal):undefined,[port]);
  const [reveal,setReveal]=useState<{job:WebResearchJob;fresh:boolean}|null>(null);
  const [liveChecks,setLiveChecks]=useState<WebResearchCheck[]>([]);
  const seenActive=useRef(new Set<string>());
  const [dismissed,setDismissed]=useState<string|null>(null);
  const [data,setData]=useState<WebResearchState|null>(null);
  const [error,setError]=useState('');
  const [refreshError,setRefreshError]=useState('');
  const [busy,setBusy]=useState(false);
  const [detail,setDetail]=useState<WebResearchDetail|null>(null);
  const [detailLoading,setDetailLoading]=useState<string|null>(null);
  const [pendingStart,setPendingStart]=useState<PendingResearchStart|null>(()=>readPendingResearchStart(ownerScope));
  const pendingKey=useRef<PendingResearchStart|null>(pendingStart);
  const [funding,setFunding]=useState<WebResearchFunding>(pendingStart?.funding??'PLATFORM');
  const [awaitingState,setAwaitingState]=useState(false);
  const fundingTouched=useRef(!!pendingStart);
  const chooseFunding=(next:WebResearchFunding)=>{fundingTouched.current=true;setFunding(next);};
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
      if(mounted.current&&generation===requestGeneration.current&&!signal?.aborted){
        latestState.current=value;
        if(!fundingTouched.current)setFunding(current=>{
          const personal=value.byokConfigured&&value.byokAvailable&&value.personalReady!==false;
          const credits=value.platformReady!==false&&value.balance>0;
          if(current==='PLATFORM'&&!credits&&personal)return 'BYOK';
          if(current==='BYOK'&&!personal&&credits)return 'PLATFORM';
          return current;
        });
        setData(value);setRefreshError('');setAwaitingState(false);onStateChangeRef.current?.(value);
      }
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
  const latest=data?.jobs.find(job=>!active(job));
  const activeForLive=data?.jobs.find(active);
  useEffect(()=>{
    for(const job of data?.jobs??[])if(active(job))seenActive.current.add(job.id);
    if(!latest||(latest.phase!=='COMPLETE'&&latest.phase!=='PARTIAL')||latest.id===dismissed||reveal?.job.id===latest.id)return;
    const fresh=seenActive.current.has(latest.id);
    if(!fresh&&(!latest.createdAt||Date.now()-Date.parse(latest.createdAt)>86400000))return;
    setReveal({job:latest,fresh});
  },[data,latest,dismissed,reveal]);
  useEffect(()=>{
    if(!activeForLive){setLiveChecks([]);return;}
    let cancelled=false;
    port.detail(activeForLive.id).then(value=>{if(!cancelled&&mounted.current)setLiveChecks(value.checks??[]);}).catch(()=>{});
    return()=>{cancelled=true;};
  },[activeForLive?.id,activeForLive?.checksCompleted,activeForLive?.stage,port]);
  const launch=researchLaunchPresentation(data,funding,refreshError,awaitingState,busy,pendingStart);
  const {fresh}=launch;
  const activeJob=data?.jobs.find(active);
  const history=data?.jobs.filter(job=>!active(job))??[];
  const cancellation=activeJob&&cancelId===activeJob.id;
  const confirmedCancel=()=>{if(!activeJob||!cancellation||!fresh)return;const id=activeJob.id;setCancelId(null);void mutate(()=>port.cancel(id));};
  if(detail)return <ResearchImageContext.Provider value={imageLoader}><section className="web-research-workspace" aria-label="Cloud research">
    {error&&<p className="web-research-error" role="alert">{error}</p>}
    <div className="web-report-focus" ref={reportRef} tabIndex={-1}><ResearchReport detail={detail} onClose={closeReport} publishing={busy} publication={detail.publicationId?own.items.find(p=>p.id===detail.publicationId):ownPublication(own.items,detail.objectLabel)} onPublish={port.publish?()=>{const id=detail.job.id;void mutate(async()=>{await port.publish!(id);await openReport(id);});}:undefined}/></div>
  </section></ResearchImageContext.Provider>;
  const hasPreviousInvestigation=!!data?.jobs.length;
  const recoveringStart=!!pendingStart&&!busy;
  const showReveal=reveal&&reveal.job.id!==dismissed&&latest?.id===reveal.job.id;
  return <ResearchImageContext.Provider value={imageLoader}><section className="web-research-workspace" aria-label="Cloud research">
    <header className="web-research-header">
      <div><h2>Research</h2><p>{data?.recordedTestOnly?'Recorded test candidate.':'Your agent picks a fresh sky alert, checks it and posts what it finds to the Feed.'}</p></div>
    </header>
    {showReveal&&!activeJob&&<ResultReveal job={reveal.job} fresh={reveal.fresh} publication={ownPublication(own.items,reveal.job.objectLabel)} onOpen={()=>void openReport(reveal.job.id)} onDismiss={()=>setDismissed(reveal.job.id)}/>}
    {activeJob&&<section className="web-current-research" aria-label="Current investigation">
      <div className="web-current-research-heading"><h3>{activeJob.objectLabel??'Finding a candidate…'}</h3></div>
      <ResearchStageStepper job={activeJob}/>
      <p className="web-current-stage">{activeJob.stage&&activeJob.stage!=='FINISHED'?stages[activeJob.stage]:activeJob.phase==='QUEUED'?'Waiting to start':'Investigating'}<span className="web-thinking" aria-hidden="true"><i/><i/><i/></span></p>
      <LiveCase job={activeJob} checks={liveChecks}/>
      {cancellation?<div role="group" aria-label="Confirm cancellation" className="web-current-cancel"><p><strong>Stop this investigation?</strong> {researchCancellationNotice(activeJob)}</p>{!fresh&&<p role="status">Refresh investigation status before stopping.</p>}<div className="web-research-actions"><button type="button" className="secondary-button" disabled={busy||!fresh} onClick={confirmedCancel}>Stop investigation</button><button type="button" className="secondary-button" onClick={()=>setCancelId(null)}>Keep running</button></div></div>:<div className="web-current-foot"><p className="web-current-note">You can close this tab. The result will be waiting here.</p><button className="web-research-text-action web-cancel-action" disabled={busy} type="button" onClick={()=>setCancelId(activeJob.id)}>Cancel</button></div>}
    </section>}
    {!data&&!refreshError&&<div className="web-research-loading" aria-busy="true"><p role="status"><span className="web-research-loading-indicator" aria-hidden="true"/>Loading research…</p></div>}
    {!activeJob&&(data||pendingStart)&&<section className="web-new-investigation" aria-labelledby="web-new-investigation-title">
      <div className="web-new-investigation-heading"><h3 id="web-new-investigation-title">{recoveringStart?'Confirm previous start request':!data?'Updating investigation…':hasPreviousInvestigation?'Start a new investigation':'Start your first investigation'}</h3></div>
      {data&&!activeJob&&!recoveringStart&&<ResearchFundingMethods data={data} funding={funding} locked={busy||!!pendingStart} onChange={chooseFunding} onOpenFundingSettings={onOpenFundingSettings}/>}
      <div className="web-research-start-row"><button className="primary-button" type="button" aria-describedby="web-research-start-status" disabled={launch.disabled} onClick={start}>{busy?'Working…':pendingStart?'Retry same start request':'Start investigation'}</button><p id="web-research-start-status" className="web-research-note" role="status">{launch.note||null}</p></div>
    </section>}
    {refreshError&&<div className="web-refresh-line"><p className="web-research-error" role="alert">{data?'Could not refresh live status. Showing the last successful check. New starts are disabled until status is refreshed. ':''}{refreshError}</p><button className="web-research-text-action" type="button" disabled={busy} onClick={()=>void refresh()}>Try again <span aria-hidden="true">↻</span></button></div>}
    {error&&<p className="web-research-error" role="alert">{error}</p>}
    {pendingStart&&!busy&&<div className="web-research-retry"><p>The previous start request has not been confirmed. Retrying uses the same request and funding method, so it cannot create a second charge for that request. If it was not accepted previously, the normal cost applies.</p>
      {forgetRetry?<><p>Forgetting this retry does not cancel any accepted investigation. A new start may incur a separate charge.</p><div className="web-research-actions"><button type="button" className="secondary-button" onClick={()=>{updatePending(null);setForgetRetry(false);setAwaitingState(true);void refresh();}}>Forget retry</button><button type="button" className="secondary-button" onClick={()=>setForgetRetry(false)}>Keep retry</button></div></>:<button type="button" className="secondary-button" onClick={()=>setForgetRetry(true)}>Use a new request instead</button>}
    </div>}
    {data&&<ResearchHistory jobs={history} loaded refreshError={refreshError} detailLoading={detailLoading} onOpenReport={id=>void openReport(id)} publications={own.items}/>}
  </section></ResearchImageContext.Provider>
}
