function absent(value) {
  return value === null || (typeof value === 'string' && (!value.trim() || value.trim().toLowerCase() === 'null' || value.trim() === '-999')) || value === -999;
}
function finite(value) {
  if(value===null||value==='')return null;
  if(!['number','boolean','string'].includes(typeof value))return null;
  if(typeof value==='string'&&!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u.test(value.trim()))return null;
  const n=Number(value);return Number.isFinite(n)?n:null;
}
export function normalizeSsoContext(designationRaw,distanceRaw,magnitudeRaw=null) {
  let designation=absent(designationRaw)?null:(typeof designationRaw==='boolean'?(designationRaw?'True':'False'):String(designationRaw)).trim();
  const distanceAbsent=absent(distanceRaw);
  let distance=distanceAbsent?null:finite(distanceRaw);
  if(distance!==null&&(distance<0||distance>30))distance=null;
  let magnitude=absent(magnitudeRaw)?null:finite(magnitudeRaw);
  const limitations=[];
  let state;
  if(designation===null) {
    state=distanceAbsent?'ABSENT':'INCONSISTENT';
    if(!distanceAbsent)limitations.push('SSO_DISTANCE_WITHOUT_DESIGNATION');
    distance=null;magnitude=null;
  } else if(distance===null) {
    state='INCONSISTENT';limitations.push('SSO_DESIGNATION_WITH_INVALID_DISTANCE');designation=null;magnitude=null;
  } else state='VALID';
  return {schema_version:'ztf-embedded-sso-normalization-v2',state,designation,distance_arcsec:distance,magnitude,limitation_codes:limitations,provenance:{original_designation:designationRaw,original_distance:distanceRaw,original_magnitude:magnitudeRaw,absence_sentinels:[null,-999,'','null'],maximum_contract_distance_arcsec:30}};
}
