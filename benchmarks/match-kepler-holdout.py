"""Use the published Kepler-confirmed RR Lyrae tables, then match unique ZTF objects."""
import json,re,math,hashlib,sys
from pathlib import Path
from alerce.core import Alerce
root=Path(sys.argv[1]); refs=[{k:r[k] for k in ['gaia_dr2_id','ra','dec']} for r in json.loads((root/'test-reference.json').read_text())]
a=Alerce(ztf_backend='legacy')
def distance(r,d,ra,dec):return math.hypot(((r-ra+180)%360-180)*math.cos(math.radians(dec)),d-dec)*3600
res=[]
for ref in refs:
 try:
  matches=a.query_objects(ra=ref['ra'],dec=ref['dec'],radius=2,format='json',survey='ztf',page_size=10)
  if isinstance(matches,dict):matches=matches.get('items',[])
  candidates=[(distance(float(x['meanra']),float(x['meandec']),ref['ra'],ref['dec']),x) for x in matches if x.get('meanra') is not None and x.get('meandec') is not None]
  candidates=[(d,x) for d,x in candidates if d<=1]
  if len(candidates)!=1:result={'reference':ref,'status':'NO_UNIQUE_MATCH','count':len(candidates)}
  else:
   d,x=candidates[0];result={'reference':ref,'status':'POSITION_MATCH','oid':x['oid'],'separation_arcsec':d,'observed_first_mjd':x.get('firstmjd')}
 except Exception as e:result={'reference':ref,'status':'RETRIEVAL_FAILED','error':str(e)[:120]}
 res.append(result);print(ref['gaia_dr2_id'],result['status'],result.get('oid'),flush=True)
 (root/'test-match-receipts.json').write_text(json.dumps(res,indent=2,default=str))
