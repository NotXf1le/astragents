"""Fetch the last eligible pre-2023 alert of each calibration variable; separate frozen window."""
import json,hashlib,io,math,sys
from pathlib import Path
from alerce.core import Alerce
from fastavro import reader
p=Path(sys.argv[1]);out=p/'calibration-late-raw';out.mkdir(exist_ok=True)
client=Alerce(ztf_backend='legacy')
records=[]
def sep(ra,dec,ref):return math.hypot(((ra-ref['ra']+180)%360-180)*math.cos(math.radians(ref['dec'])),dec-ref['dec'])*3600
for row in json.loads((p/'calibration-match-receipts.json').read_text()):
 if row['status']!='POSITION_MATCH':continue
 oid=row['oid'];ref=row['reference'];rec={'oid':oid,'status':'UNAVAILABLE'}
 try:
  ds=client.query_detections(oid,format='json',survey='ztf')
  valid=sorted([x for x in ds if 2458484.5<=x['mjd']+2400000.5<2459945.5 and x.get('has_stamp') and sep(x['ra'],x['dec'],ref)<=1],key=lambda x:(x['mjd'],int(x['candid'])))
  if len(valid)<2:raise ValueError('fewer than two position-consistent post-publication observations')
  d=valid[-1];candid=int(d['candid']);b=client.get_avro(oid=oid,candid=candid,survey='ztf')
  av=list(reader(io.BytesIO(b)));assert len(av)==1;a=av[0];c=a['candidate']
  assert a['objectId']==oid and c['candid']==candid and abs(c['jd']-d['mjd']-2400000.5)<1e-6 and sep(c['ra'],c['dec'],ref)<=1
  assert all(a.get(k,{}).get('stampData') for k in ['cutoutScience','cutoutTemplate','cutoutDifference'])
  assert all(not x.get('jd') or x['jd']<=c['jd'] for x in a.get('prv_candidates') or [])
  (out/(oid+'.avro')).write_bytes(b)
  rec={'oid':oid,'status':'OK','candid':str(candid),'jd':c['jd'],'sha256':hashlib.sha256(b).hexdigest(),'separation_arcsec':sep(c['ra'],c['dec'],ref),'positional_epochs':len(valid)}
 except Exception as e:rec['detail']=str(e)[:140]
 records.append(rec);print(rec,flush=True);(out/'receipts.json').write_text(json.dumps(records,indent=2))
