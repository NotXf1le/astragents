// Named evidence projections for the immutable scientific tool schemas.
// Selection is deterministic and independent of model-proposed references.
import {resolveMeasurementPointer,resolveMeasurementReference} from './measurement-reference.mjs';

export const STANDARD_MEASUREMENT_LIMIT=24;
const key=e=>e.test?.tool+':'+e.test?.purpose;
const typed={
 number:v=>typeof v==='number'&&Number.isFinite(v),
 count:v=>Number.isSafeInteger(v)&&v>=0,
 text:v=>typeof v==='string'&&v.length>0&&v.length<=80,
 boolean:v=>typeof v==='boolean',
};
const toolOrder=['photometry:epochs','solar_system:motion','stamps:morphology','photometry:onset','solar_system:known_match'];

// The unrestricted variant supplies the offline trace audit with reviewable
// scalar candidates. Standard reports select a compact, typed subset only.
export function measurementCandidates(e,{standardOnly=false}={}){
 const data=e.data,items=[],test=key(e);
 if(e.status!=='COMPLETE'||!data||!toolOrder.includes(test))return items;
 if(standardOnly&&data.source!==(test==='solar_system:known_match'?'SSO_EVIDENCE':'PACKET_ARCHIVE'))return items;
 const add=(label,pointer,unit=null,standardType=null)=>{
  try{
   const value=resolveMeasurementPointer(data,pointer);
   if(!standardOnly||standardType&&typed[standardType](value))items.push({label,evidenceId:e.id,pointer,unit});
  }catch(error){if(!['JSON_POINTER_NOT_FOUND','MEASUREMENT_NOT_SCALAR'].includes(error.message))throw error;}
 };
 switch(test){
  case 'photometry:epochs':{
   add('Selected photometric epochs','/count',null,'count');
   const triggerJd=data.packetAssessment?.trigger?.jd;
   const matches=Number.isFinite(triggerJd)&&Array.isArray(data.epochs)?data.epochs.map((row,i)=>row?.jd===triggerJd?i:-1).filter(i=>i>=0):[];
   // A duplicated timestamp alone does not uniquely identify a trigger.
   if(matches.length===1){
    const p='/epochs/'+matches[0];
    add('Trigger Julian date',p+'/jd','JD');add('Trigger band',p+'/band',null,'text');
    add('Trigger difference magnitude',p+'/magpsf','mag','number');add('Trigger magnitude uncertainty',p+'/sigmapsf','mag','number');
    add(standardOnly?'Trigger is a positive subtraction':'Trigger subtraction sign',p+'/isdiffpos',null,'boolean');add('Trigger PSF signal-to-noise',p+'/snr_psf',null,'number');
   }
   break;
  }
  case 'photometry:onset':{
   for(const [code,fields] of [
    ['DETECTION_HISTORY_SUMMARY',[['Quality-passing positive detections','quality_positive_detections','count'],['Negative subtraction detections','negative_subtraction_detections']]],
    ['TEMPORAL_EPISODE_MODEL_COMPARISON',[['Temporal context state','summary_state'],['Onset constraint','onset_state','text'],['Temporal fit state','temporal_model_state'],['Temporal fit points','temporal_model_point_count'],['Prior same-band quality detections','same_band_quality_detection_count']]],
    ['UPPER_LIMIT_HISTORY_SUMMARY',[['Recorded upper limits','upper_limits','count']]],
   ]){
    const index=Array.isArray(data.history)?data.history.findIndex(item=>item?.claimCode===code):-1;
    if(index>=0)for(const [label,field,type] of fields)add(label,'/history/'+index+'/measurements/'+field,null,type);
   }
   break;
  }
  case 'solar_system:motion':{
   const fit=data.fit;
   add(standardOnly?'Motion fit classification':'Motion classification','/fit/classification',null,'text');add(standardOnly?'Motion fit reliability':'Motion reliability','/fit/reliability',null,'text');
   add('Eligible astrometric epochs','/fit/input_summary/epoch_count',null,'count');
   const comparableBaseline=Number.isSafeInteger(fit?.input_summary?.epoch_count)&&fit.input_summary.epoch_count>=2&&Number.isFinite(fit.input_summary.time_baseline_days)&&fit.input_summary.time_baseline_days>0;
   add('Astrometric baseline','/fit/input_summary/time_baseline_days','day',comparableBaseline?'number':null);
   add('Motion fit reason','/fit/reason');
   break;
  }
  case 'solar_system:known_match':
   add(standardOnly?'Known-object catalog result':'Known-object result','/conclusion',null,'text');add('Catalog query scope','/summary/query_scope');
   add('Eligible association epochs','/summary/counts/association_eligible_epochs');
   add('Planned catalog queries','/summary/counts/planned_query_epochs');add('Executed catalog queries','/summary/counts/queried_epochs',null,'count');
   add('Complete catalog queries','/summary/counts/complete_queries');add('Catalog stop reason','/summary/query_selection/stop_reason',null,'text');
   break;
  case 'stamps:morphology':{
   const p='/triggerStampContext',usable=data.triggerStampContext?.state==='AVAILABLE';
   add('Numeric stamp context',p+'/state',null,'text');
   if(standardOnly&&!usable)break;
   add(standardOnly?'Positive peaks (descriptive)':'Positive peaks',p+'/positive/count',null,'count');add(standardOnly?'Negative peaks (descriptive)':'Negative peaks',p+'/negative/count',null,'count');
   // Null is not evidence of artifact absence, and is retained only in the
   // offline candidate list, not the standard measurement projection.
   if(data.triggerStampContext?.centralOppositeSignPair===null)add('Central opposite-sign pair descriptor',p+'/centralOppositeSignPair');
   else{
    add('Central pair separation',p+'/centralOppositeSignPair/separationPx','px','number');
    add('Central pair positive relative background scale',p+'/centralOppositeSignPair/positiveScale',null,'number');
    add('Central pair negative relative background scale',p+'/centralOppositeSignPair/negativeScale',null,'number');
   }
   if(Array.isArray(data.triggerStampContext?.negative?.peaks)&&data.triggerStampContext.negative.peaks.length){
    const ranked=data.triggerStampContext.negative.peaks.map((peak,i)=>({scale:peak?.relativeBackgroundScale,i})).filter(peak=>Number.isFinite(peak.scale)).sort((a,b)=>b.scale-a.scale);
    if(ranked.length){const peak=p+'/negative/peaks/'+ranked[0].i;
     add('Largest recorded negative peak relative scale',peak+'/relativeBackgroundScale');
     add('Largest recorded negative peak horizontal offset',peak+'/dx','px');add('Largest recorded negative peak vertical offset',peak+'/dy','px');
    }
   }
   break;
  }
 }
 return items;
}

export async function projectStandardMeasurements(state){
 if(state.phase!=='COMPLETE'||!Array.isArray(state.report?.evidenceIds))return [];
 const cited=new Set(state.report.evidenceIds);
 const verified=state.evidence.filter(e=>e.status==='COMPLETE'&&cited.has(e.id));
 const candidates=toolOrder.flatMap(tool=>verified.filter(e=>key(e)===tool).flatMap(e=>measurementCandidates(e,{standardOnly:true}))).slice(0,STANDARD_MEASUREMENT_LIMIT);
 return Promise.all(candidates.map(async candidate=>({...candidate,...await resolveMeasurementReference(state,candidate)})));
}
