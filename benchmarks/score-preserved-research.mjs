// Load the separately retained archive, not a runtime data source. No network.
import {readFile,readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {scoreResearchCases} from './score-web-research.mjs';
const [archive,output,decisionsPath]=process.argv.slice(2);
if(!archive||!output)throw Error('USAGE: node benchmarks/score-preserved-research.mjs ARCHIVE_ROOT OUTPUT.json [DECISIONS.json]');
const read=async path=>JSON.parse(await readFile(join(archive,path),'utf8'));
const list=async path=>(await readdir(join(archive,path))).filter(name=>name.endsWith('.json')).sort();
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const requireMatch=(ok,message)=>{if(!ok)throw Error(message);};
const unique=(list,predicate)=>{const matches=list.filter(predicate);requireMatch(matches.length===1,'LABEL_NOT_UNIQUE');return matches[0];};
const sameEpoch=(row,input)=>String(row.candid)===input.alert.candid&&row.jd===input.alert.candidate.jd;
const classes={transient:'TRANSIENT',asteroid:'KNOWN_ASTEROID',variable:'KNOWN_VARIABLE',artifact:'IMAGING_ARTIFACT'};
const btsCal=await read('bts-frozen-v1/calibration-pilot-labels.json');
const btsTest=await read('bts-frozen-v1/test-acquisition/verified-scientist-reports.json');
const mpcCal=await read('mpc-controls/calibration-labels.json'),mpcTest=await read('mpc-controls/test-labels.json');
const keplerCal=await read('variable-controls/calibration-match-receipts.json'),keplerTest=await read('variable-controls/test-match-receipts.json'),keplerRef=await read('variable-controls/test-reference.json');
const artifactLabels=await read('artefact-literature/published-raw/match-receipts.json');
const cases=[];
async function verifyRaw(input,rawPath){
  if(input.source_epochs){
    const sources=input.source_epochs.map(e=>({candid:e.candid,jd:e.jd,sha256:e.sha256}));
    requireMatch(hash(JSON.stringify(sources))===input.source_sha256,'MULTIEPOCH_SOURCE_HASH_MISMATCH');
    for(const row of sources)requireMatch(hash(await readFile(join(archive,rawPath,`${input.alert.objectId}-${row.candid}.avro`)))===row.sha256,'RAW_EPOCH_HASH_MISMATCH');
    return;
  }
  requireMatch(hash(await readFile(join(archive,rawPath)))===input.source_sha256,'RAW_SOURCE_HASH_MISMATCH');
}
async function add({split,type,replayPath,inputPath,rawPath}){
  const input=await read(inputPath),replay=await read(replayPath),oid=input.alert.objectId;
  requireMatch(input.source_sha256===replay.sourceHash&&input.alert.candid===input.alert.candidate.candid&&Number.isFinite(input.alert.candidate.jd),'SOURCE_REPLAY_MISMATCH');
  await verifyRaw(input,rawPath);
  const cutoff=new Date((input.alert.candidate.jd-2440587.5)*86400000).toISOString();
  let label,objectGroup;
  if(type==='transient'){
    const row=unique(split==='holdout'?btsTest:btsCal,r=>r.object_id===oid);
    if(split==='holdout')requireMatch(row.cutoff_status==='BEFORE_REPORTED_CLASSIFICATION'&&row.raw_alert_sha256===input.source_sha256&&row.raw_alert_candid===input.alert.candid&&row.raw_alert_jd===input.alert.candidate.jd&&row.first_report_jd>row.raw_alert_jd,'TNS_REPORT_BINDING_MISMATCH');
    label={class:classes.transient,source:row.source??row.reference};objectGroup=`ztf:${oid}`;
  }else if(type==='asteroid'){
    const row=unique(split==='holdout'?mpcTest:mpcCal,r=>r.object_id===oid&&sameEpoch(r,input));
    requireMatch(row.class==='KNOWN_ASTEROID'&&row.mpc_permid&&row.mpc_obs_id,'MPC_LABEL_BINDING_MISMATCH');
    label={class:classes.asteroid,source:'MPC observation '+row.mpc_obs_id};objectGroup=`mpc:${row.mpc_permid}`;
  }else if(type==='variable'){
    const row=unique(split==='holdout'?keplerTest:keplerCal,r=>r.status==='POSITION_MATCH'&&r.oid===oid);
    const ref=split==='holdout'?unique(keplerRef,r=>r.gaia_dr2_id===row.reference.gaia_dr2_id):row.reference;
    requireMatch(ref.kepler_type&&ref.source&&ref.gaia_dr2_id,'KEPLER_REFERENCE_MISMATCH');
    label={class:classes.variable,source:ref.source};objectGroup=`gaia:${ref.gaia_dr2_id}`;
  }else{
    if(oid==='ZTF20aaaxftt'){
      requireMatch(input.alert.candid==='1445454670815010016','PUBLISHED_ARTIFACT_BINDING_MISMATCH');
      label={class:classes.artifact,source:'https://doi.org/10.1093/mnras/stae960'};
    }else{
      const row=unique(artifactLabels,r=>r.oid===oid);
      requireMatch(row.admitted?.candid===input.alert.candid&&row.admitted.sha256===input.source_sha256,'PUBLISHED_ARTIFACT_BINDING_MISMATCH');
      label={class:classes.artifact,source:'https://doi.org/10.1051/0004-6361/202452880'};
    }
    objectGroup=`ztf:${oid}`;
  }
  // These offline replays used an intentionally unavailable historical catalog
  // fetcher. A COMPLETE verification receipt may still be INDETERMINATE.
  requireMatch(replay.web?.ssoConclusion==='INDETERMINATE'&&!replay.web.toolOutcomes.some(e=>e.facts?.includes('SSO_NO_ELIGIBLE_MATCH')),'UNEXPECTED_SSO_PROVENANCE');
  cases.push({split,objectGroup,scientificLabel:label,cutoff,ssoProvenance:'historical-query-unavailable',replay});
}
const holdoutSets=[
  ['transient','bts-frozen-v1/test-acquisition/replays','bts-frozen-v1/test-acquisition/offline-inputs','bts-frozen-v1/test-acquisition/raw'],
  ['asteroid','mpc-controls/test-replays','mpc-controls/test-inputs','mpc-controls/test-raw'],
  ['variable','variable-controls/test-replays','variable-controls/test-late-inputs','variable-controls/test-late-raw'],
];
for(const [type,replays,inputs,raw] of holdoutSets)for(const name of await list(replays))await add({split:'holdout',type,replayPath:`${replays}/${name}`,inputPath:`${inputs}/${name}`,rawPath:`${raw}/${name.replace(/\.json$/,'.avro')}`});
for(const name of await list('morphology-replay')){
  const match=name.match(/^(.*?)-(ZTF\d{2}[a-z]{7})(?:-input)?\.json$/);
  requireMatch(match,'UNEXPECTED_CALIBRATION_FILENAME');
  const [,prefix,oid]=match;let type,inputPath,rawPath;
  if(['early-window-inputs','offline-inputs'].includes(prefix)){
    type='transient';const base='bts-frozen-v1/calibration-acquisition';inputPath=`${base}/${prefix}/${oid}.json`;rawPath=prefix==='early-window-inputs'?`${base}/early-window`:`${base}/raw/${oid}.avro`;
  }else if(prefix==='calibration-inputs'&&mpcCal.some(r=>r.object_id===oid)){
    type='asteroid';inputPath=`mpc-controls/calibration-inputs/${oid}.json`;rawPath=`mpc-controls/calibration-raw/${oid}.avro`;
  }else if(['calibration-inputs','calibration-late-inputs'].includes(prefix)){
    type='variable';inputPath=`variable-controls/${prefix}/${oid}.json`;rawPath=`variable-controls/${prefix.replace('-inputs','-raw')}/${oid}.avro`;
  }else if(prefix==='artifact-controls'){
    type='artifact';inputPath=`artifact-controls/${oid}-input.json`;rawPath=`artifact-controls/${oid}.avro`;
  }else if(prefix==='published-raw'){
    type='artifact';const base='artefact-literature/published-raw',row=unique(artifactLabels,r=>r.oid===oid);inputPath=`${base}/${oid}-input.json`;rawPath=`${base}/${oid}-${row.admitted.candid}.avro`;
  }else throw Error('UNKNOWN_CALIBRATION_PREFIX');
  await add({split:'calibration',type,replayPath:`morphology-replay/${name}`,inputPath,rawPath});
}
requireMatch(cases.filter(c=>c.split==='holdout').length===27&&cases.filter(c=>c.split==='calibration').length===37,'FROZEN_COHORT_SIZE_CHANGED');
const result=scoreResearchCases(cases,decisionsPath?JSON.parse(await readFile(decisionsPath,'utf8')):[]);
await writeFile(output,JSON.stringify(result,null,2)+'\n');
