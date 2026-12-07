"""Convert verified calibration AVRO without exposing MPC reference labels."""
import json,hashlib,base64,math,sys
from pathlib import Path
from fastavro import reader
p=Path(sys.argv[1]);raw=p/'calibration-raw';out=p/'calibration-inputs';out.mkdir(exist_ok=True)
labels={r['candid']:r for r in json.loads((p/'calibration-labels.json').read_text())}
def clean(d):
 result={}
 for k,v in d.items():
  if k=='candid':
   if v is not None and (type(v) is not int or v<=0):raise ValueError('invalid candid')
   result[k]=str(v) if v is not None else None
  elif type(v) is float and not math.isfinite(v):result[k]=None
  elif type(v) in (str,int,float,bool) or v is None:
   if type(v) is int and abs(v)>2**53-1:continue
   result[k]=v
 return result
for r in json.loads((raw/'receipts.json').read_text()):
 if r['status']!='OK':continue
 oid=r['object_id'];f=raw/(oid+'.avro');assert hashlib.sha256(f.read_bytes()).hexdigest()==r['sha256']
 with f.open('rb') as h:aa=list(reader(h))
 assert len(aa)==1;a=aa[0]
 c=clean(a['candidate']);label=labels[r['candid']]
 assert ('candid' not in a or str(a['candid'])==c['candid']) and c['candid']==r['candid'] and c['jd']==r['jd'] and a['objectId']==oid
 sep=math.hypot((c['ra']-label['ra'])*math.cos(math.radians(c['dec'])),c['dec']-label['dec'])*3600
 assert sep<.1
 prior=[clean(x) for x in a.get('prv_candidates') or []]
 assert all(x['jd']<=c['jd'] for x in prior)
 alert={'objectId':oid,'candid':c['candid'],'candidate':c,'prv_candidates':[x for x in prior if x.get('candid')],'prv_nondetections':[x for x in prior if x.get('candid') is None]}
 cuts={k:base64.b64encode(a[k]['stampData']).decode('ascii') for k in ('cutoutScience','cutoutTemplate','cutoutDifference')}
 (out/(oid+'.json')).write_text(json.dumps({'source_sha256':r['sha256'],'alert':alert,'cutouts':cuts},allow_nan=False))
 print(oid,'source-match-arcsec',round(sep,5))
