import type { WebResearchDetail, WebResearchFunding, WebResearchJob, WebResearchMeasurement, WebResearchPhase, WebResearchStandardMeasurement, WebResearchState } from '../../web-frontend/src/WebResearchWorkspace';
import { researchStartRejection } from '../../web-frontend/src/lib/research-start';
import { parseCatalogAssociation } from '../../web-frontend/src/lib/catalog-association';
import { CloudResponseError } from './cloud-response';
import { managedFetch } from './managed-auth';
import { isRecord, requireCanonicalUuid, requireNonNegativeInteger, requireRecord, requireString } from './cloud-validation';
import type { CloudTransport } from './cloud-transport';
// @ts-ignore Runtime-neutral RFC 6901 resolution shared with the controller.
import { MEASUREMENT_REFERENCE_LIMIT, MEASUREMENT_POINTER_LIMIT, resolveMeasurementPointer } from '../runner-js/measurement-reference.mjs';
// @ts-ignore Runtime-neutral standard measurement projection bound.
import { STANDARD_MEASUREMENT_LIMIT } from '../runner-js/standard-measurements.mjs';
// @ts-ignore Runtime-neutral experimental WATCH observation plan validation.
import { projectWatchObservationPlan } from '../runner-js/watch-observation-plan.mjs';
// @ts-ignore Runtime-neutral calendar conversion and temporal projection.
import { validateProjectedResearchTimeContext } from '../runner-js/research-time-context.mjs';

const OUTCOMES=['LIKELY_ARTIFACT','KNOWN_OBJECT','WATCH','FOLLOW_UP_CANDIDATE','INSUFFICIENT_EVIDENCE','BUDGET_EXHAUSTED','MODEL_BUDGET_EXHAUSTED'];
const LIVE_FACTS=['TERMINAL_ARTIFACT','EXPLANATORY_ASSOCIATION','POSITIVE_SIGNAL','TRIGGER_TRIPLET_PRESENT','MOTION_STATIONARY_RELIABLE','SSO_NO_ELIGIBLE_MATCH'];
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
export class CloudResearchClient {
  constructor(private readonly transport: Pick<CloudTransport, 'read' | 'mutate'>) {}
  async loadWebResearch(signal?:AbortSignal):Promise<WebResearchState>{
    const body=requireRecord(await this.transport.read('/api/v1/me/web-research',signal),'Research response is invalid.');
    if(!Array.isArray(body.jobs)||body.jobs.length>50)throw new Error('Research history is invalid.');
    const phases=new Set<WebResearchPhase>(['QUEUED','RUNNING','COMPLETE','PARTIAL','FAILED','CANCELLED']);
    const jobs=body.jobs.map((item:unknown):WebResearchJob=>{
      const row=requireRecord(item,'Research job is invalid.');
      if(!phases.has(row.phase as WebResearchPhase)||(row.funding!=='PLATFORM'&&row.funding!=='BYOK'))throw new Error('Research status is invalid.');
      const stages=['QUEUED','CANDIDATE_QUEUED','ACQUIRING_CANDIDATE','PREPARING_CANDIDATE','CHECKING_EVIDENCE','ASSESSING_EVIDENCE','FINISHED'];
      const creditStates=['BYOK','NOT_CHARGED','CHARGED','REFUNDED'];
      if(row.stage!==undefined&&(typeof row.stage!=='string'||!stages.includes(row.stage)))throw new Error('Research stage is invalid.');
      if(row.creditState!==undefined&&(typeof row.creditState!=='string'||!creditStates.includes(row.creditState)))throw new Error('Research funding state is invalid.');
      const maxModelCalls=row.maxModelCalls===null||row.maxModelCalls===undefined?null:requireNonNegativeInteger(row.maxModelCalls,'Model call limit is invalid.');
      const modelCalls=requireNonNegativeInteger(row.modelCalls,'Model call count is invalid.');
      if(maxModelCalls!==null&&(maxModelCalls<1||maxModelCalls>32||modelCalls>maxModelCalls))throw new Error('Research budget is invalid.');
      const checksCompleted=row.checksCompleted===undefined?undefined:requireNonNegativeInteger(row.checksCompleted,'Completed checks are invalid.');
      if(checksCompleted!==undefined&&checksCompleted>32)throw new Error('Research check count is invalid.');
      const createdAt=row.createdAt;
      if(createdAt!==undefined&&(typeof createdAt!=='string'||!UTC_TIMESTAMP.test(createdAt)||!Number.isFinite(Date.parse(createdAt))||new Date(createdAt).toISOString()!==createdAt))throw new Error('Research creation date is invalid.');
      return {id:requireCanonicalUuid(row.id,'Research identifier is invalid.'),phase:row.phase as WebResearchPhase,modelCalls,funding:row.funding,
        ...(typeof row.objectLabel==='string'?{objectLabel:row.objectLabel.slice(0,100)}:{}),
        ...(row.stage!==undefined?{stage:row.stage as WebResearchJob['stage']}:{}),
        ...(row.creditState!==undefined?{creditState:row.creditState as WebResearchJob['creditState']}:{}),
        ...(checksCompleted!==undefined?{checksCompleted}:{}),...(maxModelCalls!==null?{maxModelCalls}:{}),...(createdAt!==undefined?{createdAt}:{}),
        ...(typeof row.outcome==='string'&&OUTCOMES.includes(row.outcome)?{outcome:row.outcome}:{})};
    });
    return {balance:requireNonNegativeInteger(body.balance,'Credit balance is invalid.'),jobs,byokAvailable:body.byokAvailable===true,byokConfigured:body.byokConfigured===true,...(typeof body.platformReady==='boolean'?{platformReady:body.platformReady}:{}),...(body.platformUnavailableReason==='NOT_CONFIGURED'||body.platformUnavailableReason==='TEMPORARY_LIMIT'?{platformUnavailableReason:body.platformUnavailableReason}:{}),...(typeof body.personalReady==='boolean'?{personalReady:body.personalReady}:{}),...(body.recordedTestOnly===true?{recordedTestOnly:true}:{}),...(body.temporaryModel===true?{temporaryModel:true}:{})};
  }

