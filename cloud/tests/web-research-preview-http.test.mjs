import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
const root=new URL('../../',import.meta.url);
const pause=ms=>new Promise(r=>setTimeout(r,ms));

test('isolated preview completes while the browser makes no requests',async()=>{
 const port=8791,origin='http://127.0.0.1:'+port;
 const child=spawn(process.execPath,['cloud/scripts/web-research-preview.mjs'],{cwd:root,env:{...process.env,ASTRAGENTS_PREVIEW_PORT:String(port),ASTRAGENTS_PREVIEW_TICK_MS:'1500'},stdio:['ignore','pipe','pipe']});
 let log='';child.stdout.on('data',x=>log+=x);child.stderr.on('data',x=>log+=x);
 try{
  for(let i=0;i<60&&!log.includes('RECORDED FIXTURE PREVIEW');i++){if(child.exitCode!==null)throw new Error(log);await pause(100)}
  assert(log.includes('RECORDED FIXTURE PREVIEW'),log);
  const auth=await fetch(origin+'/api/v1/auth/context');const a=await auth.json();
  assert.equal(a.webResearchEnabled,true);const cookie=auth.headers.get('set-cookie').split(';')[0];
  const headers={'content-type':'application/json','x-csrf-token':a.csrfToken,cookie,origin};
  const path='/api/v1/me/web-research';
  const list=async()=> (await fetch(origin+path,{headers})).json();
  const start=async()=>{const r=await fetch(origin+path,{method:'POST',headers,body:JSON.stringify({requestKey:randomUUID(),funding:'PLATFORM'})});assert.equal(r.status,202,await r.clone().text());return r.json()};
  assert.equal((await list()).balance,4);
  const first=await start();assert.equal(first.balance,3);
  const cancel=await fetch(origin+path+'/'+first.job.id+'/cancel',{method:'POST',headers,body:'{}'});
  assert.equal(cancel.status,200);const stopped=await cancel.json();assert.equal(stopped.job.phase,'CANCELLED');assert.equal(stopped.balance,4);
  const next=await start();assert.equal(next.balance,3);
  // Simulate a closed tab: observe the server process, not its HTTP endpoints.
  // One extra deterministic preflight turn is expected; do not assume a fixed
  // wall-clock deadline shorter than the complete sequence of timer callbacks.
  for(let i=0;i<140&&!log.includes('preview turn COMPLETE');i++){if(child.exitCode!==null)throw new Error(log);await pause(100);}
  assert(log.includes('preview turn COMPLETE'),log);
  assert(!log.includes('preview diagnostic'),log);
  const result=await list();assert.equal(result.jobs.find(j=>j.id===next.job.id).phase,'COMPLETE',log);
  assert.equal(result.jobs.find(j=>j.id===next.job.id).modelCalls,3);
  const detail=await (await fetch(origin+path+'/'+next.job.id,{headers})).json();
  assert.equal(detail.publication,'PRIVATE_DRAFT');assert.equal(detail.report.action,'LIKELY_ARTIFACT');assert.equal(detail.evidence.length,2);
  assert.deepEqual(detail.checks.map(c=>`${c.tool}:${c.purpose}`),['photometry:epochs','stamps:morphology']);
  const feed=await fetch(origin+'/api/v1/community');assert.equal(feed.status,404);
  const publicFeed=await fetch(origin+'/api/v1/community/web-publications');assert.equal(publicFeed.status,200);
 }finally{child.kill('SIGTERM');if(child.exitCode===null)await once(child,'exit')}
});
