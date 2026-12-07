"""Match author-published figure panels to raw ZTF AVRO pixels, not OID alone.
Carvajal et al. A&A 697 A119, figure 1; arXiv:2411.03258, page 2.
Run pdfimages -f 2 -l 2 -png satellite.pdf fig1/stamp first.
The figure-to-plane mapping is from the publication's explicit row captions.
"""
import sys,hashlib,json,io,gzip,base64,math
from pathlib import Path
import numpy as np
def ranks(v):
 _,inv,counts=np.unique(v,return_inverse=True,return_counts=True)
 return (np.cumsum(counts)-.5*counts)[inv]
def spearman(a,b):
 return np.corrcoef(ranks(a),ranks(b))[0,1]
from PIL import Image
from astropy.io import fits
from fastavro import reader
from alerce.core import Alerce
p=Path(sys.argv[1]);out=p/'published-raw';out.mkdir(exist_ok=True)
c=Alerce(ztf_backend='legacy')
refs=[('ZTF18acgkbtq','d','BAD_SUBTRACTION',9,10),('ZTF21abcjklk','e','SATELLITE_GLINT',12,13),('ZTF21acaigul','f','SATELLITE_GLINT',15,16)]
def clean(r):
 return {k:(str(v) if k=='candid' and v is not None else None if type(v) is float and not math.isfinite(v) else v) for k,v in r.items() if (type(v) in (str,int,float,bool) or v is None) and (type(v) is not int or abs(v)<2**53 or k=='candid')}
def pix(b):
 with fits.open(io.BytesIO(gzip.decompress(b))) as f:return np.asarray(f[0].data,dtype=float)
def compare(a,im):
 # Author PDF rasters are resampled visualizations. Match both planes
 # independently using rank structure; ignore display saturation endpoints.
 im=np.asarray(Image.open(im).convert('L').resize((a.shape[1],a.shape[0]),Image.Resampling.BOX),float)
 vals=[]
 for flip in [False,True]:
  for rot in range(4):
   x=np.rot90(np.fliplr(a) if flip else a,rot)
   passmask=np.isfinite(x)&(im>0)&(im<255)
   val=spearman(x[passmask],im[passmask]) if passmask.sum()>500 else float('nan')
   if np.isfinite(val):vals.append((float(val),flip,rot,int(passmask.sum())))
 return max(vals) if vals else (-1,False,0,0)
records=[]
for oid,panel,label,sc,di in refs:
 rows=c.query_detections(oid,format='json',survey='ztf')
 stamped=[d for d in rows if d.get('has_stamp')];scores=[]
 for d in stamped:
  cid=int(d['candid']);b=c.get_avro(oid=oid,candid=cid,survey='ztf');a=list(reader(io.BytesIO(b)))[0]
  assert a['objectId']==oid and a['candidate']['candid']==cid and abs(a['candidate']['jd']-d['mjd']-2400000.5)<1e-6
  s=compare(pix(a['cutoutScience']['stampData']),p/'fig1'/f'stamp-{sc:03}.png')
  diff=compare(pix(a['cutoutDifference']['stampData']),p/'fig1'/f'stamp-{di:03}.png')
  scores.append({'candid':str(cid),'jd':a['candidate']['jd'],'science':s,'difference':diff,'sha256':hashlib.sha256(b).hexdigest()})
  (out/f'{oid}-{cid}.avro').write_bytes(b)
 record={'oid':oid,'panel':panel,'label':label,'candidates':scores}
 # Strict image identity admission: high correlation on both independent
 # planes, matching orientation, and uniquely highest by a clear margin.
 eligible=[s for s in scores if s['science'][0]>=.90 and s['difference'][0]>=.90 and s['science'][1:3]==s['difference'][1:3]]
 if len(eligible)==1 and all(min(eligible[0]['science'][0],eligible[0]['difference'][0])-min(s['science'][0],s['difference'][0])>=.10 for s in scores if s is not eligible[0]):
  match=eligible[0];record['admitted']=match
  path=out/f"{oid}-{match['candid']}.avro";a=list(reader(path.open('rb')))[0];cc=clean(a['candidate'])
  prior=[clean(x) for x in a.get('prv_candidates') or []];assert all(x['jd']<=cc['jd'] for x in prior)
  alert={'objectId':oid,'candid':cc['candid'],'candidate':cc,'prv_candidates':[x for x in prior if x.get('candid')],'prv_nondetections':[x for x in prior if x.get('candid') is None]}
  cutouts={k:base64.b64encode(a[k]['stampData']).decode('ascii') for k in ['cutoutScience','cutoutTemplate','cutoutDifference']}
  (out/f'{oid}-input.json').write_text(json.dumps({'source_sha256':match['sha256'],'alert':alert,'cutouts':cutouts},allow_nan=False))
 records.append(record);print(record,flush=True)
(out/'match-receipts.json').write_text(json.dumps(records,indent=2))
