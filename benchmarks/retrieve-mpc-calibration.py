"""Retrieve calibration original alert packets only; test labels remain unconsumed."""
import json,io,hashlib,sys
from pathlib import Path
from alerce.core import Alerce
from fastavro import reader
root=Path(sys.argv[1]);out=root/'calibration-raw';out.mkdir(exist_ok=True)
client=Alerce(ztf_backend='legacy')
results=[]
for rec in json.loads((root/'calibration-pilot-ids.json').read_text()):
 try:
  b=client.get_avro(oid=rec['object_id'],candid=int(rec['candid']),survey='ztf');a=list(reader(io.BytesIO(b)));assert len(a)==1
  a=a[0];c=a['candidate'];assert a['objectId']==rec['object_id'] and str(c['candid'])==rec['candid'] and abs(c['jd']-rec['jd'])<1e-6
  assert all(a.get(k,{}).get('stampData') for k in ['cutoutScience','cutoutTemplate','cutoutDifference'])
  assert all(not r.get('jd') or r['jd']<=c['jd'] for r in a.get('prv_candidates') or [])
  (out/(rec['object_id']+'.avro')).write_bytes(b)
  result={**rec,'status':'OK','sha256':hashlib.sha256(b).hexdigest()}
 except Exception as e:result={**rec,'status':'UNAVAILABLE','detail':str(e)[:150]}
 results.append(result);print(result,flush=True);(out/'receipts.json').write_text(json.dumps(results,indent=2))
