import {finite,integer,positiveDifference,psfSnr} from './detection-quality.mjs';
import {canonicalCandid} from './provider-boundaries.mjs';
import {normalizeSsoContext} from './sso-context.mjs';
const context={ranr:'reference_source_ra_deg',decnr:'reference_source_dec_deg',distnr:'reference_source_distance_px',magnr:'reference_source_magnitude',sigmagnr:'reference_source_magnitude_uncertainty',chinr:'reference_source_chi',sharpnr:'reference_source_sharpness',neargaia:'nearest_gaia_dr1_source_distance_arcsec',maggaia:'nearest_gaia_dr1_source_g_mag',neargaiabright:'nearest_bright_gaia_source_distance_arcsec',maggaiabright:'nearest_bright_gaia_source_g_mag'};
for(const [i,label] of [[1,'nearest'],[2,'second'],[3,'third']]) {
  context[`distpsnr${i}`]=`${label}_ps1_source_distance_arcsec`;
  context[`sgscore${i}`]=`${label}_ps1_source_star_galaxy_score`;
  for(const band of ['g','r','i','z'])context[`s${band}mag${i}`]=`${label}_ps1_source_${band}_mag`;
}
export function epochMetricRow(alert,{epochId,firstRaDeg=null,firstDecDeg=null,renderMetrics={},positionMeasurement={}}) {
  const c=alert.candidate,p=positionMeasurement,m=renderMetrics;
  const ra=finite(c.ra),dec=finite(c.dec),coordinates=ra!==null&&dec!==null&&firstRaDeg!==null&&firstDecDeg!==null;
  const sso=normalizeSsoContext(c.ssnamenr??null,c.ssdistnr??null,c.ssmagnr??null);
  const row={epoch_id:epochId,candid:canonicalCandid(Object.hasOwn(alert,'candid')?alert.candid:c.candid,{allowMissing:true}),jd:finite(c.jd),band:c.band||({1:'g',2:'r',3:'i'}[integer(c.fid)]??null),isdiffpos:positiveDifference(c.isdiffpos),ra_deg:ra,dec_deg:dec,dra_arcsec:coordinates?(ra-firstRaDeg)*Math.cos(firstDecDeg*Math.PI/180)*3600:null,ddec_arcsec:coordinates?(dec-firstDecDeg)*3600:null,position_uncertainty_origin:p.position_uncertainty_origin||'UNKNOWN',position_uncertainty_provenance:p.position_uncertainty_provenance??null,position_covariance_arcsec2:p.position_covariance_arcsec2??null,snr_psf:psfSnr(c),nneg:integer(c.nneg),nbad:integer(c.nbad),drb_version:c.drbversion||c.drb_version||null,ssdistnr_arcsec:sso.distance_arcsec,ssnamenr:sso.designation,sso_context_state:sso.state,sso_limitation_codes:sso.limitation_codes.join(';')||null};
  for(const key of ['position_uncertainty_arcsec','position_sigma_ra_cosdec_arcsec','position_sigma_dec_arcsec','position_correlation'])row[key]=finite(p[key]);
  for(const [target,source] of Object.entries({magpsf:'magpsf',sigmapsf:'sigmapsf',fwhm_px:'fwhm',elong:'elong',chipsf:'chipsf',mindtoedge_px:'mindtoedge',drb:'drb',psf_fit_chi2:'chipsf'}))row[target]=finite(c[source]);
  for(const [source,target] of Object.entries(context))row[target]=finite(c[source]);
  for(const key of ['centroid_dx_px','centroid_dy_px','centroid_offset_px','dipole_score','masked_fraction','masked_fraction_center_5x5','masked_fraction_stamp','bad_pixel_count_center_5x5','bad_pixel_count_stamp'])row[key]=m[key]??null;
  return row;
}
