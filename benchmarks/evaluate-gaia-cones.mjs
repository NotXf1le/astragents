import {readFile,writeFile} from 'node:fs/promises';
import {gaiaPositionalContext} from '../cloud/runner-js/gaia-positional-context.mjs';
import {sha256Hex} from '../cloud/runner-js/json.mjs';
const dir=process.argv[2];
const rows=JSON.parse(await readFile(dir+'/calibration-receipts.json','utf8'));
for(const r of rows)if(r.status==='COMPLETE'){
 const bytes=await readFile(dir+'/'+r.objectId+'.vot');if(await sha256Hex(bytes)!==r.sha256)throw Error('RAW_RESPONSE_HASH_MISMATCH');
}
const out=rows.map(r=>({objectId:r.objectId,candid:r.candid,context:gaiaPositionalContext(r)}));
await writeFile(dir+'/calibration-contexts.json',JSON.stringify(out,null,2));
const counts={};for(const x of out){const k=x.context.state;counts[k]=(counts[k]??0)+1};console.log(counts);
