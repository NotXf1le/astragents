import { canonicalCandid } from './provider-boundaries.mjs';
import { finite, lastUpperLimit, forcedContext } from './episode-context.mjs';
import { temporalModelComparison } from './episode-fit.mjs';
const lexical = (a,b) => a<b?-1:a>b?1:0;
const positive = x => x===true || x===1 || (typeof x==='string' && ['true','t','1','+','positive'].includes(x.trim().toLowerCase()));
const median = values => { if(!values.length)return null; const s=[...values].sort((a,b)=>a-b),i=Math.floor(s.length/2);return s.length%2?s[i]:(s[i-1]+s[i])/2; };
const scatter = values => values.length>=2 ? 1.4826*median(values.map(x=>Math.abs(x-median(values)))) : null;
function sample(row) {
  const candid=canonicalCandid(row.candid??null,{allowMissing:true});
  const jd=finite(Object.hasOwn(row,'jd')?row.jd:row.time),band=String(row.band||'').trim();
  const mag=finite(row.magpsf),sigma=finite(row.sigmapsf),error=finite(row.psfFluxErr);
  if(candid===null||jd===null||!band||mag===null||sigma===null||sigma<=0||!positive(row.isdiffpos)||!positive(row.valid_alert_positive_detection))return null;
  return {candid,jd,band,magpsf:mag,sigmapsf:sigma,psfFlux:finite(row.psfFlux),psfFluxErr:error!==null&&error>0?error:null};
}
function contrast(current,previous) {
  const delta=current.magpsf-previous.magpsf,sigma=Math.hypot(current.sigmapsf,previous.sigmapsf);
  const flux=[current.psfFlux,previous.psfFlux,current.psfFluxErr,previous.psfFluxErr].every(x=>x!==null);
  const df=flux?current.psfFlux-previous.psfFlux:null, sf=flux?Math.hypot(current.psfFluxErr,previous.psfFluxErr):null;
  return {delta_mag:delta,delta_mag_uncertainty:sigma,nominal_delta_mag_z:sigma>0?delta/sigma:null,uncertainty_scope:'REPORTED_RANDOM_ERRORS_ONLY',delta_flux:df,delta_flux_uncertainty:sf,nominal_delta_flux_z:sf>0?df/sf:null,uncertainty_scope_flux:'REPORTED_PIPELINE_ERRORS_ONLY'};
}
export function buildEpisodeSummary(detections,nondetections,forced,{triggerCandid,triggerJd}) {
  const candid=canonicalCandid(triggerCandid);
  const requested=finite(triggerJd);
  if(requested===null||requested<=0)throw new Error('TRIGGER_JD_INVALID');
  const samples=detections.map(sample).filter(x=>x!==null),trigger=samples.find(row=>row.candid===candid);
  const base={schema_version:'3.0',algorithm_version:'live-episode-model-comparison-v4',classification_scope:'DESCRIPTIVE_FACTS_NOT_PHYSICAL_CLASSIFICATION',calibration_state:'UNCALIBRATED_MODEL_COMPARISON'};
  if(!trigger)return {...base,status:'LIMITED',trigger:{candid,jd:triggerJd},summary_state:'INSUFFICIENT',limitations:['TRIGGER_VALID_POSITIVE_SAMPLE_UNAVAILABLE']};
  if(Math.abs(trigger.jd-requested)>1e-8)throw new Error('TRIGGER_JD_MISMATCH');
  const band=trigger.band;
  const same=samples.filter(row=>row.band===band&&row.jd<=trigger.jd).sort((a,b)=>a.jd-b.jd||lexical(a.candid,b.candid));
  const history=same.filter(row=>row.candid!==candid&&row.jd<trigger.jd),previous=history.at(-1);
  const mags=history.map(row=>row.magpsf),fluxes=history.map(row=>row.psfFlux).filter(x=>x!==null);
  const comparison=temporalModelComparison(same),limit=lastUpperLimit(nondetections,{band,triggerJd:trigger.jd});
  let onset={state:'UNBOUNDED',reason_code:'NO_PRIOR_SAME_BAND_UPPER_LIMIT'};
  if(limit){const margin=limit.diffmaglim-trigger.magpsf;onset={state:margin>0?'BOUNDED_BY_LAST_SAME_BAND_UPPER_LIMIT':'UNBOUNDED_BY_SHALLOW_LIMIT',interval_days:limit.days_before_trigger,limit_minus_trigger_mag:margin,last_upper_limit_jd:limit.jd,constraint_strength:margin>0?'NOMINALLY_EXCLUDES_TRIGGER_LEVEL':'TOO_SHALLOW_TO_EXCLUDE_TRIGGER_LEVEL',interpretation_scope:'ALERT_UPPER_LIMIT_TO_TRIGGER_INTERVAL; REPORTED_LIMIT_AND_TRIGGER_MAGNITUDE_WITHOUT_SHARED_SYSTEMATICS'};}
  const other=samples.filter(row=>row.band!==band&&row.jd<=trigger.jd).sort((a,b)=>b.jd-a.jd||lexical(a.band,b.band)||lexical(a.candid,b.candid))[0];
  const color=other?{state:'AVAILABLE_WITH_TIME_OFFSET',color_label:`${band}-${other.band}`,color_mag:trigger.magpsf-other.magpsf,color_uncertainty:Math.hypot(trigger.sigmapsf,other.sigmapsf),comparison_candid:other.candid,comparison_jd:other.jd,time_offset_days:trigger.jd-other.jd,interpretation_scope:'OBSERVED_NON_SIMULTANEOUS_COLOR_WITHOUT_EXTINCTION_OR_K_CORRECTION'}:{state:'UNAVAILABLE',reason_code:'NO_PRETRIGGER_CROSS_BAND_QUALITY_DETECTION'};
  const limitations=['CORRELATED_REFERENCE_AND_SYSTEMATIC_ERRORS_NOT_MODELLED','MODEL_COMPARISON_IS_DESCRIPTIVE_NOT_CLASSIFICATION','FORCED_PHOTOMETRY_CONTEXT_NOT_USED_FOR_EPISODE_INFERENCE'];
  if(!history.length)limitations.push('NO_PRIOR_SAME_BAND_QUALITY_DETECTION');
  return {...base,status:history.length?'READY':'LIMITED',trigger,summary_state:comparison.state==='AVAILABLE'?'MODEL_COMPARISON_AVAILABLE':'SPARSE_OR_UNSIGNED',same_band_history:{quality_detection_count:history.length,distinct_nights:new Set(history.map(row=>Math.trunc(row.jd+0.5))).size,first_jd:history[0]?.jd??null,last_jd:previous?.jd??null,robust_median_magpsf:median(mags),robust_scatter_mad_mag:scatter(mags),robust_median_signed_flux:median(fluxes),robust_scatter_mad_signed_flux:scatter(fluxes)},current_vs_previous:{...(previous?contrast(trigger,previous):{}),previous_candid:previous?.candid??null,previous_jd:previous?.jd??null,days_since_previous:previous?trigger.jd-previous.jd:null},temporal_model_comparison:comparison,last_same_band_upper_limit:limit,onset_constraint:onset,nearest_pretrigger_cross_band_color:color,forced_photometry_context:forcedContext(forced,{band,triggerJd:trigger.jd}),limitations:limitations.sort()};
}
