// Optional, deterministic server projection; unknown or legacy context cannot
// establish a negative result. Never use arbitrary prose for a catalog claim.
const checkStatuses=['COMPLETE','NOT_APPLICABLE','UNAVAILABLE','INDETERMINATE','OUTSIDE_COVERAGE','INVALID','UNATTEMPTED','NOT_CITED'] as const;
export type CatalogAssociation={assessment:'QUALIFIED_NO_MATCH'|'UNRESOLVED';checkStatus:typeof checkStatuses[number]};
export function parseCatalogAssociation(value:unknown):CatalogAssociation|undefined{
 if(!value||typeof value!=='object')return undefined;
 const v=value as CatalogAssociation;
 if(!checkStatuses.includes(v.checkStatus)||!['QUALIFIED_NO_MATCH','UNRESOLVED'].includes(v.assessment)||(v.assessment==='QUALIFIED_NO_MATCH'&&v.checkStatus!=='COMPLETE'))return undefined;
 return {assessment:v.assessment,checkStatus:v.checkStatus};
}
export function catalogAssociationLabel(value:CatalogAssociation|undefined):string{
 return value?.assessment==='QUALIFIED_NO_MATCH'?'No eligible known catalog match':'Catalog association unresolved';
}
export function catalogAssociationDescription(value:CatalogAssociation|undefined):string{
 return value?.assessment==='QUALIFIED_NO_MATCH'?'The checked catalog scope returned no eligible known match. Other moving objects are not ruled out.':'The available checks do not establish whether a known moving object explains the signal.';
}
