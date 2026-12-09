import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
let code=(await build({entryPoints:[fileURLToPath(new URL('../../web-frontend/src/WebPublications.tsx',import.meta.url))],bundle:true,write:false,platform:'node',format:'esm',packages:'external',jsx:'automatic',loader:{'.css':'empty'}})).outputFiles[0].text;
code=code.replace(/from ["'](react(?:\/jsx-runtime)?)["']/g,(_,name)=>`from '${import.meta.resolve(name)}'`);
const {parseWebPublications,publicationUpdate,WebPublicationStatus,matchPublications,publicPublicationPath,selectedPublicationId,WebPublications,plotDomain,fetchWebPublications,fetchWebPublication,curveSummary}=await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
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
