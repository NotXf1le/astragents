// Deterministic descriptive morphology on the verified difference stamp.
// No new classification facts or quality-gate overrides.
const median=values=>{const a=[...values].sort((a,b)=>a-b),i=Math.floor(a.length/2);return a.length?(a.length%2?a[i]:(a[i-1]+a[i])/2):null};
const rounded=x=>Number.isFinite(x)?Math.round(x*1000)/1000:null;
const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const limits=['ROBUST_BACKGROUND_SCALE_NOT_CALIBRATED_SIGNIFICANCE','NO_PSF_OR_CORRELATED_NOISE_MODEL','PEAK_PATTERN_IS_DESCRIPTIVE_NOT_ARTIFACT_CLASS'];
function line(peaks){
 if(peaks.length<3)return null;
 const x=peaks.reduce((s,p)=>s+p.x,0)/peaks.length,y=peaks.reduce((s,p)=>s+p.y,0)/peaks.length;
 const xx=peaks.reduce((s,p)=>s+(p.x-x)**2,0)/peaks.length,yy=peaks.reduce((s,p)=>s+(p.y-y)**2,0)/peaks.length,xy=peaks.reduce((s,p)=>s+(p.x-x)*(p.y-y),0)/peaks.length;
 const u=Math.hypot(xx-yy,2*xy),hi=(xx+yy+u)/2,lo=Math.max(0,(xx+yy-u)/2);
 const angle=.5*Math.atan2(2*xy,xx-yy), projections=peaks.map(p=>(p.x-x)*Math.cos(angle)+(p.y-y)*Math.sin(angle)).sort((a,b)=>a-b);
 const intervals=projections.slice(1).map((v,i)=>v-projections[i]),mean=intervals.reduce((s,v)=>s+v,0)/intervals.length;
 const cv=mean>0?Math.sqrt(intervals.reduce((s,v)=>s+(v-mean)**2,0)/intervals.length)/mean:null;
 return {pointCount:peaks.length,orthogonalRmsPx:rounded(Math.sqrt(lo)),majorRmsPx:rounded(Math.sqrt(hi)),spanPx:rounded(Math.max(...peaks.flatMap(a=>peaks.map(b=>dist(a,b))))),projectedSpacingCv:cv===null?null:rounded(cv),peakScaleRatio:rounded(Math.min(...peaks.map(p=>p.z))/Math.max(...peaks.map(p=>p.z)))};
}
export function descriptiveStampMorphology(image,mask){
 const {width:w,height:h,pixels:p}=image;
 const base={method:'signed-local-peak-context-v1',width:w,height:h,limitations:limits};
 if(!Number.isInteger(w)||!Number.isInteger(h)||w<7||h<7||w>128||h>128||p.length!==w*h||mask?.width!==w||mask?.height!==h||mask.pixels.length!==p.length)return {...base,state:'UNAVAILABLE'};
 const valid=Array.from(p,(v,i)=>Number.isFinite(v)&&mask.pixels[i]===0);
 const smoothed=new Float64Array(p.length).fill(NaN),background=[];
 const cx=(w-1)/2,cy=(h-1)/2,weights=[1,2,1];
 for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
  let sum=0,ok=true;
  for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){const i=(y+dy)*w+x+dx;if(!valid[i])ok=false;else sum+=p[i]*weights[dy+1]*weights[dx+1];}
  if(ok){const value=sum/16;smoothed[y*w+x]=value;if(Math.hypot(x-cx,y-cy)>Math.min(w,h)/6)background.push(value);}
 }
 const center=median(background),mad=center===null?null:median(background.map(v=>Math.abs(v-center)));
 const scale=mad===null?null:1.4826*mad;
 if(background.length<12||!(scale>0)||!Number.isFinite(scale))return {...base,state:'INSUFFICIENT_BACKGROUND',backgroundSamples:background.length};
 const traces={};
 for(const sign of [1,-1]){
  const maxima=[];
  for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
   const value=smoothed[y*w+x];if(!Number.isFinite(value))continue;
   const z=sign*(value-center)/scale;if(z<5)continue;
   let peak=true;
   for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){if(!dx&&!dy)continue;const k=(y+dy)*w+x+dx,other=smoothed[k];if(!Number.isFinite(other)||sign*(other-value)>0||(other===value&&k<y*w+x))peak=false;}
   if(peak)maxima.push({x,y,z});
  }
  maxima.sort((a,b)=>b.z-a.z||a.y-b.y||a.x-b.x);
  const selected=[];
  for(const p of maxima)if(!selected.some(q=>dist(p,q)<3))selected.push(p);
  const top=selected.slice(0,8);
  traces[sign===1?'positive':'negative']={count:selected.length,peaks:top.map(p=>({dx:rounded(p.x-cx),dy:rounded(p.y-cy),relativeBackgroundScale:rounded(p.z)})),line:line(top),central:top.filter(p=>Math.hypot(p.x-cx,p.y-cy)<=8)};
 }
 const pairs=traces.positive.central.flatMap(a=>traces.negative.central.map(b=>({separationPx:dist(a,b),positiveScale:a.z,negativeScale:b.z}))).sort((a,b)=>a.separationPx-b.separationPx);
 const closest=pairs[0];
 delete traces.positive.central;delete traces.negative.central;
 return {...base,state:'AVAILABLE',backgroundSamples:background.length,peakThresholdRelativeScale:5,suppressionRadiusPx:3,positive:traces.positive,negative:traces.negative,centralOppositeSignPair:closest?Object.fromEntries(Object.entries(closest).map(([k,v])=>[k,rounded(v)])):null};
}
