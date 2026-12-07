"""Convert explicitly report-verified ZTF archival alerts to a lossless, limited offline adapter."""
import base64, hashlib, json, math, sys
from pathlib import Path
from fastavro import reader
root=Path(sys.argv[1]); output=root/'offline-inputs';output.mkdir(exist_ok=True)
records=json.loads((root/'verified-scientist-reports.json').read_text())
def clean(d):
 out={}
 for k,v in d.items():
  if k=='candid':
   if v is not None and (type(v) is not int or v<=0): raise ValueError('invalid candid')
   out[k]=str(v) if v is not None else None
  elif type(v) is float and not math.isfinite(v):out[k]=None
  elif type(v) in (str,int,float,bool) or v is None:
   if type(v) is int and abs(v)>2**53-1: continue # unsupported integer semantics; never round
   out[k]=v
 return out
for rec in records:
 if rec['cutoff_status']!='BEFORE_REPORTED_CLASSIFICATION':continue
 oid=rec['object_id']; raw=(root/'raw'/(oid+'.avro')).read_bytes()
 assert hashlib.sha256(raw).hexdigest()==rec['raw_alert_sha256']
 with (root/'raw'/(oid+'.avro')).open('rb') as stream:
  rows=list(reader(stream))
 assert len(rows)==1
 a=rows[0]; c=clean(a['candidate'])
 assert a['objectId']==oid and c['jd']==rec['raw_alert_jd'] and c['jd']<rec['first_report_jd']
 prior=[clean(x) for x in a.get('prv_candidates') or []]
 assert all(isinstance(x.get('jd'),(int,float)) and x['jd']<=c['jd'] for x in prior)
 alert={'objectId':oid,'candid':c['candid'],'candidate':c,'prv_candidates':[x for x in prior if x.get('candid')],'prv_nondetections':[x for x in prior if x.get('candid') is None]}
 cuts={k:base64.b64encode(a[k]['stampData']).decode('ascii') for k in ('cutoutScience','cutoutTemplate','cutoutDifference')}
 doc={'source_sha256':rec['raw_alert_sha256'],'alert':alert,'cutouts':cuts}
 (output/(oid+'.json')).write_text(json.dumps(doc,allow_nan=False))
 print(oid,c['candid'],len(prior))
