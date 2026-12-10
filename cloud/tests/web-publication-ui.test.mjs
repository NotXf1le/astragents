import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
let code=(await build({entryPoints:[fileURLToPath(new URL('../../web-frontend/src/WebPublications.tsx',import.meta.url))],bundle:true,write:false,platform:'node',format:'esm',packages:'external',jsx:'automatic',loader:{'.css':'empty'}})).outputFiles[0].text;
code=code.replace(/from ["'](react(?:\/jsx-runtime)?)["']/g,(_,name)=>`from '${import.meta.resolve(name)}'`);
const {parseWebPublications,publicationUpdate,WebPublicationStatus,matchPublications,publicPublicationPath,selectedPublicationId,WebPublications,plotDomain,fetchWebPublications,fetchWebPublication,curveSummary,groupPublications,mergePublicationPages,fetchWebPublicationPage,WebPublicationPagination,WebPublicationTile}=await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const item={id:'a'.repeat(64),object:'ZTF26fixture',author:'test_user',palette:['#123456','#abcdef','#ffffff'],phase:'COMPLETE',outcome:'WATCH',publishedAt:'2026-12-06T00:00:00.000Z',checks:[]};
test('empty success is distinct from unavailable and stale publication responses',()=>{
 const initial={items:[],status:'loading'};
 assert.deepEqual(publicationUpdate(initial,null),{items:[],status:'error'});
 assert.deepEqual(publicationUpdate(initial,[]),{items:[],status:'ready'});
 const ready=publicationUpdate(initial,parseWebPublications({publications:[item]}));
 assert.deepEqual(publicationUpdate(ready,null),{items:[item],status:'stale'});
 assert.deepEqual(publicationUpdate(publicationUpdate(ready,null),[]),{items:[],status:'ready'});
 assert.throws(()=>parseWebPublications({}));
 assert.throws(()=>parseWebPublications({publications:[{...item,phase:'PARTIAL'}]}));
});
test('publication status displays honest loading and failure, and omits notice on success',()=>{
 const render=status=>renderToStaticMarkup(React.createElement(WebPublicationStatus,{status}));
 assert.match(render('loading'),/Loading published results/);
 assert.match(render('error'),/temporarily unavailable/);
 assert.match(render('stale'),/last successful update/);
 assert.equal(render('ready'),'');
});

test('current public publications are searchable by object and contributor with a bounded result list',()=>{
 assert.deepEqual(matchPublications([item],'ZTF26FIX'),[item]);
 assert.deepEqual(matchPublications([item],'@TEST_USER'),[item]);
 assert.deepEqual(matchPublications([item],'unknown'),[]);
 assert.equal(matchPublications(Array.from({length:9},()=>item),'ztf').length,6);
});
test('public result link opens the exact selected publication even after reload',()=>{
 const path=publicPublicationPath(item.id);
 assert.equal(path,'/feed?publication='+item.id);
 assert.equal(selectedPublicationId(new URL(path,'https://example.test').search),item.id);
 assert.equal(selectedPublicationId('?publication=invalid'),null);
 const html=renderToStaticMarkup(React.createElement(WebPublications,{items:[item],selectedId:item.id}));
 assert.match(html,/aria-expanded="true"/);assert.match(html,/Hide evidence/);
 const normal=renderToStaticMarkup(React.createElement(WebPublications,{items:[item]}));
 assert.match(normal,/aria-expanded="false"/);assert.doesNotMatch(normal,/Scientific checks/);
});

test('one-point light curve uses consistent padded axes, with actual measurement at center',()=>{
 const domain=plotDomain(20,20,0.1);
 assert.ok(Math.abs(domain[0]-19.95)<1e-9&&Math.abs(domain[1]-20.05)<1e-9);
 const measured={...item,epochs:[{jd:2461015.5,band:'g',mag:20,error:null}]};
 assert.equal(parseWebPublications({publications:[measured]}).length,1);
 const html=renderToStaticMarkup(React.createElement(WebPublications,{items:[measured],selectedId:item.id}));
 assert.match(html,/<circle cx="294" cy="59" r="4"/);
 assert.doesNotMatch(html,/NaN|Invalid Date/);
 assert.match(html,/20\.000 mag/);
});
test('malformed optional publication measurements cannot crash or fabricate a chart',()=>{
 for(const epoch of [{jd:1,band:'g',mag:20,error:null},{jd:2461015.5,band:'?',mag:20,error:null},{jd:2461015.5,band:'g',mag:'20',error:null},{jd:2461015.5,band:'g',mag:20,error:-1}]){
  assert.throws(()=>parseWebPublications({publications:[{...item,epochs:[epoch]}]}));
 }
 assert.throws(()=>parseWebPublications({publications:[{...item,facts:'invalid'}]}));
 assert.throws(()=>parseWebPublications({publications:[{...item,observationJd:999999999}]}));
});

test('public feed fetch uses a bounded cancellable read and rejects provider failure without inventing empty results',async()=>{
 const controller=new AbortController();
 const result=await fetchWebPublications('test_user',controller.signal,async(url,options)=>{
  assert.equal(url,'/api/v1/community/web-publications?author=test_user');
  assert.ok(options.signal instanceof AbortSignal);
  assert.equal(options.credentials,'omit');
  return new Response(JSON.stringify({publications:[item]}));
 });
 assert.deepEqual(result,[item]);
 await assert.rejects(fetchWebPublications('test_user',controller.signal,async(_url,options)=>{controller.abort();assert.equal(options.signal.aborted,true);throw options.signal.reason;}),{name:'AbortError'});
 await assert.rejects(fetchWebPublications(undefined,new AbortController().signal,async()=>new Response('{}',{status:503})),/unavailable/);
});


test('active Feed keeps publication hashes with a common 32-bit prefix distinct',()=>{
 const first={...item,id:'aaaaaaaa'+'1'.repeat(56),object:'ZTF26collisionfirst'};
 const second={...item,id:'aaaaaaaa'+'2'.repeat(56),object:'ZTF26collisionsecond'};
 const items=parseWebPublications({publications:[first,second]});
 assert.equal(items.length,2);assert.notEqual(publicPublicationPath(first.id),publicPublicationPath(second.id));
 const html=renderToStaticMarkup(React.createElement(WebPublications,{items,selectedId:second.id}));
 assert.match(html,/ZTF26collisionfirst/u);assert.match(html,/ZTF26collisionsecond/u);
 assert.equal((html.match(/aria-expanded="true"/g)||[]).length,1);
});

test('direct publication lookup does not depend on the newest Feed page',async()=>{
 const signal=new AbortController().signal;
 const result=await fetchWebPublication(item.id,signal,async(url,options)=>{
  assert.equal(url,'/api/v1/community/web-publications/'+item.id);
  assert.equal(options.credentials,'omit');
  return new Response(JSON.stringify({publications:[item]}));
 });
 assert.deepEqual(result,[item]);
 assert.deepEqual(await fetchWebPublication(item.id,signal,async()=>new Response('{}',{status:404})),[]);
 await assert.rejects(fetchWebPublication(item.id,signal,async()=>new Response(JSON.stringify({publications:[{...item,id:'b'.repeat(64)}]}))),/unavailable/);
});
test('post headline describes the measured brightness change, and only with two or more points in one band',()=>{
 const e=(jd,band,mag)=>({jd,band,mag,error:0.05});
 assert.deepEqual(curveSummary([e(2460600,'g',19.4),e(2460641,'g',18.6),e(2460620,'r',19.1)]),{text:'Brightened 0.8 mag over 41 days in g and r',trend:'up'});
 assert.equal(curveSummary([e(2460600,'r',18.6),e(2460600.25,'r',18.9)])?.text,'Faded 0.3 mag over 6 h in r');
 assert.equal(curveSummary([e(2460600,'g',18.6),e(2460610,'g',18.62)])?.trend,'flat');
 assert.equal(curveSummary([e(2460600,'g',18.6),e(2460610,'r',18.2)]),null);
 assert.equal(curveSummary(undefined),null);
});


test('Feed groups canonical object IDs while preserving every author report, verdict, timestamp and share link',()=>{
 const newer={...item,id:'b'.repeat(64),author:'other_author',object:item.object.toLowerCase(),publishedAt:'2026-12-07T00:00:00Z',outcome:'LIKELY_ARTIFACT',checks:[{test:'stamps:morphology',status:'COMPLETE'}]};
 const older={...item,checks:[{test:'photometry:epochs',status:'COMPLETE'}]};
 const third={...item,id:'c'.repeat(64),object:'ZTF26another'};
 const merged=mergePublicationPages([newer,third],[older,newer]);
 assert.equal(merged.length,3);const groups=groupPublications(merged);assert.equal(groups.length,2);
 assert.deepEqual(groups[0].reports,[newer,older]);
 const html=renderToStaticMarkup(React.createElement(WebPublications,{items:merged}));
 assert.equal((html.match(/<article/g)||[]).length,2);assert.match(html,/Verdicts differ/);assert.match(html,/2 independent analyses/);assert.match(html,/Likely artifact 1 · Watch 1/);
 assert.match(html,/class="sp-by" aria-expanded="false"/);
 assert.ok(html.includes(publicPublicationPath(newer.id)));assert.ok(html.includes('dateTime="'+newer.publishedAt+'"'));
 assert.ok(html.includes('/@'+third.author));
 assert.match(html,/All <span>2<\/span>/);
 const direct=renderToStaticMarkup(React.createElement(WebPublications,{items:[older],selectedId:older.id}));
 assert.match(direct,/Photometry/);assert.doesNotMatch(direct,/Image morphology/);
 const profile=renderToStaticMarkup(React.createElement(React.Fragment,{},...merged.filter(p=>p.author===item.author).map(p=>React.createElement(WebPublicationTile,{publication:p,key:p.id}))));
 assert.equal((profile.match(/class="result-tile/g)||[]).length,2);assert.doesNotMatch(profile,new RegExp(newer.id));
});
test('client follows explicit cursor, including empty pages; pagination remains bounded until user action',async()=>{
 const signal=new AbortController().signal,cursor='100.'+'d'.repeat(64),next='99.'+'e'.repeat(64);
 const page=await fetchWebPublicationPage('test_user',signal,cursor,async(url,options)=>{
  assert.equal(url,'/api/v1/community/web-publications?author=test_user&cursor='+cursor);assert.equal(options.credentials,'omit');
  return new Response(JSON.stringify({publications:[],nextCursor:next}));
 });
 assert.deepEqual(page,{items:[],nextCursor:next});
 assert.deepEqual(await fetchWebPublicationPage(undefined,signal,undefined,async()=>new Response(JSON.stringify({publications:[item]}))),{items:[item],nextCursor:null});
 await assert.rejects(fetchWebPublicationPage(undefined,signal,cursor,async()=>new Response(JSON.stringify({publications:[],nextCursor:cursor}))),/unavailable/);
 await assert.rejects(fetchWebPublicationPage('other_author',signal,cursor,async()=>new Response(JSON.stringify({publications:[item],nextCursor:null}))),/unavailable/);
 const controls=renderToStaticMarkup(React.createElement(WebPublicationPagination,{state:{items:[],status:'ready',nextCursor:next,paused:false,loadingMore:false,loadMore(){},refresh(){}}}));
 assert.match(controls,/Load more reports/);assert.doesNotMatch(controls,/Refresh latest/);
 const paused=renderToStaticMarkup(React.createElement(WebPublicationPagination,{state:{items:[item],status:'ready',nextCursor:null,paused:true,loadingMore:false,loadMore(){},refresh(){}}}));
 assert.match(paused,/Refresh latest/);assert.doesNotMatch(paused,/Load more reports/);
});

test('follow-up catalog context remains report-specific in grouped Feed and exact permalinks',()=>{
 const qualified={...item,id:'b'.repeat(64),outcome:'FOLLOW_UP_CANDIDATE',facts:['SSO_NO_ELIGIBLE_MATCH'],checks:[{test:'solar_system:known_match',status:'COMPLETE'}],catalogAssociation:{assessment:'QUALIFIED_NO_MATCH',checkStatus:'COMPLETE'}};
 const unresolved={...qualified,id:'c'.repeat(64),author:'other_author',facts:[],catalogAssociation:{assessment:'UNRESOLVED',checkStatus:'COMPLETE'}};
 const items=parseWebPublications({publications:[qualified,unresolved]});
 const list=renderToStaticMarkup(React.createElement(WebPublications,{items}));
 assert.equal((list.match(/verdict-follow-up/g)||[]).length,1);assert.doesNotMatch(list,/No eligible known catalog match|Catalog association unresolved/);
 assert.match(list,/2 independent analyses/);assert.match(list,new RegExp('/feed\\?publication='+qualified.id));
 const render=p=>renderToStaticMarkup(React.createElement(WebPublications,{items:[p],selectedId:p.id}));
 for(const report of items)assert.ok(render(report).includes(publicPublicationPath(report.id)));
 assert.match(render(items[0]),/Other moving objects are not ruled out/);
 assert.match(render(items[1]),/available checks do not establish whether a known moving object/);assert.doesNotMatch(render(items[1]),/No eligible known catalog match/);
 const inconsistent=parseWebPublications({publications:[{...qualified,facts:[]}]})[0];assert.equal(inconsistent.catalogAssociation,undefined);assert.match(render(inconsistent),/available checks do not establish whether a known moving object/);
 const legacy=parseWebPublications({publications:[{...qualified,catalogAssociation:undefined}]})[0];assert.match(render(legacy),/available checks do not establish whether a known moving object/);assert.doesNotMatch(render(legacy),/No eligible match was found/);
 const tile=renderToStaticMarkup(React.createElement(WebPublicationTile,{publication:items[1]}));assert.match(tile,/verdict-follow-up/);assert.doesNotMatch(tile,/Catalog association unresolved/);
});


test('historical Watch eligibility displays a single current status while preserving original verdict',()=>{
 const eligible={...item,followUpEligible:true,catalogAssociation:{assessment:'UNRESOLVED',checkStatus:'COMPLETE'},facts:['POSITIVE_SIGNAL','TRIGGER_TRIPLET_PRESENT','MOTION_STATIONARY_RELIABLE'],checks:['photometry:epochs','stamps:morphology','solar_system:motion','solar_system:known_match'].map(test=>({test,status:'COMPLETE'}))};
 const other={...item,id:'b'.repeat(64),author:'other_author',followUpEligible:false};
 const items=parseWebPublications({publications:[eligible,other]});assert.equal(items[0].followUpEligible,true);assert.equal(items[0].outcome,'WATCH');assert.equal(items[1].followUpEligible,false);
 const html=renderToStaticMarkup(React.createElement(WebPublications,{items}));
 assert.equal((html.match(/<article/g)||[]).length,1);assert.doesNotMatch(html,/Eligible for follow-up review|pub-review-chip/);
 assert.match(html,/Verdicts differ/);assert.match(html,/Follow-up 1 · Watch 1/);assert.doesNotMatch(html,/Catalog association unresolved/);
 assert.ok(html.includes(publicPublicationPath(eligible.id)));
 const otherDirect=renderToStaticMarkup(React.createElement(WebPublications,{items:[items[1]],selectedId:other.id}));assert.ok(otherDirect.includes(publicPublicationPath(other.id)));assert.equal((otherDirect.match(/verdict-watch/g)||[]).length,1);
 const allEligible=parseWebPublications({publications:[eligible,{...eligible,id:other.id,author:other.author}]});
 const same=renderToStaticMarkup(React.createElement(WebPublications,{items:allEligible}));assert.equal((same.match(/verdict-follow-up/g)||[]).length,1);assert.doesNotMatch(same,/verdict-watch|Eligible for follow-up review|Verdicts differ/);assert.match(same,/2 independent analyses/);
 const direct=renderToStaticMarkup(React.createElement(WebPublications,{items:[items[0]],selectedId:eligible.id}));
 assert.match(direct,/original Watch report/);assert.match(direct,/no new observation was made/);assert.equal((direct.match(/verdict-follow-up/g)||[]).length,1);assert.doesNotMatch(direct,/verdict-watch|pub-review-chip/);
 for(const bad of [{...eligible,followUpEligible:'yes'},{...eligible,catalogAssociation:undefined},{...eligible,checks:[]},{...eligible,facts:[]},{...eligible,facts:[...eligible.facts,'TERMINAL_ARTIFACT']},{...eligible,catalogAssociation:{assessment:'QUALIFIED_NO_MATCH',checkStatus:'COMPLETE'}},{...eligible,catalogAssociation:{assessment:'UNRESOLVED',checkStatus:'INVALID'}}]){
  const parsed=parseWebPublications({publications:[bad]})[0];assert.equal(parsed.followUpEligible,undefined);assert.equal(parsed.outcome,'WATCH');
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(WebPublications,{items:[parsed]})),/verdict-follow-up|pub-review-chip/);
 }
 const notApplicable=parseWebPublications({publications:[{...eligible,checks:eligible.checks.filter(c=>c.test!=='solar_system:known_match'),catalogAssociation:{assessment:'UNRESOLVED',checkStatus:'NOT_APPLICABLE'}}]})[0];assert.equal(notApplicable.followUpEligible,true);assert.equal(notApplicable.outcome,'WATCH');
 const legacy=parseWebPublications({publications:[item]})[0];assert.equal(legacy.followUpEligible,undefined);assert.equal(legacy.outcome,'WATCH');
});
