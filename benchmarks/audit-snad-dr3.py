"""Audit SNAD DR3 expert annotations, preserving light-curve-level semantics."""
import csv, hashlib, collections, json, sys
from pathlib import Path
root=Path(sys.argv[1]);rows=[];sources={}
for name in ('deep','disk','m31'):
 p=root/(name+'_maria.csv'); raw=p.read_bytes()
 with p.open(newline='',encoding='utf-8-sig') as f:data=list(csv.DictReader(f))
 sources[name]={'sha256':hashlib.sha256(raw).hexdigest(),'count':len(data)}
 rows.extend({'field':name,'dr_source_id':r['oid'],'tag':r['tag'],'detail':r['tag_detailed'],'comments':r['Comments']} for r in data)
assert len(rows)==len({r['dr_source_id'] for r in rows})
out={'total':len(rows),'sources':sources,'labels':dict(collections.Counter(r['tag'] for r in rows)),'artifact_subtypes':dict(collections.Counter(r['detail'] for r in rows if r['tag']=='artefact'))}
print(json.dumps(out,indent=2))
