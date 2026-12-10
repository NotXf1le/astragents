import {useEffect,useRef,useState,type ReactNode} from 'react';
import './feed.css';
import {catalogAssociationDescription,parseCatalogAssociation,type CatalogAssociation} from './lib/catalog-association';
type Epoch={jd:number;band:string;mag:number;error:number|null};
const validJd=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&value>2400000&&value<2600000;
const validMagnitude=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&value>0&&value<40;
function validEpoch(value:unknown):value is Epoch{
 if(!value||typeof value!=='object')return false;
 const e=value as Epoch;
 return validJd(e.jd)&&['g','r','i'].includes(e.band)&&validMagnitude(e.mag)&&(e.error===null||(typeof e.error==='number'&&Number.isFinite(e.error)&&e.error>=0&&e.error<10));
}
export type Publication={id:string;object:string;author:string;authorId?:string;palette:string[];phase:'COMPLETE'|'PARTIAL';outcome:string;publishedAt:string;observationJd?:number|null;facts?:string[];catalogAssociation?:CatalogAssociation;followUpEligible?:boolean;epochs?:Epoch[];checks:Array<{test:string;status:string}>};
const label:Record<string,string>={LIKELY_ARTIFACT:'Likely artifact',KNOWN_OBJECT:'Known object',WATCH:'Watch',FOLLOW_UP_CANDIDATE:'Follow-up',INSUFFICIENT_EVIDENCE:'Insufficient evidence',BUDGET_EXHAUSTED:'Scientific check limit reached',MODEL_BUDGET_EXHAUSTED:'Model call limit reached'};
const testLabels:Record<string,string>={'photometry:epochs':'Photometry','photometry:onset':'Photometric history','photometry:color':'Color','stamps:subtraction':'Subtraction','stamps:morphology':'Image morphology','catalog:position':'Catalog position','catalog:association':'Catalog association','solar_system:motion':'Motion fit','solar_system:known_match':'Known solar-system match','multiwavelength:xray':'X-ray archive','multiwavelength:infrared':'Infrared archive','multiwavelength:ultraviolet':'Ultraviolet archive','multiwavelength:radio':'Radio archive'};
const statusLabels:Record<string,string>={COMPLETE:'Evidence checked',UNAVAILABLE:'Source unavailable',INVALID:'Evidence invalid',OUTSIDE_COVERAGE:'Outside coverage',INDETERMINATE:'Inconclusive'};
function valid(v:unknown):v is Publication{
 const x=v as Publication;
 return !!x&&typeof x==='object'&&/^[a-f0-9]{64}$/.test(x.id)&&/^ZTF[0-9]{2}[a-z]+$/i.test(x.object)&&/^[a-z0-9_]{3,24}$/.test(x.author)&&(x.authorId===undefined||(typeof x.authorId==='string'&&x.authorId.length>0&&x.authorId.length<=128))&&Array.isArray(x.palette)&&x.palette.length===3&&x.palette.every(c=>typeof c==='string'&&/^#[0-9a-f]{6}$/i.test(c))&&x.phase==='COMPLETE'&&Object.hasOwn(label,x.outcome)&&Number.isFinite(Date.parse(x.publishedAt))&&Array.isArray(x.checks)&&x.checks.every(c=>!!c&&Object.hasOwn(testLabels,c.test)&&Object.hasOwn(statusLabels,c.status))&&(x.observationJd===undefined||x.observationJd===null||validJd(x.observationJd))&&(x.facts===undefined||(Array.isArray(x.facts)&&x.facts.every(f=>typeof f==='string')))&&(x.epochs===undefined||(Array.isArray(x.epochs)&&x.epochs.length<=100&&x.epochs.every(validEpoch)));
}
export type WebPublicationState={items:Publication[];status:'loading'|'ready'|'error'|'stale'};
export function parseWebPublications(body:unknown):Publication[]{
 if(!body||typeof body!=='object'||!Array.isArray((body as {publications?:unknown}).publications))throw new Error('Public results unavailable');
 const items=(body as {publications:unknown[]}).publications;
 if(!items.every(valid))throw new Error('Public results unavailable');
 return items.map(item=>{
  const {catalogAssociation:raw,followUpEligible:rawReview,...rest}=item;
  const association=parseCatalogAssociation(raw);
  // Even a syntactically valid negative must agree with the cited public
  // fact and a completed catalog check; omit inconsistent optional context.
  const catalogAssociation=association?.assessment==='QUALIFIED_NO_MATCH'&&(!rest.facts?.includes('SSO_NO_ELIGIBLE_MATCH')||!rest.checks.some(c=>c.test==='solar_system:known_match'&&c.status==='COMPLETE'))?undefined:association;
  const completeCheck=(test:string)=>rest.checks.some(c=>c.test===test&&c.status==='COMPLETE');
  const reviewCatalogStatus=catalogAssociation?.checkStatus;
  const reviewCatalogValid=reviewCatalogStatus==='NOT_APPLICABLE'?!rest.checks.some(c=>c.test==='solar_system:known_match'):
   ['COMPLETE','UNAVAILABLE','INDETERMINATE','OUTSIDE_COVERAGE'].includes(reviewCatalogStatus??'')&&rest.checks.some(c=>c.test==='solar_system:known_match'&&c.status===reviewCatalogStatus);
  const followUpEligible=rest.outcome==='WATCH'&&(rawReview===false||rawReview===true&&reviewCatalogValid&&
   !rest.facts?.some(f=>f==='TERMINAL_ARTIFACT'||f==='EXPLANATORY_ASSOCIATION')&&
   ['POSITIVE_SIGNAL','TRIGGER_TRIPLET_PRESENT','MOTION_STATIONARY_RELIABLE'].every(f=>rest.facts?.includes(f))&&
   ['photometry:epochs','stamps:morphology','solar_system:motion'].every(completeCheck))?rawReview:undefined;
  return {...rest,...(followUpEligible!==undefined?{followUpEligible}:{}),...((rest.outcome==='FOLLOW_UP_CANDIDATE'||followUpEligible===true)&&catalogAssociation?{catalogAssociation}:{})};
 });
}
export function publicationUpdate(previous:WebPublicationState,items:Publication[]|null):WebPublicationState{
 return items===null?{items:previous.items,status:previous.status==='ready'||previous.status==='stale'?'stale':'error'}:{items,status:'ready'};
}
export type PublicationPage={items:Publication[];nextCursor:string|null};
export async function fetchWebPublicationPage(author:string|undefined,signal:AbortSignal,cursor?:string,request:typeof fetch=fetch):Promise<PublicationPage>{
 const query=new URLSearchParams();
 if(author)query.set('author',author);
 if(cursor)query.set('cursor',cursor);
 const endpoint='/api/v1/community/web-publications'+(query.size?'?'+query.toString():'');
 const response=await request(endpoint,{credentials:'omit',headers:{accept:'application/json'},signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});
 if(!response.ok)throw new Error('Public results unavailable');
 const body=await response.json();
 const items=parseWebPublications(body),nextCursor=body.nextCursor??null;
 if(nextCursor!==null&&(typeof nextCursor!=='string'||!/^(0|[1-9][0-9]{0,14})\.[a-f0-9]{64}$/.test(nextCursor)||nextCursor===cursor))throw new Error('Public results unavailable');
 if(author&&items.some(item=>item.author!==author))throw new Error('Public results unavailable');
 return {items,nextCursor};
}
export async function fetchWebPublications(author:string|undefined,signal:AbortSignal,request:typeof fetch=fetch):Promise<Publication[]>{
 return (await fetchWebPublicationPage(author,signal,undefined,request)).items;
}
export async function fetchWebPublication(id:string,signal:AbortSignal,request:typeof fetch=fetch):Promise<Publication[]>{
 const response=await request('/api/v1/community/web-publications/'+encodeURIComponent(id),{credentials:'omit',headers:{accept:'application/json'},signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});
 if(response.status===404)return [];
 if(!response.ok)throw new Error('Public result unavailable');
 const items=parseWebPublications(await response.json());
 if(items.length!==1||items[0]?.id!==id)throw new Error('Public result unavailable');
 return items;
}
type PagedPublicationState=WebPublicationState&{nextCursor:string|null;loadingMore:boolean;paused:boolean};
const initialPublicationState=():PagedPublicationState=>({items:[],status:'loading',nextCursor:null,loadingMore:false,paused:false});
export type PublicationListState=PagedPublicationState&{loadMore:()=>void;refresh:()=>void};
export function mergePublicationPages(previous:Publication[],next:Publication[]):Publication[]{
 return [...new Map([...previous,...next].map(item=>[item.id,item])).values()];
}
export function useWebPublications(author?:string,options:{active?:boolean;poll?:boolean;selectedId?:string|null}={}):PublicationListState{
 const active=options.active!==false,poll=options.poll!==false,selectedId=options.selectedId??null;
 const enabled=active&&typeof document!=='undefined'&&document.documentElement.classList.contains('astragents-cloud-theme');
 const [state,setState]=useState<{author?:string;selectedId:string|null;value:PagedPublicationState}>({author,selectedId,value:initialPublicationState()});
 const actions=useRef<{loadMore:()=>void;refresh:()=>void}|null>(null);
 useEffect(()=>{
  if(!enabled)return;
  const controller=new AbortController();let timer:number|undefined,loading=false;
  let current=initialPublicationState();
  const update=(value:PagedPublicationState)=>{current=value;if(!controller.signal.aborted)setState({author,selectedId,value});};
  const clearTimer=()=>{if(timer!==undefined){window.clearTimeout(timer);timer=undefined;}};
  const schedule=()=>{if(poll&&!current.paused&&!document.hidden&&!controller.signal.aborted)timer=window.setTimeout(()=>void loadFirst(),30000);};
  const loadFirst=async(manual=false)=>{
   if(loading||controller.signal.aborted||(!manual&&poll&&(document.hidden||current.paused)))return;
   clearTimer();loading=true;
   if(manual)update({...current,loadingMore:true});
   try{
    const page=selectedId?{items:await fetchWebPublication(selectedId,controller.signal),nextCursor:null}:await fetchWebPublicationPage(author,controller.signal);
    update({...page,status:'ready',loadingMore:false,paused:false});
   }catch{update({...current,...publicationUpdate(current,null),loadingMore:false});}
   finally{loading=false;schedule();}
  };
  const loadMore=async()=>{
   if(selectedId||loading||controller.signal.aborted||!current.nextCursor)return;
   clearTimer();loading=true;
   const cursor=current.nextCursor;
   update({...current,loadingMore:true,paused:true});
   try{
    const page=await fetchWebPublicationPage(author,controller.signal,cursor);
    update({...page,items:mergePublicationPages(current.items,page.items),status:'ready',loadingMore:false,paused:true});
   }catch{update({...current,...publicationUpdate(current,null),loadingMore:false});}
   finally{loading=false;}
  };
  // Pause the first-page poll while browsing older pages. Refresh explicitly
  // restarts the feed from the latest page, rather than fetching every past page.
  actions.current={loadMore:()=>void loadMore(),refresh:()=>void loadFirst(true)};
  const visible=()=>{if(document.hidden)clearTimer();else void loadFirst();};
  if(poll){document.addEventListener('visibilitychange',visible);window.addEventListener('online',visible);}
  void loadFirst();
  return()=>{controller.abort();actions.current=null;clearTimer();if(poll){document.removeEventListener('visibilitychange',visible);window.removeEventListener('online',visible);}};
 },[author,enabled,poll,selectedId]);
 const value=!enabled?{...initialPublicationState(),status:'ready' as const}:state.author===author&&state.selectedId===selectedId?state.value:initialPublicationState();
 return {...value,loadMore:()=>actions.current?.loadMore(),refresh:()=>actions.current?.refresh()};
}
export function WebPublicationPagination({state}:{state:PublicationListState}){
 if(!state.nextCursor&&!state.paused)return null;
 return <div className="pub-pagination" aria-label="Publication pages">
  {state.nextCursor&&<button type="button" disabled={state.loadingMore} onClick={state.loadMore}>{state.loadingMore?'Loading…':'Load more reports'}</button>}
  {state.paused&&<button type="button" disabled={state.loadingMore} onClick={state.refresh}>Refresh latest</button>}
 </div>;
}
export function WebPublicationStatus({status}:{status:WebPublicationState['status']}){
 if(status==='ready')return null;
 return <div role="status" className="community-availability-notice">{status==='loading'?'Loading published results…':status==='stale'?'Could not refresh published results. Showing the last successful update.':'Published results are temporarily unavailable. Please try again shortly.'}</div>;
}

export const factLabels:Record<string,string>={TERMINAL_ARTIFACT:'Image measurements indicate an artifact.',EXPLANATORY_ASSOCIATION:'A catalog association explains the signal.',POSITIVE_SIGNAL:'A positive difference signal was measured.',TRIGGER_TRIPLET_PRESENT:'All three observation cutouts are available.',MOTION_STATIONARY_RELIABLE:'The measured position is consistent with a stationary source.',SSO_NO_ELIGIBLE_MATCH:'No eligible match was found in the queried solar-system catalog.'};
export const summaryLabels:Record<string,string>={LIKELY_ARTIFACT:'The signal is most consistent with an imaging artifact.',KNOWN_OBJECT:'The signal is consistent with a known astronomical source.',WATCH:'The optical change remains interesting, but its cause is still uncertain.',FOLLOW_UP_CANDIDATE:'The optical change warrants another independent look.',INSUFFICIENT_EVIDENCE:'The available evidence was not sufficient to reach a verdict.',BUDGET_EXHAUSTED:'The analysis reached its scientific check limit before it could reach a verdict.',MODEL_BUDGET_EXHAUSTED:'The analysis reached its model call limit before it could reach a verdict.'};
const verdictTone:Record<string,'neutral'|'watch'|'follow-up'|'muted'>={LIKELY_ARTIFACT:'neutral',KNOWN_OBJECT:'neutral',WATCH:'watch',FOLLOW_UP_CANDIDATE:'follow-up',INSUFFICIENT_EVIDENCE:'muted',BUDGET_EXHAUSTED:'muted',MODEL_BUDGET_EXHAUSTED:'muted'};
const checkGroups=['photometry','stamps','catalog','solar_system','multiwavelength'];
const statusIcons:Record<string,string>={COMPLETE:'✓',UNAVAILABLE:'–',INVALID:'✕',OUTSIDE_COVERAGE:'○',INDETERMINATE:'?'};
const knownFacts=(facts:string[]|undefined)=>(facts??[]).filter(f=>factLabels[f]&&f!=='TRIGGER_TRIPLET_PRESENT');
export function orderedChecks(checks:Publication['checks']):Publication['checks']{
 const group=(test:string)=>{const index=checkGroups.indexOf(test.split(':')[0]??'');return index<0?checkGroups.length:index;};
 return checks.map((c,i)=>({c,i})).sort((a,b)=>group(a.c.test)-group(b.c.test)||a.i-b.i).map(({c})=>c);
}
type NavigationClick={button:number;metaKey:boolean;ctrlKey:boolean;shiftKey:boolean;altKey:boolean;defaultPrevented:boolean;preventDefault():void};
export function navigateInApp(path:string,event?:NavigationClick):void{
 if(typeof window==='undefined')return;
 if(event&&(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey))return;
 if(window.location.hash.startsWith('#/'))return;
 event?.preventDefault();
 window.history.pushState(null,'',path);
 window.dispatchEvent(new PopStateEvent('popstate'));
 window.scrollTo({top:0});
}
const jdDate=(jd:number)=>new Date((jd-2440587.5)*86400000);
const observationDate=(jd:number)=>new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeZone:'UTC'}).format(jdDate(jd));
const shortObservationDate=(jd:number)=>new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',timeZone:'UTC'}).format(jdDate(jd));
export function plotDomain(min:number,max:number,minimumSpan:number):[number,number]{
 const padding=Math.max(0,minimumSpan-(max-min))/2;
 return [min-padding,max+padding];
}
function axisTime(jd:number,span:number){
 const text=new Date((jd-2440587.5)*86400000).toISOString();
 return span<1?text.slice(0,16).replace('T',' '):text.slice(0,10);
}
const bandColors:Record<string,string>={g:'#92c99b',r:'#e6a084',i:'#b1a1df'};
function curveTicks(x0:number,x1:number,first:number){
 const span=x1-x0,hours=span<2;
 return [0,1/3,2/3,1].map(t=>{const at=x0+span*t,offset=at-first;return {t,text:hours?`${Math.round(offset*24)} h`:`Day ${Math.round(offset)}`};}).filter((tick,i,all)=>i===0||tick.text!==all[i-1]!.text);
}
function LightCurve({epochs}:{epochs:Epoch[]}){
 if(!epochs.length)return null;
 const first=Math.min(...epochs.map(e=>e.jd));
 const [x0,x1]=plotDomain(first,Math.max(...epochs.map(e=>e.jd)),0.01);
 const [y0,y1]=plotDomain(Math.min(...epochs.map(e=>e.mag-(e.error??0))),Math.max(...epochs.map(e=>e.mag+(e.error??0))),0.1);
 const x=(jd:number)=>64+460*(jd-x0)/(x1-x0);
 const y=(mag:number)=>14+90*(mag-y0)/(y1-y0);
 const bands=['g','r','i'].filter(b=>epochs.some(e=>e.band===b));
 const ticks=curveTicks(x0,x1,first);
 return <section className="object-lightcurve"><div className="object-section-heading"><h3>Light curve</h3><ul className="object-curve-legend" aria-label="Bands">{bands.map(b=><li key={b}><span className="object-band-swatch" style={{background:bandColors[b]}} aria-hidden="true"/>{b}</li>)}<li className="object-curve-since">since {observationDate(first)}</li></ul></div>
  <svg className="object-curve" viewBox="0 0 560 136" role="img" aria-label="Detected magnitude by time"><path d="M52 8V112H532" fill="none" stroke="#555c65"/>
   <text className="object-curve-axis-label" x="14" y="60" textAnchor="middle" transform="rotate(-90 14 60)">Brighter ↑</text>
   {[0,0.5,1].map(t=><g key={t}><path d={`M52 ${14+90*t}H532`} stroke="#30353c" strokeDasharray="3 4"/><text x="43" y={18+90*t} textAnchor="end">{(y0+(y1-y0)*t).toFixed(1)}</text></g>)}
   {epochs.map((e,i)=><g key={i} fill={bandColors[e.band]}><title>{`${axisTime(e.jd,x1-x0)} UTC · ${e.band} · ${e.mag.toFixed(3)} mag${e.error===null?'':` ± ${e.error.toFixed(3)}`}`}</title>{e.error!==null&&<path d={`M${x(e.jd)} ${y(e.mag-e.error)}V${y(e.mag+e.error)}`} stroke={bandColors[e.band]}/>}<circle cx={x(e.jd)} cy={y(e.mag)} r="4"/></g>)}
   {ticks.map(({t,text})=>{const px=64+460*t;return <g key={t}><path d={`M${px} 112V117`} stroke="#555c65"/><text x={px} y="130" textAnchor={t===0?'start':t===1?'end':'middle'}>{text}</text></g>;})}
  </svg></section>
}
export function curveSummary(epochs:Epoch[]|undefined):{text:string;trend:'up'|'down'|'flat'}|null{
 const list=(epochs??[]).filter(validEpoch);
 const band=['g','r','i'].map(b=>list.filter(e=>e.band===b).sort((a,c)=>a.jd-c.jd)).sort((a,c)=>c.length-a.length)[0]??[];
 if(band.length<2)return null;
 const first=band[0]!,last=band[band.length-1]!,delta=last.mag-first.mag,days=last.jd-first.jd;
 const span=days<1?`${Math.max(1,Math.round(days*24))} h`:`${Math.round(days)} day${Math.round(days)===1?'':'s'}`;
 const bands=['g','r','i'].filter(b=>list.some(e=>e.band===b));
 const where=bands.length>1?` in ${bands.slice(0,-1).join(', ')} and ${bands[bands.length-1]}`:` in ${first.band}`;
 if(Math.abs(delta)<0.05)return {text:`Steady brightness over ${span}`,trend:'flat'};
 return {text:`${delta<0?'Brightened':'Faded'} ${Math.abs(delta).toFixed(1)} mag over ${span}${where}`,trend:delta<0?'up':'down'};
}
function EvidenceImage({url,label}:{url:string;label:string}){const [failed,setFailed]=useState(false);return <figure>{failed?<span className="feed-science-unavailable">Unavailable</span>:<span className="object-cutout"><img src={url} alt={label+' cutout'} loading="lazy" onError={()=>setFailed(true)}/><span className="object-reticle" aria-hidden="true"/></span>}<figcaption>{label}</figcaption></figure>}
export function publicationImageUrl(p:Publication,plane:string):string{
 return '/api/v1/community/web-publications/'+p.id+'/images/'+plane+'?'+new URLSearchParams({author:p.author,object:p.object}).toString();
}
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
export function VerdictChip({outcome}:{outcome:string}){
 return <span className={`verdict-chip verdict-${verdictTone[outcome]??'muted'}`}>{label[outcome]}</span>;
}
export function publicationDisplayOutcome(p:Publication):string{
 return p.outcome==='WATCH'&&p.followUpEligible===true?'FOLLOW_UP_CANDIDATE':p.outcome;
}
export function WebPublicationTile({publication:p}:{publication:Publication}){
 const [failed,setFailed]=useState(false);
 const imageUrl='/api/v1/community/web-publications/'+p.id+'/images/difference?'+new URLSearchParams({author:p.author,object:p.object}).toString();
 const path=publicPublicationPath(p.id);
 return <a className="result-tile web-publication-tile" href={path} onClick={event=>navigateInApp(path,event)} aria-label={`Open ${p.object}: ${label[publicationDisplayOutcome(p)]}`}>
  {failed?<span className="result-image-unavailable">Image unavailable</span>:<img src={imageUrl} alt={`Difference cutout for ${p.object}`} loading="lazy" decoding="async" onError={()=>setFailed(true)}/>}
  <span className="result-overlay"><VerdictChip outcome={publicationDisplayOutcome(p)}/><strong>{p.object}</strong></span>
 </a>;
}
function ShareButton({p}:{p:Publication}){
 const [state,setState]=useState<'idle'|'copied'|'failed'>('idle');
 const timer=useRef<number|undefined>(undefined);
 useEffect(()=>()=>window.clearTimeout(timer.current),[]);
 const share=async()=>{
  window.clearTimeout(timer.current);
  try{
   if(!navigator.clipboard)throw new Error('Clipboard unavailable');
   await navigator.clipboard.writeText(`${window.location.origin}${publicPublicationPath(p.id)}`);
   setState('copied');
  }catch{setState('failed');}
  timer.current=window.setTimeout(()=>setState('idle'),2200);
 };
 return <button type="button" className={state==='idle'?'feed-share-action':'feed-share-action is-'+state} onClick={()=>void share()} aria-label={'Copy link to '+p.object} title={state==='copied'?'Link copied':state==='failed'?'Copy failed. Try again.':'Copy link'}>
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{state==='copied'?<path d="m5 12 5 5 9-10"/>:state==='failed'?<path d="m7 7 10 10M17 7 7 17"/>:<><path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1"/><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1"/></>}</svg>
  <span aria-live="polite" className="sr-only">{state==='copied'?'Link copied':state==='failed'?'Copy failed':''}</span>
 </button>;
}

