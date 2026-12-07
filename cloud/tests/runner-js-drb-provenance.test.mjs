import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileDetectionSources} from '../runner-js/packet.mjs';
import {detectionRow} from '../runner-js/detection-quality.mjs';
const candidate={candid:'1234567890123456789',jd:2460000.5,fid:2,pid:42,magpsf:19,sigmapsf:.1,isdiffpos:true,nbad:0,mindtoedge:100,rb:.91,rbversion:'t17_f5_c3',drb:.99,drbversion:'d6_m7',ra:10,dec:20};
test('historical RB-only echo is not a contradictory DRB version, and is never promoted',()=>{
 const {drb,drbversion,...prior}=candidate;
 const [records,ledger]=reconcileDetectionSources([['get_alerts',candidate,candidate.candid],['prv_candidate',prior,prior.candid]]);
 assert.equal(records.length,1);
 const history=ledger.records.find(r=>r.source_kind==='prv_candidate');
 assert.equal(history.measurement.drbversion,null);assert.equal(history.measurement.drb,null);
 assert.equal(detectionRow(prior).drb_version,null);
 assert.equal(detectionRow(candidate).drb_version,'d6_m7');
});
test('genuinely different explicit DRB versions still fail closed',()=>{
 assert.throws(()=>reconcileDetectionSources([['get_alerts',candidate,candidate.candid],['prv_candidate',{...candidate,drbversion:'d6_m9'},candidate.candid]]),/DETECTION_EVENT_RECONCILIATION_CONFLICT/);
});
