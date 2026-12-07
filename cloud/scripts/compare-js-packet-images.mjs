// Read-only differential check on a user-selected immutable packet.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {decodeFitsImage} from '../runner-js/fits-image.mjs';
import {previewPixels,renderCutout} from '../runner-js/preview-pixels.mjs';
import {canonicalizeDetectionRows,dedupePhotometryRows} from '../runner-js/timeline.mjs';
import {buildEpisodeSummary} from '../runner-js/episode.mjs';
import {buildSha256Sums,packetContentHash} from '../runner-js/packet-integrity.mjs';
import AdmZip from 'adm-zip';
const packet=process.argv[2];
if(!packet)throw new Error('Pass the immutable packet ZIP path');
const archive=new AdmZip(packet);
const members=new Map();
for(const entry of archive.getEntries())if(!entry.isDirectory){
  assert.ok(entry.header.size<=64*1024*1024,'Oversized packet member');
  members.set(entry.entryName,entry.getData());
}
const generatedManifest=await buildSha256Sums(members);
const storedManifest=members.get('SHA256SUMS').toString('utf8');
assert.equal(generatedManifest,storedManifest.replace(/\r\n/g,'\n'),'real packet manifest entries');
console.log(JSON.stringify({manifestEntriesParity:'PASS',manifestByteIdentical:generatedManifest===storedManifest,storedLineEndings:storedManifest.includes('\r\n')?'CRLF':'LF',members:members.size}));
const python=process.env.ASTRAGENTS_PARITY_PYTHON??(process.platform==='win32'?path.join(process.env.APPDATA,'Astragents/runtime/python/Scripts/python.exe'):'python3');
const hashResult=spawnSync(python,['-c','import sys; from pathlib import Path; from astragrid_ztf.protocol import packet_content_sha256; print(packet_content_sha256(Path(sys.argv[1])))',packet],{encoding:'utf8',timeout:20000,env:{...process.env,PYTHONUTF8:'1',PYTHONPATH:fileURLToPath(new URL('../../resources/pipeline/src',import.meta.url))}});
assert.equal(hashResult.status,0,hashResult.stderr);
assert.equal(await packetContentHash(members),hashResult.stdout.trim());
console.log(JSON.stringify({verifiedContentHashParity:'PASS'}));
const program=`import sys,zipfile,io,json,base64\nimport numpy as np\nfrom PIL import Image\nfrom astragrid_ztf.render import decode_cutout\nout=[]\nwith zipfile.ZipFile(sys.argv[1]) as z:\n for name in z.namelist():\n  if not name.endswith('.fits') or 'mask' in name: continue\n  if z.getinfo(name).file_size>16*1024*1024: raise ValueError('oversized fixture')\n  raw=z.read(name);data,header,_=decode_cutout(raw)\n  png=name[:-5]+'.png'\n  preview=None\n  if png in z.namelist():\n   image=Image.open(io.BytesIO(z.read(png)));image.load();preview=list(image.tobytes())\n  out.append({'name':name,'fits':base64.b64encode(raw).decode(),'shape':list(data.shape),'pixels':[float(x) if np.isfinite(x) else None for x in data.flat],'preview':preview})\nprint(json.dumps(out))`;
const result=spawnSync(python,['-c',program,packet],{encoding:'utf8',timeout:60000,maxBuffer:64*1024*1024,env:{...process.env,PYTHONUTF8:'1',PYTHONPATH:fileURLToPath(new URL('../../resources/pipeline/src',import.meta.url))}});
assert.equal(result.status,0,result.stderr||result.error?.message);
const fixtures=JSON.parse(result.stdout);
assert.ok(fixtures.length>0,'No FITS images found');
let previewCount=0;
for(const fixture of fixtures){
 const decoded=await decodeFitsImage(Buffer.from(fixture.fits,'base64'));
 assert.deepEqual([decoded.height,decoded.width],fixture.shape,fixture.name);
 assert.deepEqual([...decoded.pixels].map(x=>Number.isFinite(x)?x:null),fixture.pixels,fixture.name);
 if(fixture.preview){
  const preview=previewPixels(decoded,{difference:fixture.name.endsWith('/difference.fits')});
  assert.deepEqual([...preview.pixels],fixture.preview,fixture.name+' preview');previewCount++;
 }
}
console.log(JSON.stringify({fitsImages:fixtures.length,previews:previewCount,pixelParity:'PASS',packetUnchanged:true}));

