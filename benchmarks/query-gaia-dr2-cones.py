"""Offline science calibration only: fixed pre-cutoff Gaia DR2 astrometry/variable flag.
Queries from trigger coordinates; never from scorer reference IDs."""
import csv,json,hashlib,glob,sys,math
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import requests
from xml.etree import ElementTree as ET
base=Path(sys.argv[1]);out=base/'gaia-dr2-rrlyrae-cones';out.mkdir(exist_ok=True)
inputs=list((base/'variable-controls/calibration-late-inputs').glob('*.json'))+list((base/'bts-frozen-v1/calibration-acquisition/offline-inputs').glob('*.json'))+list((base/'mpc-controls/calibration-inputs').glob('*.json'))+list((base/'artifact-controls').glob('*-input.json'))
endpoint='https://irsa.ipac.caltech.edu/TAP/sync'
def run(path):
 a=json.loads(path.read_text())['alert'];c=a['candidate'];ra,dec,jd=(float(c[k]) for k in ('ra','dec','jd'))
 if not 0<=ra<360 or not -90<=dec<=90 or jd<2458233.5:raise ValueError('invalid/pre-release trigger')
 query=f"SELECT TOP 101 g.source_id,g.ra,g.dec,g.ra_error,g.dec_error,g.pmra,g.pmdec,g.pmra_error,g.pmdec_error,g.ref_epoch,g.phot_variable_flag,r.best_classification,r.pf,r.p1_o FROM gaia_dr2_source AS g LEFT OUTER JOIN gaia_dr2_rrlyrae AS r ON g.source_id=r.source_id WHERE CONTAINS(POINT('ICRS',g.ra,g.dec),CIRCLE('ICRS',{ra:.10f},{dec:.10f},0.001388888889))=1"
 receipt={'objectId':a['objectId'],'candid':a['candid'],'trigger':{'ra':ra,'dec':dec,'jd':jd},'catalog':'Gaia DR2','releaseJd':2458233.5,'endpoint':endpoint,'query':query,'radiusArcsec':5,'status':'UNAVAILABLE'}
 try:
  r=requests.get(endpoint,params={'REQUEST':'doQuery','LANG':'ADQL','FORMAT':'votable','QUERY':query},timeout=50)
  r.raise_for_status()
  if len(r.content)>1024*1024:raise ValueError('response too large')
  root=ET.fromstring(r.content);ns={'v':'http://www.ivoa.net/xml/VOTable/v1.3'}
  statuses=[e.attrib.get('value') for e in root.findall('.//v:INFO',ns) if e.attrib.get('name')=='QUERY_STATUS']
  if statuses!=['OK']:raise ValueError(f'unqualified query status {statuses}')
  table=root.find('.//v:TABLE',ns);fields=[e.attrib['name'] for e in table.findall('v:FIELD',ns)]
  rows=[dict(zip(fields,[e.text for e in row.findall('v:TD',ns)])) for row in table.findall('.//v:TR',ns)]
  if len(rows)>100:raise ValueError('row limit')
  receipt.update(status='COMPLETE',sha256=hashlib.sha256(r.content).hexdigest(),rows=rows)
  (out/(a['objectId']+'.vot')).write_bytes(r.content)
 except Exception as e:receipt['detail']=str(e)[:120]
 return receipt
with ThreadPoolExecutor(max_workers=3) as pool:
 records=list(pool.map(run,sorted(inputs)))
(out/'calibration-receipts.json').write_text(json.dumps(records,indent=2))
print([(r['objectId'],r['status'],len(r.get('rows',[]))) for r in records])
