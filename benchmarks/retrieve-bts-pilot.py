"""Retrieve the first available archival alert for calibration only, not test labels."""
import json, hashlib, io, sys
from pathlib import Path
from alerce.core import Alerce
from fastavro import reader
root=Path(sys.argv[1]).resolve()
ids=json.loads((root/'bts-frozen-v1'/'calibration-pilot-ids.json').read_text())
out=root/'bts-frozen-v1'/'calibration-acquisition'; inputs=out/'raw'; inputs.mkdir(parents=True,exist_ok=True)
client=Alerce(ztf_backend='legacy')
receipts_path=out/'receipts.json'
receipts=json.loads(receipts_path.read_text()) if receipts_path.exists() else []
seen={r['object_id'] for r in receipts if r['status']=='OK'}
for oid in ids:
 if oid in seen: continue
 try:
  b=client.get_avro(oid=oid,survey='ztf')
  a=list(reader(io.BytesIO(b))); assert len(a)==1; a=a[0]; c=a['candidate']
  assert a['objectId']==oid and type(c['candid']) is int and c['candid']>0
  assert all(a.get(k,{}).get('stampData') for k in ['cutoutScience','cutoutTemplate','cutoutDifference'])
  assert all(not d.get('jd') or d['jd']<=c['jd'] for d in (a.get('prv_candidates') or []))
  assert all(c.get(k) is not None for k in ['jd','nbad','mindtoedge','magpsf','sigmapsf'])
  (inputs/(oid+'.avro')).write_bytes(b)
  row={'object_id':oid,'status':'OK','candid':str(c['candid']),'jd':c['jd'],'sha256':hashlib.sha256(b).hexdigest(),'prior_count':len(a.get('prv_candidates') or [])}
 except Exception as e:
  row={'object_id':oid,'status':'ACQUISITION_FAILED','error_type':type(e).__name__,'detail':str(e)[:180]}
 receipts=[r for r in receipts if r['object_id']!=oid]+[row]
 receipts_path.write_text(json.dumps(receipts,indent=2,sort_keys=True)); print(row,flush=True)