const rendered=[];
for(const fixture of fixtures){
 const result=await renderCutout(Buffer.from(fixture.fits,'base64'),{difference:fixture.name.endsWith('/difference.fits')});
 const base=fixture.name.slice(0,-5);
 for(const [suffix,png] of [['.png',result.previewPng],['_annotated.png',result.annotatedPng],['_bad_pixel_mask.png',result.maskPng]]){
  const stored=members.get(base+suffix);if(stored)rendered.push([Buffer.from(png).toString('base64'),stored.toString('base64')]);
 }
}
const renderResult=spawnSync(python,['-c',`import sys,json,io,base64\nfrom PIL import Image\nfor generated,stored in json.load(sys.stdin):\n a=Image.open(io.BytesIO(base64.b64decode(generated)));b=Image.open(io.BytesIO(base64.b64decode(stored)))\n a.load();b.load()\n assert (a.mode,a.size,a.tobytes())==(b.mode,b.size,b.tobytes())\nprint('PASS')`],{input:JSON.stringify(rendered),encoding:'utf8',timeout:20000,maxBuffer:1024*1024,env:{...process.env,PYTHONUTF8:'1'}});
assert.equal(renderResult.status,0,renderResult.stderr);
console.log(JSON.stringify({composedRenderParity:'PASS',pngComparisons:rendered.length}));

const timelineProgram=`import sys,zipfile,io,csv,json\nfrom astragrid_ztf.timeline import canonicalize_detection_rows,dedupe_photometry_rows\nfrom astragrid_ztf.episode import build_episode_summary\nwith zipfile.ZipFile(sys.argv[1]) as z:\n def rows(name): return list(csv.DictReader(io.StringIO(z.read('timeline/'+name+'.csv').decode())))\n d=rows('detections');n=rows('nondetections');f=rows('forced_photometry')\n saved=json.loads(z.read('timeline/episode_summary.json'));trigger=saved['trigger']\n result={'d':d,'n':n,'f':f,'trigger':trigger,'canonical':canonicalize_detection_rows(d),'nd':dedupe_photometry_rows(n),'fd':dedupe_photometry_rows(f),'episode':build_episode_summary(d,n,f,trigger_candid=trigger['candid'],trigger_jd=trigger['jd'])}\n print(json.dumps(result))`;
const timelineResult=spawnSync(python,['-c',timelineProgram,packet],{encoding:'utf8',timeout:20000,maxBuffer:16*1024*1024,env:{...process.env,PYTHONUTF8:'1',PYTHONPATH:fileURLToPath(new URL('../../resources/pipeline/src',import.meta.url))}});
assert.equal(timelineResult.status,0,timelineResult.stderr||timelineResult.error?.message);
const t=JSON.parse(timelineResult.stdout);
assert.deepEqual(canonicalizeDetectionRows(t.d),t.canonical,'real detection canonicalization');
assert.deepEqual(dedupePhotometryRows(t.n),t.nd,'real upper-limit deduplication');
assert.deepEqual(dedupePhotometryRows(t.f),t.fd,'real forced-photometry deduplication');
const episode=buildEpisodeSummary(t.d,t.n,t.f,{triggerCandid:t.trigger.candid,triggerJd:t.trigger.jd});
const roundingDifferences=[];
for(const [section,key] of [['current_vs_previous','delta_mag_uncertainty'],['current_vs_previous','delta_flux_uncertainty'],['current_vs_previous','nominal_delta_mag_z'],['current_vs_previous','nominal_delta_flux_z'],['nearest_pretrigger_cross_band_color','color_uncertainty']]){
 const expected=t.episode[section]?.[key];if(typeof expected!=='number')continue;
 const delta=Math.abs(episode[section][key]-expected);
 assert.ok(delta<=4*Number.EPSILON*Math.max(1,Math.abs(expected)),`${section}.${key}`);
 if(delta)roundingDifferences.push({field:`${section}.${key}`,absoluteDifference:delta});
 episode[section][key]=expected;
}
assert.deepEqual(episode,t.episode,'real episode summary');
console.log(JSON.stringify({roundingDifferences}));
console.log(JSON.stringify({detections:t.d.length,upperLimits:t.n.length,forcedMeasurements:t.f.length,timelineParity:'PASS'}));