  async loadWebResearchDetail(jobId:string):Promise<WebResearchDetail>{
    requireCanonicalUuid(jobId,'Research identifier is invalid.');
    const body=requireRecord(await this.transport.read('/api/v1/me/web-research/'+jobId),'Research report is invalid.');
    const job=requireRecord(body.job,'Research job is invalid.');
    if(job.id!==jobId||!Array.isArray(body.evidence)||body.evidence.length>32)throw new Error('Research report is invalid.');
    if(body.report!==null&&!isRecord(body.report))throw new Error('Research report is invalid.');
    const phases=new Set<WebResearchPhase>(['QUEUED','RUNNING','COMPLETE','PARTIAL','FAILED','CANCELLED']);
    if(!phases.has(job.phase as WebResearchPhase)||(job.funding!=='PLATFORM'&&job.funding!=='BYOK'))throw new Error('Research status is invalid.');
    const evidence=body.evidence.map((item:unknown)=>{
      const e=requireRecord(item,'Research evidence is invalid.');
      if(typeof e.sha256!=='string'||!/^[a-f0-9]{64}$/u.test(e.sha256)||typeof e.availableAt!=='string'||!Number.isFinite(Date.parse(e.availableAt))||!isRecord(e.data))throw new Error('Research evidence is invalid.');
      return {id:requireString(e.id,'Evidence identifier is invalid.'),sha256:e.sha256,availableAt:e.availableAt,data:e.data};
    });
    const report=body.report===null?null:(()=>{
      const r=requireRecord(body.report,'Research report is invalid.');
      // Controller report text is bounded at 1,500 characters. The general
      // 256-character string parser is for short identifiers and labels.
      const field=(key:string)=>{
        const value=r[key];
        if(value===null)return null;
        if(typeof value!=='string'||!value.trim()||value.length>1500)throw new Error('Research report field is invalid.');
        return value;
      };
      if(!Array.isArray(r.evidenceIds)||r.evidenceIds.some((id:unknown)=>typeof id!=='string'||!evidence.some(e=>e.id===id)))throw new Error('Research report references invalid evidence.');
      const cited=r.evidenceIds as string[];
      function parseMeasurements<T extends WebResearchMeasurement>(items:unknown,limit:number,decorate:(item:Record<string,unknown>,base:WebResearchMeasurement)=>T):T[]|undefined{
       if(items===undefined)return undefined;
       try{
        if(!Array.isArray(items)||items.length>limit)throw new Error('Research measurements are invalid.');
        const seen=new Set<string>();
        return items.map((item:unknown):T=>{
          const m=requireRecord(item,'Research measurement is invalid.');
          const e=evidence.find(e=>e.id===m.evidenceId&&cited.includes(e.id));
          const value=m.value,jsonType=value===null?'null':typeof value;
          if(!e||m.evidenceSha256!==e.sha256||typeof m.pointer!=='string'||m.pointer.length>MEASUREMENT_POINTER_LIMIT||!(value===null||typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value))||m.jsonType!==jsonType)throw new Error('Research measurement is invalid.');
          const key=JSON.stringify([e.id,m.pointer]);
          if(seen.has(key)||!Object.is(resolveMeasurementPointer(e.data,m.pointer),value))throw new Error('Research measurement is invalid.');
          seen.add(key);
          return decorate(m,{evidenceId:e.id,pointer:m.pointer,value,jsonType:jsonType as WebResearchMeasurement['jsonType'],evidenceSha256:e.sha256});
        });
       }catch{
        // Supplementary display data must never hide the original verified report.
        return undefined;
       }
      }
      const measurements=parseMeasurements(r.measurements,MEASUREMENT_REFERENCE_LIMIT,(_item,base)=>base);
      const standardMeasurements=parseMeasurements<WebResearchStandardMeasurement>(r.standardMeasurements,STANDARD_MEASUREMENT_LIMIT,(item,base)=>{
        if(typeof item.label!=='string'||!item.label.trim()||item.label.length>100||!(item.unit===null||typeof item.unit==='string'&&item.unit.length<=32)||base.value===null)throw new Error('Research measurement is invalid.');
        return {...base,label:item.label,unit:item.unit};
      });
      const watchObservationPlan=projectWatchObservationPlan({phase:job.phase,cutoff:body.cutoff,report:r,evidence:evidence.map(item=>({id:item.id,status:'COMPLETE'}))});
      const association=job.phase==='COMPLETE'&&r.action==='FOLLOW_UP_CANDIDATE'?parseCatalogAssociation(r.catalogAssociation):undefined;
      const supportedNegative=Array.isArray(body.checks)&&body.checks.some(c=>isRecord(c)&&c.tool==='solar_system'&&c.purpose==='known_match'&&c.status==='COMPLETE'&&typeof c.evidenceId==='string'&&cited.includes(c.evidenceId)&&Array.isArray(c.facts)&&c.facts.includes('SSO_NO_ELIGIBLE_MATCH'));
      const catalogAssociation=association?.assessment==='QUALIFIED_NO_MATCH'&&!supportedNegative?undefined:association;
      return {action:field('action'),reason:field('reason'),rationale:field('rationale'),limitation:field('limitation'),revisitBy:field('revisitBy'),flipCondition:field('flipCondition'),evidenceIds:cited,...(catalogAssociation?{catalogAssociation}:{}),...(measurements?.length?{measurements}:{}),...(standardMeasurements?.length?{standardMeasurements}:{}),...(watchObservationPlan?{watchObservationPlan}:{})};
    })();
    const checks=body.checks===undefined?undefined:(()=>{
      if(!Array.isArray(body.checks)||body.checks.length>32)throw new Error('Research checks are invalid.');
      const statuses=['COMPLETE','UNAVAILABLE','INVALID','OUTSIDE_COVERAGE','INDETERMINATE'];
      return body.checks.map((item:unknown)=>{
        const check=requireRecord(item,'Research check is invalid.');
        if(typeof check.status!=='string'||!statuses.includes(check.status)||typeof check.tool!=='string'||typeof check.purpose!=='string'||(check.evidenceId!==null&&(typeof check.evidenceId!=='string'||!evidence.some(e=>e.id===check.evidenceId)))||(check.status!=='COMPLETE'&&check.evidenceId!==null))throw new Error('Research check is invalid.');
        const facts=Array.isArray(check.facts)?check.facts.filter((f:unknown):f is string=>typeof f==='string'&&LIVE_FACTS.includes(f)):[];
        return {tool:check.tool.slice(0,50),purpose:check.purpose.slice(0,50),status:check.status as NonNullable<WebResearchDetail['checks']>[number]['status'],evidenceId:check.evidenceId as string|null,...(facts.length?{facts}:{})};
      });
    })();
    const timeContext=validateProjectedResearchTimeContext(body.timeContext,body.cutoff);
    return {job:{id:jobId,phase:job.phase as WebResearchPhase,modelCalls:requireNonNegativeInteger(job.modelCalls,'Model call count is invalid.'),funding:job.funding},report,evidence,...(typeof body.cutoff==='string'?{cutoff:body.cutoff}:{}),...(timeContext?{timeContext}:{}),...(typeof body.objectLabel==='string'?{objectLabel:body.objectLabel.slice(0,100)}:{}),...(checks?{checks}:{}),publication:body.publication==='PUBLIC'?'PUBLIC':'PRIVATE_DRAFT',...(body.publication==='PUBLIC'&&typeof body.publicationId==='string'&&/^[a-f0-9]{64}$/.test(body.publicationId)?{publicationId:body.publicationId}:{}),publicationReason:body.publicationReason==='NO_CONSENT'||body.publicationReason==='VERIFICATION_FAILED'||body.publicationReason==='INCOMPLETE'?body.publicationReason:null};
  }

  async publishWebResearch(jobId:string):Promise<void>{
    requireCanonicalUuid(jobId,'Research identifier is invalid.');
    await this.transport.mutate('/api/v1/me/web-research/'+jobId+'/publish','POST',{publication:'PUBLIC'});
  }

  async startWebResearch(requestKey:string,funding:WebResearchFunding):Promise<void>{
    requireCanonicalUuid(requestKey,'Research request identifier is invalid.');
    try{await this.transport.mutate('/api/v1/me/web-research','POST',{requestKey,funding,publication:'PUBLIC'});}
    catch(error){if(error instanceof CloudResponseError){const rejected=researchStartRejection(error.status,error.code);if(rejected)throw rejected;}throw error;}
  }

  async connectResearchKey(apiKey:string):Promise<void>{
    await this.transport.mutate('/api/v1/me/web-research/credential','POST',{apiKey});
  }

  async removeResearchKey():Promise<void>{
    await this.transport.mutate('/api/v1/me/web-research/credential','DELETE',{});
  }

  async cancelWebResearch(jobId:string):Promise<void>{
    requireCanonicalUuid(jobId,'Research identifier is invalid.');
    await this.transport.mutate('/api/v1/me/web-research/'+jobId+'/cancel','POST',{});
  }

  /** Owner-only cutout; fetched with the signed-in headers because an <img> request cannot carry them. */
  async loadWebResearchImage(jobId: string, plane: string, signal?: AbortSignal): Promise<Blob> {
    if (!['science', 'template', 'difference'].includes(plane)) throw new Error('Research image is unavailable.');
    const response = await managedFetch('/api/v1/me/web-research/' + requireCanonicalUuid(jobId, 'Research identifier is invalid.') + '/images/' + plane, {
      credentials: 'same-origin',
      headers: { accept: 'image/png' },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error('Research image is unavailable.');
    return response.blob();
  }

}
