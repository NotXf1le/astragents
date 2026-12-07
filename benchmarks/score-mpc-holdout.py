"""Held-out scorer; never pass this output or labels into the researcher."""
import json,math,sys
from pathlib import Path
p=Path(sys.argv[1]);ref={r['candid']:r for r in json.loads((p/'test-labels.json').read_text())};records=[]
for inputfile in sorted((p/'test-inputs').glob('*.json')):
 x=json.loads(inputfile.read_text());a=x['alert'];c=a['candidate'];r=ref[a['candid']];v=json.loads((p/'test-replays'/inputfile.name).read_text())
 sep=math.hypot(((c['ra']-r['ra']+180)%360-180)*math.cos(math.radians(c['dec'])),c['dec']-r['dec'])*3600
 assert a['objectId']==r['object_id'] and abs(c['jd']-r['jd'])<1e-6 and sep<.1
 records.append({'object_id':a['objectId'],'physical_group':r['mpc_permid'],'verification':v['verification'],'followup_gate':v.get('web',{}).get('scriptedFollowUpGate'),'source_separation_arcsec':sep})
print(json.dumps(records,indent=2));print('independent physical groups:',len({r['physical_group'] for r in records}))
