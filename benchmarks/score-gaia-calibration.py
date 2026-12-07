"""Scorer-only comparison; do not use its labels to build query or context."""
import json,sys
from pathlib import Path
p=Path(sys.argv[1]); refs={r['oid']:r['reference'] for r in json.loads((p/'variable-controls/calibration-match-receipts.json').read_text()) if r['status']=='POSITION_MATCH'}
contexts=json.loads((p/'gaia-dr2-rrlyrae-cones/calibration-contexts.json').read_text())
for x in contexts:
 r=refs.get(x['objectId'])
 if r:
  c=x['context']; near=c.get('nearby',[]); match=next((i for i in near if i['sourceId']==r['gaia_dr2_id']),None)
  print(x['objectId'],c['state'],bool(match),bool(match and str(match.get('rrLyraeClass')).lower()==r['kepler_type'].lower()))
