"""Retrieve fixed early 7-day multi-epoch inputs for verified calibration objects."""
import json,io,hashlib,sys
from pathlib import Path
from alerce.core import Alerce
from fastavro import reader
root=Path(sys.argv[1]).resolve()
records=json.loads((root/'verified-scientist-reports.json').read_text())
out=root/'early-window';out.mkdir(exist_ok=True)
client=Alerce(ztf_backend='legacy')
summary=[]
for rec in records:
 if rec['cutoff_status']!='BEFORE_REPORTED_CLASSIFICATION': continue
 oid=rec['object_id']; result={'object_id':oid,'status':'UNKNOWN','epochs':[]}
 try:
  dets=client.query_detections(oid,format='json',survey='ztf')
  detections=sorted((x for x in dets if isinstance(x.get('mjd'),(int,float)) and str(x.get('candid','')).isdigit()),key=lambda x:(x['mjd'],int(x['candid'])))
  assert detections
  start=detections[0]['mjd']+2400000.5; limit=start+7
  result.update(first_detection_jd=start,window_end_jd=limit)
  if limit>=rec['first_report_jd']:
   result['status']='WINDOW_OVERLAPS_CLASSIFICATION'
  else:
   val=[d for d in detections if d['mjd']+2400000.5<=limit and d.get('has_stamp')]
   # pin last available alert and use at most one per rounded observing night, deterministic.
   by_night={}
   for d in val:by_night[int(d['mjd']+1)]=d
   selected=sorted(by_night.values(),key=lambda d:d['mjd'])[:8]
   for d in selected:
    try:
     c=int(d['candid']); b=client.get_avro(oid=oid,candid=c,survey='ztf')
     a=list(reader(io.BytesIO(b)));assert len(a)==1; a=a[0]; x=a['candidate']
     assert a['objectId']==oid and x['candid']==c and abs(x['jd']-d['mjd']-2400000.5)<1e-6
     assert all(a.get(k,{}).get('stampData') for k in ['cutoutScience','cutoutTemplate','cutoutDifference'])
     assert all(not t.get('jd') or t['jd']<=x['jd'] for t in (a.get('prv_candidates') or []))
     path=out/(oid+'-'+str(c)+'.avro');path.write_bytes(b)
     result['epochs'].append({'candid':str(c),'jd':x['jd'],'sha256':hashlib.sha256(b).hexdigest(),'path':path.name})
    except Exception as e: result.setdefault('failures',[]).append({'candid':str(d['candid']),'type':type(e).__name__,'message':str(e)[:160]})
   result['status']='ARCHIVE_READY' if result['epochs'] else 'NO_EARLY_ARCHIVE_STAMPS'
 except Exception as e:result['status']='ACQUISITION_FAILED';result['detail']=str(e)[:160]
 summary.append(result); (out/'receipts.json').write_text(json.dumps(summary,indent=2)); print(oid,result['status'],len(result['epochs']),flush=True)
