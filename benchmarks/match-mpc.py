"""Match exact Fink ZTF alerts to submitted MPC Palomar astrometry.
Source association is published by MPC, based on the same exposure, not independent photons.
No orbit propagation, no guessed matches, no classification input to replay.
"""
import csv,json,datetime,math,hashlib,sys
from pathlib import Path
root=Path(sys.argv[1]).resolve()
def hashfile(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def jdtime(s):return datetime.datetime.fromisoformat(s.replace('Z','+00:00')).timestamp()/86400+2440587.5
def sep(a,b,c,d):
 ra=math.radians((c-a+180)%360-180);de=math.radians(d-b)
 h=math.sin(de/2)**2+math.cos(math.radians(b))*math.cos(math.radians(d))*math.sin(ra/2)**2
 return math.degrees(2*math.asin(math.sqrt(max(0,min(1,h)))))*3600
results={'calibration':[],'test':[]};summary={}
for split,nums in [('calibration',['101394','98893']),('test',['8467','1922'])]:
 for n in nums:
  mp=root/(n+'.json');fp=root/(n+'-fink.csv')
  if not(mp.exists() and fp.exists()):continue
  obs=json.loads(mp.read_text())[0]['ADES_DF']
  with fp.open() as f: rows=list(csv.DictReader(f))
  q=[(jdtime(r['obstime']),r) for r in obs if r.get('stn')=='I41' and not r.get('deprecated') and str(r.get('permid'))==n]
  accepted=[]
  for x in rows:
   jd=float(x['i:jd'])
   if str(x.get('sso_number'))!=n or str(x.get('i:ssnamenr'))!=n or not x['i:candid'].isdigit():continue
   if split=='calibration' and not 2458270.5<=jd<2459945.5:continue
   if split=='test' and not 2458270.5<=jd<2459945.5:continue # separate designation holdout; 2023-24 I41 submission coverage unavailable
   candidates=[]
   for oj,r in q:
    seconds=abs(oj-jd)*86400
    if seconds>60:continue
    arcsec=sep(float(x['i:ra']),float(x['i:dec']),float(r['ra']),float(r['dec']))
    if arcsec<=2:candidates.append((seconds,arcsec,r))
   if len(candidates)!=1:continue
   dt,dist,r=candidates[0]
   accepted.append({'object_id':x['i:objectId'],'candid':x['i:candid'],'jd':jd,'ra':float(x['i:ra']),'dec':float(x['i:dec']),'class':'KNOWN_ASTEROID','mpc_permid':n,'mpc_obs_id':r['obsid'],'mpc_obs_utc':r['obstime'],'mpc_station':r['stn'],'time_delta_s':dt,'angular_delta_arcsec':dist,'mpc_response_sha256':hashfile(mp),'fink_response_sha256':hashfile(fp)})
  summary[n]={'split':split,'fink_rows':len(rows),'mpc_rows':len(obs),'unique_same_exposure_matches':len(accepted)}
  results[split].extend(accepted)
for k,rows in results.items():
 assert len({x['candid'] for x in rows})==len(rows)
 (root/(k+'-labels.json')).write_text(json.dumps(rows,indent=2))
 pilot=[]
 for n in sorted({x['mpc_permid'] for x in rows}):
  group=[x for x in rows if x['mpc_permid']==n]
  pilot.extend(sorted(group,key=lambda r:hashlib.sha256(('mpc-fixed-v1:'+k+':'+r['candid']).encode()).digest())[:3])
 (root/(k+'-pilot-ids.json')).write_text(json.dumps([{'object_id':r['object_id'],'candid':r['candid'],'jd':r['jd']} for r in pilot],indent=2))
assert not {r['mpc_permid'] for r in results['calibration']} & {r['mpc_permid'] for r in results['test']}
(root/'summary.json').write_text(json.dumps(summary,indent=2))
print(json.dumps(summary,indent=2))
