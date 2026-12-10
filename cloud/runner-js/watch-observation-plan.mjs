// Optional experimental planning contract for WATCH. This is guidance for a
// new observation, not a scientific identity, scheduled job or request to an
// observatory. The duration is an operational UX bound, not an astrophysical
// threshold or calibrated estimate of urgency.
export const WATCH_OBSERVATION_POLICY=Object.freeze({version:'watch-observation-plan-v1',maxRevisitDays:30});
export const WATCH_OBSERVATION_TYPES=Object.freeze(['REPEAT_PHOTOMETRY','REPEAT_ASTROMETRY','REPEAT_IMAGING','REPEAT_PHOTOMETRY_AND_ASTROMETRY','CHECK_ASSOCIATION_WITH_VERIFIED_METADATA']);
const exactKeys=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const text=value=>typeof value==='string'&&value.trim().length>0&&value.length<=500;
const comparable=value=>value.trim().replace(/\s+/gu,' ').toLowerCase();

export function validatedWatchObservationPlan(state,report,proposal){
 if(report?.action!=='WATCH'||!exactKeys(proposal,['observationType','observation','evidenceIds','alternatives']))return undefined;
 if(!WATCH_OBSERVATION_TYPES.includes(proposal.observationType)||!text(proposal.observation))return undefined;
 const cutoff=Date.parse(state.cutoff),revisit=Date.parse(report.revisitBy);
 if(!Number.isFinite(cutoff)||!Number.isFinite(revisit)||revisit<=cutoff||revisit-cutoff>WATCH_OBSERVATION_POLICY.maxRevisitDays*86400000)return undefined;
 const cited=new Set(report.evidenceIds??[]),complete=new Set(state.evidence.filter(item=>item.status==='COMPLETE'&&cited.has(item.id)).map(item=>item.id));
 const ids=proposal.evidenceIds;
 if(!Array.isArray(ids)||ids.length<1||ids.length>32||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||!complete.has(id)))return undefined;
 const alternatives=proposal.alternatives;
 if(!Array.isArray(alternatives)||alternatives.length!==2||alternatives.some(item=>!exactKeys(item,['hypothesis','expectedOutcome'])||!text(item.hypothesis)||!text(item.expectedOutcome)))return undefined;
 if(comparable(alternatives[0].hypothesis)===comparable(alternatives[1].hypothesis)||comparable(alternatives[0].expectedOutcome)===comparable(alternatives[1].expectedOutcome))return undefined;
 return {policyVersion:WATCH_OBSERVATION_POLICY.version,maxRevisitDays:WATCH_OBSERVATION_POLICY.maxRevisitDays,revisitBy:new Date(revisit).toISOString(),
  observationType:proposal.observationType,observation:proposal.observation.trim(),evidenceIds:[...ids],
  alternatives:alternatives.map(item=>({hypothesis:item.hypothesis.trim(),expectedOutcome:item.expectedOutcome.trim()}))};
}

// Revalidate older/retained checkpoints at the private projection boundary;
// malformed supplementary content is omitted without hiding the report.
export function projectWatchObservationPlan(state){
 if(state.phase!=='COMPLETE')return undefined;
 const report=state.report,stored=report?.watchObservationPlan;
 if(!exactKeys(stored,['policyVersion','maxRevisitDays','revisitBy','observationType','observation','evidenceIds','alternatives']))return undefined;
 const {policyVersion,maxRevisitDays,revisitBy,...proposal}=stored;
 if(policyVersion!==WATCH_OBSERVATION_POLICY.version||maxRevisitDays!==WATCH_OBSERVATION_POLICY.maxRevisitDays)return undefined;
 const validated=validatedWatchObservationPlan(state,report,proposal);
 return validated&&validated.revisitBy===revisitBy?validated:undefined;
}
