// Numeric rows are normalized by the provider layer before this calculation.
import { canonicalCandid } from './provider-boundaries.mjs';
export function finite(value) {
  if(value===null||value===undefined||value==='')return null;
  if(typeof value==='string' && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u.test(value.trim()))return null;
  if(!['number','boolean','string'].includes(typeof value))return null;
  const n=Number(value);return Number.isFinite(n)?n:null;
}
export function integer(value) {
  if(typeof value==='string')return /^[+-]?\d+$/u.test(value.trim())?Number(value):null;
  const n=finite(value);return n===null?null:Math.trunc(n);
}
export function positiveDifference(value) {
  if(value===true||value===1)return true;
  if(value===false||value===0)return false;
  if(typeof value==='string') {
    const s=value.trim().toLowerCase();
    if(['t','true','1','+','positive'].includes(s))return true;
    if(['f','false','0','-','negative'].includes(s))return false;
  }
  return null;
}
export function validatePositiveDetection(row,rule={}) {
  const reasons=[];
  if(integer(row.candid)===null)reasons.push('missing_candid');
  if(positiveDifference(row.isdiffpos)!==true)reasons.push('not_positive_subtraction');
  if(finite(row.magpsf)===null)reasons.push('missing_magpsf');
  const sigma=finite(row.sigmapsf);
  if(sigma===null||sigma<=0)reasons.push('invalid_sigmapsf');
  const snr=finite(row.snr_psf);
  if(snr===null||snr<(rule.minimum_snr_psf??5))reasons.push('snr_below_threshold');
  const bad=integer(row.nbad);
  if(bad===null&&(rule.require_nbad??true))reasons.push('missing_nbad_quality_metric');
  else if(bad!==null&&bad>(rule.maximum_nbad??0))reasons.push('bad_pixels_in_center');
  const edge=finite(row.mindtoedge_px);
  if(edge===null&&(rule.require_mindtoedge??true))reasons.push('missing_edge_distance_quality_metric');
  else if(edge!==null&&edge<(rule.minimum_mindtoedge_px??10))reasons.push('too_close_to_image_edge');
  const drb=finite(row.drb);
  if(drb!==null&&drb<(rule.minimum_drb_when_available??0.5))reasons.push('drb_below_threshold');
  const mask=finite(row.masked_fraction_center_5x5);
  if(mask!==null&&mask>(rule.maximum_masked_fraction_center_5x5??0))reasons.push('masked_candidate_pixels');
  return [reasons.length===0,reasons];
}

export function psfSnr(point) {
  for(const name of ['snr_psf','snr']) {const value=finite(point[name]);if(value!==null)return Math.abs(value);}
  const sigma=finite(point.sigmapsf);
  if(sigma!==null&&sigma>0)return 1.0857362047581296/sigma;
  const flux=finite(point.psfFlux),error=finite(point.psfFluxErr);
  return flux!==null&&error!==null&&error>0?Math.abs(flux/error):null;
}

export function deriveAlertPositionCovariance(candidate) {
  const widths=['aimage','bimage'].map(key=>finite(candidate[key])).filter(x=>x!==null&&x>0);
  let width;
  if(widths.length)width=Math.max(...widths);
  else {const fwhm=finite(candidate.fwhm);if(fwhm===null||fwhm<=0)return null;width=fwhm/2.3548200450309493;}
  const snr=psfSnr(candidate);
  if(snr===null||snr<=0)return null;
  const chi=finite(candidate.chipsf),inflation=chi===null?1:Math.sqrt(Math.max(chi,1));
  const centroid=width*1.01/snr*inflation;
  const sigma=Math.hypot(centroid,0.085);
  if(!Number.isFinite(sigma)||sigma<=0)return null;
  return {position_uncertainty_arcsec:sigma,position_uncertainty_origin:'DERIVED',position_uncertainty_provenance:'ztf-alert-derived-position-covariance-v1',position_sigma_ra_cosdec_arcsec:sigma,position_sigma_dec_arcsec:sigma,position_correlation:0,position_covariance_arcsec2:[[sigma**2,0],[0,sigma**2]]};
}

export function detectionRow(point,{candid=null,rule={}}={}) {
  const jd=finite(point.jd);
  const rawCandid=Object.hasOwn(point,'candid')&&point.candid!==null&&point.candid!==undefined?point.candid:candid;
  const row={
    time:jd,jd,band:point.band||({1:'g',2:'r',3:'i'}[integer(point.fid)]??null),
    candid:canonicalCandid(rawCandid,{allowMissing:true}),
    pid:integer(point.pid),field:integer(point.field),rcid:integer(point.rcid),
    magpsf:finite(point.magpsf),sigmapsf:finite(point.sigmapsf),diffmaglim:finite(point.diffmaglim),
    isdiffpos:positiveDifference(point.isdiffpos),psfFlux:finite(point.psfFlux),psfFluxErr:finite(point.psfFluxErr),
    snr_psf:psfSnr(point),nbad:integer(point.nbad),nneg:integer(point.nneg),mindtoedge_px:finite(point.mindtoedge),
    drb:finite(point.drb),drb_version:point.drbversion||point.drb_version||null,
    quality_rule_version:'ztf-alert-positive-v1',
  };
  const [valid,reasons]=validatePositiveDetection(row,rule);
  return {...row,valid_alert_positive_detection:valid,quality_rejection_reasons:reasons.length?reasons.join(';'):null};
}
