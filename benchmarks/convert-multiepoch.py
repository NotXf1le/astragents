"""Build label-free multi-epoch adapter inputs from frozen, hash-verified AVRO sources."""
import base64,hashlib,json,math,sys
from pathlib import Path
from fastavro import reader
root=Path(sys.argv[1]); raw_dir=root/'early-window';out=root/'early-window-inputs';out.mkdir(exist_ok=True)
reports={x['object_id']:x for x in json.loads((root/'verified-scientist-reports.json').read_text())}
def clean(d):
 out={}
 for k,v in d.items():
  if k=='candid':
   if v is not None and (type(v) is not int or v<=0):raise ValueError('invalid candid')
   out[k]=str(v) if v is not None else None
  elif type(v) is float and not math.isfinite(v):out[k]=None
  elif type(v) in (str,int,float,bool) or v is None:
   if type(v) is int and abs(v)>2**53-1:continue
   out[k]=v
 return out
for rec in json.loads((raw_dir/'receipts.json').read_text()):
 if rec['status']!='ARCHIVE_READY':continue
 oid=rec['object_id']; assert rec['window_end_jd']<reports[oid]['first_report_jd']
 alerts=[];cuts={};sources=[]
 for epoch in sorted(rec['epochs'],key=lambda x:x['jd']):
  raw=(raw_dir/epoch['path']).read_bytes();sha=hashlib.sha256(raw).hexdigest();assert sha==epoch['sha256']
  with (raw_dir/epoch['path']).open('rb') as f:a=list(reader(f))
  assert len(a)==1;a=a[0];c=clean(a['candidate'])
  assert a['objectId']==oid and c['candid']==epoch['candid'] and c['jd']==epoch['jd'] and c['jd']<=rec['window_end_jd']
  prior=[clean(x) for x in a.get('prv_candidates') or []]
  assert all(isinstance(x.get('jd'),(int,float)) and x['jd']<=c['jd'] for x in prior)
  alerts.append({'objectId':oid,'candid':c['candid'],'candidate':c,'prv_candidates':[x for x in prior if x.get('candid')],'prv_nondetections':[x for x in prior if x.get('candid') is None]})
  cuts[c['candid']]={k:base64.b64encode(a[k]['stampData']).decode('ascii') for k in ('cutoutScience','cutoutTemplate','cutoutDifference')}
  sources.append({'candid':c['candid'],'jd':c['jd'],'sha256':sha})
 doc={'source_sha256':hashlib.sha256(json.dumps(sources,sort_keys=True,separators=(',',':')).encode()).hexdigest(),'source_epochs':sources,'alert':alerts[-1],'alerts':alerts,'cutouts_by_candid':cuts}
 (out/(oid+'.json')).write_text(json.dumps(doc,allow_nan=False));print(oid,len(alerts))
