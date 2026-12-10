// Build a label-free manifest from the preserved calibration cohort. This
// deliberately does not read scorer reference files or any held-out inputs.
import {readFile,readdir,writeFile,access} from 'node:fs/promises';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {sha256Hex,stableJson} from '../cloud/runner-js/json.mjs';

const check=(ok,code)=>{if(!ok)throw Error(code);};
const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export const CALIBRATION_MANIFEST_VERSION='astragents-live-calibration-v1';

export function calibrationPath(root,path){
 check(typeof path==='string'&&path.length>0&&!isAbsolute(path),'CALIBRATION_PATH_INVALID');
 const full=resolve(root,path),rel=relative(resolve(root),full);
 check(rel!==''&&!rel.startsWith('..')&&!isAbsolute(rel)&&!rel.split(/[\\/]/).some(part=>part.startsWith('test-')||part==='holdout'),'CALIBRATION_PATH_INVALID');
 return full;
}

async function locateInput(root,prefix,oid){
 if(['early-window-inputs','offline-inputs'].includes(prefix)){
  const base='bts-frozen-v1/calibration-acquisition';return {inputPath:`${base}/${prefix}/${oid}.json`,rawLocation:prefix==='early-window-inputs'?`${base}/early-window`:`${base}/raw/${oid}.avro`};
 }
 if(prefix==='calibration-inputs'){
  const possible=`mpc-controls/calibration-inputs/${oid}.json`;
  if(await access(join(root,possible)).then(()=>true,()=>false))return {inputPath:possible,rawLocation:`mpc-controls/calibration-raw/${oid}.avro`};
 }
 if(['calibration-inputs','calibration-late-inputs'].includes(prefix))return {inputPath:`variable-controls/${prefix}/${oid}.json`,rawLocation:`variable-controls/${prefix.replace('-inputs','-raw')}/${oid}.avro`};
 if(prefix==='artifact-controls')return {inputPath:`artifact-controls/${oid}-input.json`,rawLocation:`artifact-controls/${oid}.avro`};
 if(prefix==='published-raw')return {inputPath:`artefact-literature/published-raw/${oid}-input.json`,rawLocation:`artefact-literature/published-raw`};
 throw Error('UNKNOWN_CALIBRATION_PREFIX');
}

async function verifiedRawFiles(root,input,rawLocation,prefix){
 let files;
 if(input.source_epochs){
  const sources=input.source_epochs.map(({candid,jd,sha256})=>({candid,jd,sha256}));
  check(await sha256Hex(new TextEncoder().encode(JSON.stringify(sources)))===input.source_sha256,'MULTIEPOCH_SOURCE_HASH_MISMATCH');
  files=sources.map(row=>({path:`${rawLocation}/${input.alert.objectId}-${row.candid}.avro`,sha256:row.sha256}));
 }else{
  const path=prefix==='published-raw'?`${rawLocation}/${input.alert.objectId}-${input.alert.candid}.avro`:rawLocation;
  files=[{path,sha256:input.source_sha256}];
 }
 for(const file of files)check(hash(file.sha256)&&await sha256Hex(await readFile(calibrationPath(root,file.path)))===file.sha256,'RAW_SOURCE_HASH_MISMATCH');
 return files;
}

export async function prepareCalibrationManifest(root){
 const files=(await readdir(join(root,'morphology-replay'))).filter(file=>file.endsWith('.json')).sort();
 check(files.length===37,'CALIBRATION_COHORT_SIZE_CHANGED');
 const cases=[];
 for(const name of files){
  const match=name.match(/^(.*?)-(ZTF\d{2}[a-z]{7})(?:-input)?\.json$/);
  check(match,'CALIBRATION_FILENAME_INVALID');const [,prefix,oid]=match;
  const {inputPath,rawLocation}=await locateInput(root,prefix,oid);
  const rawInput=await readFile(calibrationPath(root,inputPath)),input=JSON.parse(rawInput);
  const replayPath=`morphology-replay/${name}`,rawReplay=await readFile(calibrationPath(root,replayPath)),replay=JSON.parse(rawReplay);
  check(input.alert?.objectId===oid&&input.alert?.candid===input.alert?.candidate?.candid&&/^[0-9]+$/.test(input.alert?.candid)&&Number.isFinite(input.alert?.candidate?.jd),'CALIBRATION_INPUT_INVALID');
  check(replay.verification==='PASS'&&hash(input.source_sha256)&&input.source_sha256===replay.sourceHash&&hash(replay.packetSha256)&&replay.web?.ssoConclusion==='INDETERMINATE','CALIBRATION_REPLAY_BINDING_MISMATCH');
  const rawFiles=await verifiedRawFiles(root,input,rawLocation,prefix);
  cases.push({id:`case-${String(cases.length+1).padStart(3,'0')}`,split:'calibration',sourceHash:input.source_sha256,packetSha256:replay.packetSha256,inputPath,inputSha256:await sha256Hex(rawInput),replayPath,replaySha256:await sha256Hex(rawReplay),rawFiles});
 }
 check(new Set(cases.map(c=>`${c.sourceHash}:${c.packetSha256}`)).size===cases.length,'DUPLICATE_CALIBRATION_CASE');
 const body={schemaVersion:CALIBRATION_MANIFEST_VERSION,cases,scope:'37 preserved calibration windows; no scorer labels or historical SkyBoT queries'};
 return {...body,manifestSha256:await sha256Hex(new TextEncoder().encode(stableJson(body)))};
}

export async function verifyCalibrationManifest(root,manifest){
 const expected=await prepareCalibrationManifest(root);
 check(stableJson(expected)===stableJson(manifest),'CALIBRATION_MANIFEST_MISMATCH');return expected;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [root,output]=process.argv.slice(2);check(root&&output,'USAGE: node benchmarks/prepare-calibration-manifest.mjs ARCHIVE_ROOT MANIFEST.json');
 const manifest=await prepareCalibrationManifest(root);await writeFile(output,JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});
 console.log(JSON.stringify({windows:manifest.cases.length,manifestSha256:manifest.manifestSha256}));
}
