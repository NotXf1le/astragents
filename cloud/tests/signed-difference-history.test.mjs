import {test} from 'node:test';
import assert from 'node:assert/strict';
import {signedDifferenceHistory} from '../runner-js/signed-difference-history.mjs';
const row=(candid,jd,isdiffpos,extra={})=>({candid,jd,band:'g',isdiffpos,magpsf:20,sigmapsf:.1,...extra});
test('relative difference history includes both quality-eligible signs but no other rejected sample',()=>{
 const rows=[row('1',10,true),row('2',11,false,{quality_rejection_reasons:'not_positive_subtraction'}),row('3',12,false,{quality_rejection_reasons:'not_positive_subtraction;bad_pixels_in_center'})];
 const r=signedDifferenceHistory(rows,{triggerCandid:'3',cutoffJd:12});
 assert.deepEqual(r.counts,{positive:1,negative:1,excluded:1,nativeFluxMissing:2});
 assert.equal(r.state,'AVAILABLE');assert.equal(r.models[0].parameters[0],0);
 assert.throws(()=>signedDifferenceHistory(rows,{triggerCandid:'3',cutoffJd:11}),/HISTORY_TIME_INVALID/);
});
