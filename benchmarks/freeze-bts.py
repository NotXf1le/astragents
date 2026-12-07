"""Freeze public BTS classification labels, split by peak date, and select deterministic pilots.
Labels stay in scorer-only files; model inputs are acquired separately before cutoff.
"""
import csv, collections, hashlib, json, sys
from pathlib import Path
root=Path(sys.argv[1]).resolve()
raw=(root/'bts-download.csv').read_bytes()
rows=list(csv.DictReader(raw.decode().lstrip().splitlines()))
ids=collections.Counter(r['IAUID'] for r in rows)
def group(t):
 if t.startswith('SN Ia'): return 'SN_Ia'
 if t.startswith('SN II'): return 'SN_II'
 if t.startswith(('SN Ib','SN Ic')): return 'SN_Ibc'
 if t.startswith('SLSN'): return 'SLSN'
 if t.startswith('TDE'): return 'TDE'
 if t in ('nova','LBV','LRN','ILRT','Ca-rich','SN Ca-rich-Ca'):return 'rare_other'
 return None
out=root/'bts-frozen-v1'; out.mkdir(exist_ok=True)
data={'calibration':[],'test':[]}; excluded=collections.Counter()
for r in rows:
 t=r['type']; g=group(t)
 if not r['IAUID'] or ids[r['IAUID']]!=1: excluded['missing_or_duplicate_TNS']+=1; continue
 if not r['peakt'] or not g: excluded['missing_peak_or_unmapped_label']+=1; continue
 peak=float(r['peakt'])+2458000
 if not 2458270.5<=peak<2460676.5: excluded['outside_2018June_2024']+=1; continue
 split='calibration' if peak<2459945.5 else 'test'
 data[split].append({'object_id':r['ZTFID'],'tns_id':r['IAUID'],'spectroscopic_label':t,'class_group':g,'peak_jd':peak,'reference':'https://www.wis-tns.org/object/'+r['IAUID'].removeprefix('SN').removeprefix('AT').removeprefix('TDE')})
summary={'raw_sha256':hashlib.sha256(raw).hexdigest(),'raw_rows':len(rows),'excluded':dict(excluded),'splits':{}}
for k,rows in data.items():
 rows.sort(key=lambda r:r['object_id'])
 (out/(k+'-labels.json')).write_text(json.dumps(rows,indent=2))
 counts=collections.Counter(r['class_group'] for r in rows)
 # Pilot is fixed and separate from the whole pool; selects up to 5 each.
 pilot=[]
 for g in sorted(counts):
  group_rows=[r for r in rows if r['class_group']==g]
  pilot.extend(sorted(group_rows,key=lambda r:hashlib.sha256(('bts-frozen-v1:'+k+':'+r['object_id']).encode()).digest())[:5])
 (out/(k+'-pilot-ids.json')).write_text(json.dumps(sorted(r['object_id'] for r in pilot),indent=2))
 (out/(k+'-pilot-labels.json')).write_text(json.dumps(pilot,indent=2))
 summary['splits'][k]={'count':len(rows),'groups':dict(counts),'pilot_count':len(pilot)}
assert not {r['object_id'] for r in data['calibration']} & {r['object_id'] for r in data['test']}
assert not {r['tns_id'] for r in data['calibration']} & {r['tns_id'] for r in data['test']}
(out/'summary.json').write_text(json.dumps(summary,indent=2))
print(json.dumps(summary,indent=2))
