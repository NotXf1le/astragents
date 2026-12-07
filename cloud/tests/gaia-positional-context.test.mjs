import {test} from 'node:test';import assert from 'node:assert/strict';
import {gaiaPositionalContext} from '../runner-js/gaia-positional-context.mjs';
const r={status:'COMPLETE',catalog:'Gaia DR2',releaseJd:2458233.5,radiusArcsec:5,sha256:'a'.repeat(64),trigger:{ra:12,dec:45,jd:2459000},rows:[{source_id:'2100508422455676288',ra:'12',dec:'45',ref_epoch:'2015.5',pmra:'0',pmdec:'0',phot_variable_flag:'VARIABLE'}]};
test('Gaia context retains exact IDs and refuses ambiguity or unknown proper motion',()=>{
 const x=gaiaPositionalContext(r);assert.equal(x.state,'UNIQUE_CLOSE_POSITIONAL_CONTEXT');assert.equal(x.nearby[0].sourceId,'2100508422455676288');
 assert.equal(gaiaPositionalContext({...r,rows:[...r.rows,{...r.rows[0],source_id:'2',ra:'12.0001'}]}).state,'AMBIGUOUS_OR_UNPROPAGATED');
 assert.equal(gaiaPositionalContext({...r,rows:[{...r.rows[0],pmra:null}]}).state,'AMBIGUOUS_OR_UNPROPAGATED');
 assert.equal(gaiaPositionalContext({...r,trigger:{...r.trigger,jd:2458000}}).state,'UNAVAILABLE');
 assert.equal(gaiaPositionalContext({...r,rows:[]}).state,'NO_CLOSE_CATALOG_POSITION');
});