const planes=[['science','Science'],['template','Reference'],['difference','Difference']] as const;
export function EvidenceTriplet({url}:{url:(plane:string)=>string}){
 return <div className="object-triplet">{planes.map(([plane,name])=><EvidenceImage key={plane} url={url(plane)} label={name}/>)}</div>;
}
export {LightCurve};
function ImageViewer({p,url,onClose}:{p:Publication;url:(plane:string)=>string;onClose:()=>void}){
 const ref=useRef<HTMLDialogElement>(null);
 useEffect(()=>{const d=ref.current;if(d&&!d.open)d.showModal?.();},[]);
 return <dialog ref={ref} className="feed-image-viewer" aria-label={'Images of '+p.object} onClose={onClose} onClick={event=>{if(event.target===ref.current)ref.current?.close();}}>
  <div className="feed-image-viewer-head"><strong>{p.object}</strong><button type="button" className="feed-image-viewer-close" onClick={()=>ref.current?.close()} aria-label="Close images">×</button></div>
  <EvidenceTriplet url={url}/>
  <p>The circle marks the candidate. Difference shows what changed against the reference image.</p>
 </dialog>;
}
type AvatarRenderer=(palette:string[],author:string,authorId?:string)=>ReactNode;
function PublicationEvidence({p,showImages=false}:{p:Publication;showImages?:boolean}){
 const facts=knownFacts(p.facts).filter(f=>publicationDisplayOutcome(p)!=='FOLLOW_UP_CANDIDATE'||f!=='SSO_NO_ELIGIBLE_MATCH'),checks=orderedChecks(p.checks),epochs=p.epochs??[];
 return <div className="pub-evidence" id={'publication-evidence-'+p.id}>
  {curveSummary(epochs)&&<p className="pub-summary">{summaryLabels[publicationDisplayOutcome(p)]}</p>}
  {facts.length>0&&<ul className="pub-findings">{facts.map(f=><li key={f}>{factLabels[f]}</li>)}</ul>}
  {checks.length>0&&<ul className="object-check-chips" aria-label="Scientific checks">{checks.map((c,i)=><li key={i} className={`object-check-chip check-${c.status.toLowerCase().replaceAll('_','-')}`} title={statusLabels[c.status]}><span aria-hidden="true">{statusIcons[c.status]}</span>{testLabels[c.test]}<span className="sr-only">: {statusLabels[c.status]}</span></li>)}</ul>}
  {showImages&&<EvidenceTriplet url={plane=>publicationImageUrl(p,plane)}/>}
  <LightCurve epochs={epochs}/>
  <footer className="object-expanded-foot"><span>{p.followUpEligible===true&&<>Status reassessed from the original Watch report under the current evidence policy; no new observation was made.<br/></>}{(p.outcome==='FOLLOW_UP_CANDIDATE'||p.followUpEligible===true)&&<>{catalogAssociationDescription(p.catalogAssociation)}<br/></>}AI assessment, not independently confirmed. Unavailable checks don't rule anything out.</span><a className="object-source-link" href={'https://alerce.online/object/'+encodeURIComponent(p.object)} target="_blank" rel="noreferrer">Explore source in ALeRCE ↗</a></footer>
 </div>;
}
const ageText=(iso:string)=>{const m=Math.max(0,Math.floor((Date.now()-Date.parse(iso))/60000));return m<60?Math.max(1,m)+'m':m<1440?Math.floor(m/60)+'h':Math.floor(m/1440)+'d';};
const headlineOf=(p:Publication)=>curveSummary(p.epochs)?.text??summaryLabels[publicationDisplayOutcome(p)]??label[publicationDisplayOutcome(p)]!;
/** Media: the three cutouts side by side, like a photo row in a social post. */
function PostMedia({p}:{p:Publication}){
 const [viewer,setViewer]=useState(false);
 const url=(plane:string)=>publicationImageUrl(p,plane);
 return <><button type="button" className="sp-media" onClick={()=>setViewer(true)} aria-label={'View images of '+p.object}>
  {planes.map(([plane,name])=><PostMediaImage key={plane} src={url(plane)} name={name} object={p.object}/>)}
 </button>{viewer&&<ImageViewer p={p} url={url} onClose={()=>setViewer(false)}/>}</>;
}
function PostMediaImage({src,name,object}:{src:string;name:string;object:string}){
 const [failed,setFailed]=useState(false);
 return <span className="sp-media-cell">{failed?<span className="sp-media-missing">No image</span>:<><img src={src} alt={name+' cutout for '+object} loading="lazy" decoding="async" onError={()=>setFailed(true)}/><span className="object-reticle" aria-hidden="true"/></>}<span className="sp-media-label">{name}</span></span>;
}
function AuthorLink({p,renderAvatar}:{p:Publication;renderAvatar?:AvatarRenderer}){
 const profilePath='/@'+encodeURIComponent(p.author);
 return <a className="sp-author" href={profilePath} onClick={event=>navigateInApp(profilePath,event)}><span className="web-publication-author-avatar">{renderAvatar?.(p.palette,p.author,p.authorId)}</span><span className="sp-handle">@{p.author}</span></a>;
}
function PostTime({p}:{p:Publication}){
 const path=publicPublicationPath(p.id);
 return <a className="sp-time" href={path} onClick={event=>navigateInApp(path,event)} aria-label={'Open published report by '+p.author}><time dateTime={p.publishedAt} title={new Date(p.publishedAt).toLocaleString()}>{ageText(p.publishedAt)} ago</time></a>;
}
function EvidenceToggle({p,expanded,onToggle}:{p:Publication;expanded:boolean;onToggle:()=>void}){
 return <button type="button" className="sp-icon-button" aria-expanded={expanded} aria-controls={'publication-evidence-'+p.id} onClick={onToggle} title={expanded?'Hide evidence':'Show evidence'}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 19V5m0 14h16M8 15l3-4 3 2 4-6"/></svg><span className="sr-only">{expanded?'Hide evidence':'Evidence'}</span></button>;
}
const verdictTally=(reports:Publication[])=>{const t=new Map<string,number>();for(const r of reports){const outcome=publicationDisplayOutcome(r);t.set(outcome,(t.get(outcome)??0)+1);}return [...t.entries()];};
/** One line under the post: who analysed it and whether they agree, like the "liked by" row on social posts. */
function Contributors({reports,renderAvatar,open,onToggle,hasMore}:{reports:Publication[];renderAvatar?:AvatarRenderer;open:boolean;onToggle:()=>void;hasMore:boolean}){
 const lead=reports[0]!,tally=verdictTally(reports),stack=reports.slice(0,3);
 const verdict=tally.length===1?label[publicationDisplayOutcome(lead)]:'Verdicts differ';
 const detail=reports.length===1||tally.length===1?null:tally.map(([o,n])=>label[o]+' '+n).join(' · ');
 const avatars=<span className="sp-stack" aria-hidden="true">{stack.map(r=><span key={r.id} className="web-publication-author-avatar">{renderAvatar?.(r.palette,r.author,r.authorId)}</span>)}</span>;
 if(reports.length===1)return <div className="sp-by">{avatars}<span className="sp-by-text"><span className="sp-by-line"><strong className={'sp-verdict verdict-'+(verdictTone[publicationDisplayOutcome(lead)]??'muted')}>{label[publicationDisplayOutcome(lead)]}</strong><span className="sp-by-dot" aria-hidden="true">·</span><a className="sp-author" href={'/@'+encodeURIComponent(lead.author)} onClick={event=>navigateInApp('/@'+encodeURIComponent(lead.author),event)}><span className="sp-handle">@{lead.author}</span></a></span>{lead.observationJd?<span className="sp-by-sub" title={observationDate(lead.observationJd)+' UTC'}>Observed {shortObservationDate(lead.observationJd)}</span>:null}</span></div>;
 return <button type="button" className="sp-by" aria-expanded={open} onClick={onToggle}>{avatars}<span className="sp-by-text"><span className="sp-by-line"><strong className={'sp-verdict verdict-'+(tally.length===1?verdictTone[publicationDisplayOutcome(lead)]??'muted':'muted')}>{verdict}</strong><span className="sp-by-dot" aria-hidden="true">·</span><span>{reports.length} {hasMore?'loaded analyses':'independent analyses'}</span></span>{detail&&<span className="sp-by-sub">{detail}</span>}</span><svg className="sp-by-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>;
}
/** One analysis in the expanded list: author, time, verdict, its own evidence. */
function AnalysisRow({p,renderAvatar,showVerdict}:{p:Publication;renderAvatar?:AvatarRenderer;showVerdict:boolean}){
 const [expanded,setExpanded]=useState(false);
 return <li className="sp-analysis" id={'publication-'+p.id} aria-label={'Report by '+p.author}>
  <div className="sp-analysis-head"><AuthorLink p={p} renderAvatar={renderAvatar}/><PostTime p={p}/>{showVerdict&&<VerdictChip outcome={publicationDisplayOutcome(p)}/>}<span className="sp-analysis-actions"><EvidenceToggle p={p} expanded={expanded} onToggle={()=>setExpanded(v=>!v)}/><ShareButton p={p}/></span></div>
  {expanded&&<PublicationEvidence p={p} showImages/>}
 </li>;
}
function PublicationPost({reports,renderAvatar,initiallyOpen=false,hasMore=false}:{reports:Publication[];renderAvatar?:AvatarRenderer;initiallyOpen?:boolean;hasMore?:boolean}){
 const p=reports[0]!;
 const [expanded,setExpanded]=useState(initiallyOpen);
 const [listOpen,setListOpen]=useState(false);
 const anchor=useRef<HTMLElement>(null);
 useEffect(()=>{if(initiallyOpen){window.scrollTo({top:0});anchor.current?.focus({preventScroll:true});}},[initiallyOpen]);
 return <article ref={anchor} tabIndex={initiallyOpen?-1:undefined} id={reports.length===1?'publication-'+p.id:undefined} className="sp" aria-label={p.object+(reports.length===1?' by '+p.author:', '+reports.length+' analyses')}>
  <PostMedia p={p}/>
  <div className="sp-body">
   <div className="sp-title"><h2 className="pub-object">{p.object}</h2><PostTime p={p}/><span className="sp-actions"><EvidenceToggle p={p} expanded={expanded} onToggle={()=>setExpanded(v=>!v)}/><ShareButton p={p}/></span></div>
   <p className="pub-headline">{headlineOf(p)}</p>
   <Contributors reports={reports} renderAvatar={renderAvatar} open={listOpen} onToggle={()=>setListOpen(v=>!v)} hasMore={hasMore}/>
   {listOpen&&reports.length>1&&<ul className="sp-analyses" aria-label={'Analyses of '+p.object}>{reports.map(r=><AnalysisRow key={r.id} p={r} renderAvatar={renderAvatar} showVerdict={verdictTally(reports).length>1}/>)}</ul>}
   {expanded&&<PublicationEvidence p={p}/>}
  </div>
 </article>;
}
export type PublicationGroup={key:string;object:string;reports:Publication[]};
export function groupPublications(items:Publication[]):PublicationGroup[]{
 const groups=new Map<string,PublicationGroup>();
 const sorted=mergePublicationPages([],items).sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt)||a.id.localeCompare(b.id));
 for(const p of sorted){
  const key=p.object.toLowerCase();
  const group=groups.get(key);
  if(group)group.reports.push(p);else groups.set(key,{key,object:p.object,reports:[p]});
 }
 return [...groups.values()];
}
function ObjectPublicationCard({group,renderAvatar,hasMore}:{group:PublicationGroup;renderAvatar?:AvatarRenderer;hasMore:boolean}){
 return <PublicationPost reports={group.reports} renderAvatar={renderAvatar} hasMore={hasMore}/>;
}
const filterOrder=['FOLLOW_UP_CANDIDATE','WATCH','KNOWN_OBJECT','LIKELY_ARTIFACT','INSUFFICIENT_EVIDENCE','BUDGET_EXHAUSTED','MODEL_BUDGET_EXHAUSTED'];
export function WebPublications({items,renderAvatar,selectedId=null,hasMore=false}:{items:Publication[];renderAvatar?:AvatarRenderer;selectedId?:string|null;hasMore?:boolean}){
 const [filter,setFilter]=useState<string|null>(null);
 if(!items.length)return null;
 const groups=groupPublications(items);
 const counts=filterOrder.map(o=>[o,groups.filter(g=>g.reports.some(p=>publicationDisplayOutcome(p)===o)).length] as const).filter(([,n])=>n>0);
 const active=filter&&counts.some(([o])=>o===filter)?filter:null;
 const shown=active?groups.filter(g=>g.reports.some(p=>publicationDisplayOutcome(p)===active)):groups;
 return <section className="feed-stream web-publication-list" aria-label="Browser research publications">
  {!selectedId&&counts.length>1&&<div className="pub-filter" role="group" aria-label="Filter objects by report verdict">
   <button type="button" aria-pressed={!active} onClick={()=>setFilter(null)}>All <span>{groups.length}</span></button>
   {counts.map(([o,n])=><button type="button" key={o} aria-pressed={active===o} onClick={()=>setFilter(o)}>{label[o]} <span>{n}</span></button>)}
  </div>}
  {selectedId?items.map(p=><PublicationPost reports={[p]} key={p.id} renderAvatar={renderAvatar} initiallyOpen={p.id===selectedId}/>):shown.map(group=><ObjectPublicationCard key={group.key} group={group} renderAvatar={renderAvatar} hasMore={hasMore}/>)}
 </section>;
}
