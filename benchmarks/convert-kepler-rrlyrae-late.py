"""Prepare raw, label-free archives from position-verified variable-star calibration inputs."""
import base64,hashlib,json,math,sys
from pathlib import Path
from fastavro import reader
p=Path(sys.argv[1]);out=p/'calibration-late-inputs';out.mkdir(exist_ok=True);raw=p/'calibration-late-raw'
def clean(d):
 r={}
 for k,v in d.items():
  if k=='candid':
   if v is not None and (type(v) is not int or v<=0):raise ValueError('bad candid')
   r[k]=str(v) if v is not None else None
  elif type(v) is float and not math.isfinite(v):r[k]=None
  elif type(v) in (str,int,float,bool) or v is None:
   if type(v) is int and abs(v)>2**53-1:continue
   r[k]=v
 return r
for rec in json.loads((raw/'receipts.json').read_text()):
 if rec['status']!='OK':continue
 oid=rec['oid'];path=raw/(oid+'.avro');assert hashlib.sha256(path.read_bytes()).hexdigest()==rec['sha256']
 with path.open('rb') as f:a=list(reader(f))
 assert len(a)==1;a=a[0];c=clean(a['candidate'])
 assert c['candid']==rec['candid'] and c['jd']==rec['jd'] and a['objectId']==oid
 prior=[clean(x) for x in a.get('prv_candidates') or []]
 assert all(x['jd']<=c['jd'] for x in prior)
 alert={'objectId':oid,'candid':c['candid'],'candidate':c,'prv_candidates':[x for x in prior if x.get('candid')],'prv_nondetections':[x for x in prior if x.get('candid') is None]}
 cuts={k:base64.b64encode(a[k]['stampData']).decode('ascii') for k in ('cutoutScience','cutoutTemplate','cutoutDifference')}
 (out/(oid+'.json')).write_text(json.dumps({'source_sha256':rec['sha256'],'alert':alert,'cutouts':cuts},allow_nan=False))
