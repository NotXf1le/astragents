// Offline pilot only: Gaia DR2 source context, not a physical association.
// Use catalog positions and reported proper motions without using scorer IDs.
const releaseJd=2458233.5;
const finite=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))?Number(v):null;
const rad=Math.PI/180;
function separation(a,b){const d=(b.dec-a.dec)*rad,r=(b.ra-a.ra)*rad;
 const h=Math.sin(d/2)**2+Math.cos(a.dec*rad)*Math.cos(b.dec*rad)*Math.sin(r/2)**2;
 return 2*Math.asin(Math.sqrt(Math.max(0,Math.min(1,h))))/rad*3600;}
export function gaiaPositionalContext(receipt){
 const base={catalog:'Gaia DR2',releaseJd,scope:'catalog-position context only; not a source identity or variability explanation',limitations:['REFERENCE_EPOCH_CONE_NOT_COMPLETE_FOR_HIGH_PROPER_MOTION','NO_PARALLAX_PROPAGATION','NO_IDENTIFICATION_FROM_POSITION_ALONE','NO_PERIODICITY_TEST','CATALOG_ABSENCE_IS_NOT_SOURCE_ABSENCE']};
 const t=receipt?.trigger;
 if(!t||!Number.isFinite(t.jd)||t.jd<releaseJd||!Number.isFinite(t.ra)||!Number.isFinite(t.dec)||t.ra<0||t.ra>=360||Math.abs(t.dec)>90||receipt.status!=='COMPLETE'||receipt.radiusArcsec!==5||receipt.releaseJd!==releaseJd||receipt.catalog!=='Gaia DR2'||!Array.isArray(receipt.rows)||receipt.rows.length>100||!/^[a-f0-9]{64}$/.test(receipt.sha256??''))return {...base,state:'UNAVAILABLE'};
 const year=2000+(t.jd-2451545)/365.25;
 const sources=[],seen=new Set();
 for(const row of receipt.rows){
  const ra=finite(row.ra),dec=finite(row.dec),epoch=finite(row.ref_epoch),pmra=finite(row.pmra),pmdec=finite(row.pmdec);
  if(!/^\d+$/.test(row.source_id??'')||seen.has(row.source_id)||ra===null||dec===null||ra<0||ra>=360||Math.abs(dec)>90||epoch===null||separation(t,{ra,dec})>5.00001)return {...base,state:'INVALID_CATALOG_ROW'};
  seen.add(row.source_id);
  const cos=Math.cos(dec*rad),propagated=pmra!==null&&pmdec!==null&&Math.abs(cos)>0.001;
  const dt=year-epoch;
  const position=propagated?{ra:(ra+dt*pmra/(3600000*cos)+360)%360,dec:dec+dt*pmdec/3600000}:{ra,dec};
  if(Math.abs(position.dec)>90)return {...base,state:'INVALID_CATALOG_ROW'};
  sources.push({sourceId:row.source_id,separationArcsec:separation(t,position),referenceSeparationArcsec:separation(t,{ra,dec}),properMotionPropagated:propagated,photVariableFlag:row.phot_variable_flag??null,rrLyraeClass:row.best_classification??null});
 }
 sources.sort((a,b)=>a.separationArcsec-b.separationArcsec);
 const nearby=sources.filter(s=>s.separationArcsec<=2||(!s.properMotionPropagated&&s.referenceSeparationArcsec<=2));
 const close=nearby.filter(s=>s.separationArcsec<=1&&s.properMotionPropagated);
 const state=close.length===1&&nearby.length===1?'UNIQUE_CLOSE_POSITIONAL_CONTEXT':nearby.length?'AMBIGUOUS_OR_UNPROPAGATED':'NO_CLOSE_CATALOG_POSITION';
 return {...base,state,sourceSha256:receipt.sha256,trigger:t,candidateCount:sources.length,nearbyCount:nearby.length,nearby};
}
