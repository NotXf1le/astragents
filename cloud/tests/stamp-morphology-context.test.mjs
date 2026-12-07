import {test} from 'node:test';import assert from 'node:assert/strict';
import {descriptiveStampMorphology} from '../runner-js/stamp-morphology-context.mjs';
test('descriptive signed peaks keep masking and record central opposite-sign structure',()=>{
 const w=63,h=63,px=Float32Array.from({length:w*h},(_,i)=>Math.sin(i*1.217)+Math.cos(i*.79)),mp=new Float32Array(px.length);
 for(const [cx,cy,v] of [[31,31,30],[36,31,-30],[18,18,25],[45,44,28]])for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++)px[(cy+dy)*w+cx+dx]+=v;
 mp[18*w+18]=1;
 const r=descriptiveStampMorphology({width:w,height:h,pixels:px},{width:w,height:h,pixels:mp});
 assert.equal(r.state,'AVAILABLE');assert(r.positive.count>=2);assert(r.negative.count>=1);
 assert(r.centralOppositeSignPair.separationPx>=3);assert(!r.positive.peaks.some(p=>p.dx===-13&&p.dy===-13));
 assert.equal(descriptiveStampMorphology({width:w,height:h,pixels:px},{width:1,height:1,pixels:mp}).state,'UNAVAILABLE');
});
