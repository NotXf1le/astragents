// Descriptive relative difference flux from magnitude, not native PSF flux
// or absolute source photometry. ZTF explanatory supplement, section 13.
import {finite,positiveDifference} from './detection-quality.mjs';
import {temporalModelComparison} from './episode-fit.mjs';
export function signedDifferenceHistory(rows,{triggerCandid,cutoffJd}){
 const trigger=rows.find(r=>r.candid===triggerCandid);
 if(!trigger||!['g','r','i'].includes(trigger.band))throw Error('HISTORY_TRIGGER_MISSING');
 const counts={positive:0,negative:0,excluded:0,nativeFluxMissing:0};
 const samples=[];
 for(const row of rows){
  const jd=finite(row.jd);
  if(jd===null||jd>cutoffJd)throw Error('HISTORY_TIME_INVALID');
  if(row.band!==trigger.band)continue;
  const sign=positiveDifference(row.isdiffpos),mag=finite(row.magpsf),sigma=finite(row.sigmapsf);
  const reasons=String(row.quality_rejection_reasons??'').split(';').filter(Boolean);
  // Only the positive-sign eligibility predicate is irrelevant for this
  // descriptive diagnostic. Every other verified rejection still applies.
  if(sign===null||reasons.some(r=>r!=='not_positive_subtraction')||mag===null||sigma===null||sigma<=0||!row.candid){counts.excluded++;continue;}
  const flux=(sign?1:-1)*10**(0.4*(20-mag));
  const err=Math.abs(flux)*0.4*Math.LN10*sigma;
  if(!Number.isFinite(flux)||!Number.isFinite(err)||err<=0){counts.excluded++;continue;}
  counts[sign?'positive':'negative']++;
  if(finite(row.psfFlux)===null||!(finite(row.psfFluxErr)>0))counts.nativeFluxMissing++;
  samples.push({jd,candid:row.candid,psfFlux:flux,psfFluxErr:err});
 }
 const summary={method:'ztf-relative-signed-difference-flux-v1',source:'timeline/detections.csv',band:trigger.band,scale:'dimensionless magnitude-20 flux units',counts,limitations:['NOT_NATIVE_PSF_FLUX','NOT_ABSOLUTE_SOURCE_PHOTOMETRY','REFERENCE_IMAGE_CHANGES_AND_CORRELATED_ERRORS_NOT_MODELLED','ALERT_DETECTION_SELECTION_BIAS','NOT_PERIODICITY_OR_PHYSICAL_CLASSIFICATION']};
 if(samples.length>128)return {...summary,state:'FIT_INPUT_BOUND_EXCEEDED',count:samples.length};
 if(new Set(samples.map(r=>Math.trunc(r.jd+0.5))).size<2)return {...summary,state:'INSUFFICIENT_DISTINCT_NIGHTS',count:samples.length};
 const comparison=temporalModelComparison(samples);
 return {...summary,state:comparison.state,count:samples.length,baselineDays:comparison.baseline_days??null,models:comparison.models.map(m=>({model:m.model,bic:m.bic,chiSquare:m.chi_square,degreesOfFreedom:m.degrees_of_freedom,parameters:m.parameters,parameterNames:m.parameter_names,breakJd:m.break_jd??null}))};
}
