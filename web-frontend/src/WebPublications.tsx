import {useEffect,useRef,useState,type ReactNode} from 'react';
type Epoch={jd:number;band:string;mag:number;error:number|null};
const validJd=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&value>2400000&&value<2600000;
const validMagnitude=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&value>0&&value<40;
function validEpoch(value:unknown):value is Epoch{
 if(!value||typeof value!=='object')return false;
 const e=value as Epoch;
 return validJd(e.jd)&&['g','r','i'].includes(e.band)&&validMagnitude(e.mag)&&(e.error===null||(typeof e.error==='number'&&Number.isFinite(e.error)&&e.error>=0&&e.error<10));
}
export type Publication={id:string;object:string;author:string;palette:string[];phase:'COMPLETE'|'PARTIAL';outcome:string;publishedAt:string;observationJd?:number|null;facts?:string[];epochs?:Epoch[];checks:Array<{test:string;status:string}>};
const label:Record<string,string>={LIKELY_ARTIFACT:'Likely artifact',KNOWN_OBJECT:'Known object',WATCH:'Watch',FOLLOW_UP_CANDIDATE:'Follow-up candidate',INSUFFICIENT_EVIDENCE:'Insufficient evidence',BUDGET_EXHAUSTED:'Scientific check limit reached',MODEL_BUDGET_EXHAUSTED:'Model call limit reached'};
const testLabels:Record<string,string>={'photometry:epochs':'Photometry','photometry:onset':'Photometric history','photometry:color':'Color','stamps:subtraction':'Subtraction','stamps:morphology':'Image morphology','catalog:position':'Catalog position','catalog:association':'Catalog association','solar_system:motion':'Motion fit','solar_system:known_match':'Known solar-system match','multiwavelength:xray':'X-ray archive','multiwavelength:infrared':'Infrared archive','multiwavelength:ultraviolet':'Ultraviolet archive','multiwavelength:radio':'Radio archive'};
const statusLabels:Record<string,string>={COMPLETE:'Evidence checked',UNAVAILABLE:'Source unavailable',INVALID:'Evidence invalid',OUTSIDE_COVERAGE:'Outside coverage',INDETERMINATE:'Inconclusive'};
function valid(v:unknown):v is Publication{
 const x=v as Publication;
 return !!x&&typeof x==='object'&&/^[a-f0-9]{64}$/.test(x.id)&&/^ZTF[0-9]{2}[a-z]+$/i.test(x.object)&&/^[a-z0-9_]{3,24}$/.test(x.author)&&Array.isArray(x.palette)&&x.palette.length===3&&x.palette.every(c=>typeof c==='string'&&/^#[0-9a-f]{6}$/i.test(c))&&x.phase==='COMPLETE'&&Object.hasOwn(label,x.outcome)&&Number.isFinite(Date.parse(x.publishedAt))&&Array.isArray(x.checks)&&x.checks.every(c=>!!c&&Object.hasOwn(testLabels,c.test)&&Object.hasOwn(statusLabels,c.status))&&(x.observationJd===undefined||x.observationJd===null||validJd(x.observationJd))&&(x.facts===undefined||(Array.isArray(x.facts)&&x.facts.every(f=>typeof f==='string')))&&(x.epochs===undefined||(Array.isArray(x.epochs)&&x.epochs.length<=100&&x.epochs.every(validEpoch)));
}
export type WebPublicationState={items:Publication[];status:'loading'|'ready'|'error'|'stale'};
export function parseWebPublications(body:unknown):Publication[]{
 if(!body||typeof body!=='object'||!Array.isArray((body as {publications?:unknown}).publications))throw new Error('Public results unavailable');
 const items=(body as {publications:unknown[]}).publications;
 if(!items.every(valid))throw new Error('Public results unavailable');
 return items;
}
export function publicationUpdate(previous:WebPublicationState,items:Publication[]|null):WebPublicationState{
 return items===null?{items:previous.items,status:previous.status==='ready'||previous.status==='stale'?'stale':'error'}:{items,status:'ready'};
}
export async function fetchWebPublications(author:string|undefined,signal:AbortSignal,request:typeof fetch=fetch):Promise<Publication[]>{
 const endpoint='/api/v1/community/web-publications'+(author?'?author='+encodeURIComponent(author):'');
 const response=await request(endpoint,{credentials:'omit',headers:{accept:'application/json'},signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});
 if(!response.ok)throw new Error('Public results unavailable');
 return parseWebPublications(await response.json());
}
export async function fetchWebPublication(id:string,signal:AbortSignal,request:typeof fetch=fetch):Promise<Publication[]>{
 const response=await request('/api/v1/community/web-publications/'+encodeURIComponent(id),{credentials:'omit',headers:{accept:'application/json'},signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});
 if(response.status===404)return [];
 if(!response.ok)throw new Error('Public result unavailable');
 const items=parseWebPublications(await response.json());
 if(items.length!==1||items[0]?.id!==id)throw new Error('Public result unavailable');
 return items;
}
export function useWebPublications(author?:string,options:{active?:boolean;poll?:boolean;selectedId?:string|null}={}):WebPublicationState{
 const active=options.active!==false,poll=options.poll!==false,selectedId=options.selectedId??null;
 const enabled=active&&typeof document!=='undefined'&&document.documentElement.classList.contains('astragents-cloud-theme');
 const [state,setState]=useState<{author?:string;selectedId:string|null;value:WebPublicationState}>({author,selectedId,value:{items:[],status:'loading'}});
 useEffect(()=>{
  if(!enabled)return;
  const controller=new AbortController();let timer:number|undefined,loading=false;
  const clearTimer=()=>{if(timer!==undefined){window.clearTimeout(timer);timer=undefined;}};
  const load=async()=>{
   clearTimer();
   if(loading||controller.signal.aborted||(poll&&document.hidden))return;
   loading=true;
   let items:Publication[]|null=null;
   try{items=selectedId?await fetchWebPublication(selectedId,controller.signal):await fetchWebPublications(author,controller.signal);}catch{/* retain the last successful response for the same author */}
   finally{loading=false;}
   if(controller.signal.aborted)return;
   setState(previous=>({author,selectedId,value:publicationUpdate(previous.author===author&&previous.selectedId===selectedId?previous.value:{items:[],status:'loading'},items)}));
   if(poll&&!document.hidden)timer=window.setTimeout(load,30000);
  };
  const visible=()=>{if(document.hidden)clearTimer();else void load();};
  if(poll){document.addEventListener('visibilitychange',visible);window.addEventListener('online',visible);}
  void load();
  return()=>{controller.abort();clearTimer();if(poll){document.removeEventListener('visibilitychange',visible);window.removeEventListener('online',visible);}};
 },[author,enabled,poll,selectedId]);
 return !enabled?{items:[],status:'ready'}:state.author===author&&state.selectedId===selectedId?state.value:{items:[],status:'loading'};
}
export function WebPublicationStatus({status}:{status:WebPublicationState['status']}){
 if(status==='ready')return null;
 return <div role="status" className="community-availability-notice">{status==='loading'?'Loading published results…':status==='stale'?'Could not refresh published results. Showing the last successful update.':'Published results are temporarily unavailable. Please try again shortly.'}</div>;
}

const factLabels:Record<string,string>={TERMINAL_ARTIFACT:'Image measurements indicate an artifact.',EXPLANATORY_ASSOCIATION:'A catalog association explains the signal.',POSITIVE_SIGNAL:'A positive difference signal was measured.',TRIGGER_TRIPLET_PRESENT:'All three observation cutouts are available.',MOTION_STATIONARY_RELIABLE:'The measured position is consistent with a stationary source.',SSO_NO_ELIGIBLE_MATCH:'No eligible match was found in the queried solar-system catalog.'};
const observationDate=(jd:number)=>new Date((jd-2440587.5)*86400000).toISOString().slice(0,10);
export function plotDomain(min:number,max:number,minimumSpan:number):[number,number]{
 const padding=Math.max(0,minimumSpan-(max-min))/2;
 return [min-padding,max+padding];
}
function axisTime(jd:number,span:number){
 const text=new Date((jd-2440587.5)*86400000).toISOString();
 return span<1?text.slice(0,16).replace('T',' '):text.slice(0,10);
}
function LightCurve({epochs}:{epochs:Epoch[]}){
 const [band,setBand]=useState('all');
 const data=epochs.filter(e=>band==='all'||e.band===band);
 if(!epochs.length)return null;
 const [x0,x1]=plotDomain(Math.min(...epochs.map(e=>e.jd)),Math.max(...epochs.map(e=>e.jd)),0.01);
 const [y0,y1]=plotDomain(Math.min(...epochs.map(e=>e.mag-(e.error??0))),Math.max(...epochs.map(e=>e.mag+(e.error??0))),0.1);
 const x=(jd:number)=>52+480*(jd-x0)/(x1-x0);
 const y=(mag:number)=>22+130*(mag-y0)/(y1-y0);
 const colors:Record<string,string>={g:'#92c99b',r:'#e6a084',i:'#b1a1df'};
 return <section className="object-lightcurve"><div className="object-section-heading"><h3>Light curve</h3><div className="object-band-filter" aria-label="Filter band">{['all','g','r','i'].filter(b=>b==='all'||epochs.some(e=>e.band===b)).map(b=><button key={b} type="button" aria-pressed={band===b} onClick={()=>setBand(b)}>{b==='all'?'All':b}</button>)}</div></div><svg className="object-curve" viewBox="0 0 560 190" role="img" aria-label="Selected positive difference magnitude measurements by time"><path d="M52 16V156H532" fill="none" stroke="#555c65"/>{[0,0.5,1].map(t=><g key={t}><path d={`M52 ${22+130*t}H532`} stroke="#30353c" strokeDasharray="3 4"/><text x="43" y={26+130*t} textAnchor="end">{(y0+(y1-y0)*t).toFixed(1)}</text></g>)}{data.map((e,i)=><g key={i} fill={colors[e.band]}><title>{`${axisTime(e.jd,x1-x0)} UTC · ${e.band} · ${e.mag.toFixed(3)} mag${e.error===null?'':` ± ${e.error.toFixed(3)}`}`}</title>{e.error!==null&&<path d={`M${x(e.jd)} ${y(e.mag-e.error)}V${y(e.mag+e.error)}`} stroke={colors[e.band]}/>}<circle cx={x(e.jd)} cy={y(e.mag)} r="4"/></g>)}<text x="52" y="177">{axisTime(x0,x1-x0)}</text><text x="532" y="177" textAnchor="end">{axisTime(x1,x1-x0)}</text></svg><small>Selected positive difference detections · magnitude (lower is brighter). Not a complete light curve.</small></section>
}
function EvidenceImage({url,label}:{url:string;label:string}){const [failed,setFailed]=useState(false);return <figure>{failed?<span className="feed-science-unavailable">Unavailable</span>:<img src={url} alt={label+' cutout'} loading="lazy" onError={()=>setFailed(true)}/>}<figcaption>{label}</figcaption></figure>}
export function publicPublicationPath(id:string):string {
 return '/feed?'+new URLSearchParams({publication:id}).toString();
}
export function selectedPublicationId(search:string):string|null{
 const id=new URLSearchParams(search).get('publication');
 return id&&/^[a-f0-9]{64}$/.test(id)?id:null;
}
export function matchPublications(items:Publication[],query:string):Publication[]{
 const q=query.trim().toLowerCase().replace(/^@/,'');
 if(!q)return [];
 return items.filter(p=>p.object.toLowerCase().includes(q)||p.author.toLowerCase().includes(q)).slice(0,6);
}
export function WebPublicationTile({publication:p}:{publication:Publication}){
 const [failed,setFailed]=useState(false);
 const imageUrl='/api/v1/community/web-publications/'+p.id+'/images/difference?'+new URLSearchParams({author:p.author,object:p.object}).toString();
 return <a className="result-tile web-publication-tile" href={publicPublicationPath(p.id)} aria-label={`Open ${p.object}: ${label[p.outcome]}`}>
  {failed?<span className="result-image-unavailable">Image unavailable</span>:<img src={imageUrl} alt={`Difference cutout for ${p.object}`} loading="lazy" decoding="async" onError={()=>setFailed(true)}/>}
  <span className="result-overlay"><span className="status-pill">{label[p.outcome]}</span><strong>{p.object}</strong></span>
 </a>;
}

function PublicationPost({p,renderAvatar,initiallyOpen=false}:{p:Publication;renderAvatar?:(palette:string[])=>ReactNode;initiallyOpen?:boolean}){
 const [difference,setDifference]=useState(false),[expanded,setExpanded]=useState(initiallyOpen),[imageError,setImageError]=useState(false);
 const anchor=useRef<HTMLElement>(null);
 useEffect(()=>{if(initiallyOpen){anchor.current?.scrollIntoView({block:'start'});anchor.current?.focus({preventScroll:true});}},[initiallyOpen]);
 const url=(plane:string)=>'/api/v1/community/web-publications/'+p.id+'/images/'+plane+'?'+new URLSearchParams({author:p.author,object:p.object}).toString();
 const imageUrl=url(difference?'difference':'science');
 const age=Math.max(0,Math.floor((Date.now()-Date.parse(p.publishedAt))/60000));
 const ageLabel=age<60?age+'m ago':age<1440?Math.floor(age/60)+'h ago':Math.floor(age/1440)+'d ago';
 const summary:Record<string,string>={LIKELY_ARTIFACT:'The signal is most consistent with an imaging artifact.',KNOWN_OBJECT:'The signal is consistent with a known astronomical source.',WATCH:'The optical change remains interesting, but its cause is still uncertain.',FOLLOW_UP_CANDIDATE:'The optical change warrants another independent look.'};
 return <article ref={anchor} tabIndex={initiallyOpen?-1:undefined} id={'publication-'+p.id} className={`feed-post ${expanded?'object-open':''}`} key={p.id}>
  <div className="feed-science-image">
    <button type="button" className="feed-image-open" onClick={()=>setExpanded(v=>!v)} aria-label={'Open evidence for '+p.object}>
      {!imageError?<img src={imageUrl} alt={(difference?'Difference':'Science')+' cutout for '+p.object} loading="lazy" decoding="async" onError={()=>setImageError(true)}/>:<span className="feed-science-unavailable">Image unavailable</span>}
    </button>
    <button type="button" className="feed-image-toggle" aria-pressed={difference} onClick={()=>{setImageError(false);setDifference(v=>!v);}}>{difference?'Science':'Difference'}</button>
  </div>
  <div className="feed-post-body">
    <header className="feed-post-head"><div className="feed-object-meta"><button type="button" className="feed-object-head" onClick={()=>setExpanded(v=>!v)}><strong>{p.object}</strong></button><span className="feed-post-age">{ageLabel}</span></div><button type="button" className="round-action feed-open-action" aria-label={'Open report for '+p.object} aria-expanded={expanded} onClick={()=>setExpanded(v=>!v)}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M5 12h14m-6-6 6 6-6 6"/></svg></button></header>
    <div className="feed-result-copy"><h2>{summary[p.outcome]??label[p.outcome]}</h2></div>
    <footer className="feed-action-row"><div className="feed-verified"><a className="web-publication-author-avatar" aria-label={'Profile '+p.author} href={'/@'+encodeURIComponent(p.author)} style={{background:`conic-gradient(${p.palette[0]},${p.palette[1]},${p.palette[2]},${p.palette[0]})`}}>{renderAvatar?.(p.palette)}</a><div className="feed-analysis-copy"><div className="feed-analysis-primary"><a href={'/@'+encodeURIComponent(p.author)}>@{p.author}</a> · <span>AI assessment</span></div></div></div></footer>
  </div>
    {expanded&&<div className="web-publication-checks object-expanded"><header className="object-section-heading"><h3>Evidence</h3>{p.observationJd&&<small>Observed {observationDate(p.observationJd)} UTC</small>}</header>
    {p.facts?.some(f=>factLabels[f]&&f!=='TRIGGER_TRIPLET_PRESENT')&&<ul className="object-findings">{p.facts.filter(f=>factLabels[f]&&f!=='TRIGGER_TRIPLET_PRESENT').map(f=><li key={f}>{factLabels[f]}</li>)}</ul>}
    <div className="object-triplet">{[['science','Science'],['template','Reference'],['difference','Difference']].map(([plane,label])=><EvidenceImage key={plane} url={url(plane)} label={label}/>)}</div>
    <LightCurve epochs={Array.isArray(p.epochs)?p.epochs:[]}/>
    <a className="object-source-link" href={'https://alerce.online/object/'+encodeURIComponent(p.object)} target="_blank" rel="noreferrer">Explore source in ALeRCE ↗</a>
    <details className="object-more"><summary>Scientific checks & limitations</summary><ul>{p.checks.map((c,i)=><li key={i}><span>{testLabels[c.test]}</span><span>{statusLabels[c.status]}</span></li>)}</ul><p>AI assessment; independent astronomical confirmation has not been established.</p></details>
    </div>}
 </article>;
}
export function WebPublications({items,renderAvatar,selectedId=null}:{items:Publication[];renderAvatar?:(palette:string[])=>ReactNode;selectedId?:string|null}){
 if(!items.length)return null;
 return <section className="feed-stream web-publication-list" aria-label="Browser research publications">{items.map(p=><PublicationPost p={p} key={p.id} renderAvatar={renderAvatar} initiallyOpen={p.id===selectedId}/>)}</section>;
}
