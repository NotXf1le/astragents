"""Use the published Kepler-confirmed RR Lyrae tables, then match unique ZTF objects."""
import json,re,math,hashlib,sys
from pathlib import Path
from alerce.core import Alerce
root=Path(sys.argv[1]);t=(root/'molnar2018.txt').read_text()
section=t[t.index('Table A.1. Crossmatch'):t.index('Table A.3. Stars with uncertain')]
rows=[]
for title,part in [('RRab',section.split('Table A.2.')[0]),('RRc',section.split('Table A.2.')[1])]:
 for ln in part.splitlines():
  m=re.match(r'^\s*(\d{18,20})\s+(\d+\.\d+)\s+([+-]?\d+\.\d+)\s+(\d+\.\d+)\s+(RRAB|RRC)\s+(\d+)\s+(\d+\.\d+)\s+(FFI|target)\s*$',ln)
  if m:
   gid,ra,dec,g,gaia,kic,kp,kind=m.groups()
   rows.append({'gaia_dr2_id':gid,'ra':float(ra),'dec':float(dec),'g_mag':float(g),'kepler_type':title,'kic':kic,'kepler_data':kind,'source':'https://arxiv.org/abs/1805.11395'})
assert len({r['gaia_dr2_id'] for r in rows})==len(rows)
groups={'calibration':[],'test':[]}
for typ in ('RRab','RRc'):
 g=sorted([r for r in rows if r['kepler_type']==typ],key=lambda r:hashlib.sha256(('rrlyrae-fixed-v1:'+r['gaia_dr2_id']).encode()).digest())
 groups['calibration']+=g[:len(g)//2];groups['test']+=g[len(g)//2:]
for k,v in groups.items():(root/(k+'-reference.json')).write_text(json.dumps(v,indent=2))
print('group split',len(groups['calibration']),len(groups['test']),flush=True)
a=Alerce(ztf_backend='legacy')
def distance(r,d,ra,dec):return math.hypot(((r-ra+180)%360-180)*math.cos(math.radians(dec)),d-dec)*3600
res=[]
for ref in groups['calibration']:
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
 (root/'calibration-match-receipts.json').write_text(json.dumps(res,indent=2,default=str))
