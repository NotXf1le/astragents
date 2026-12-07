"""Independently compare archived VOTable rows and receipt; never use scorer labels."""
from pathlib import Path
from xml.etree import ElementTree as ET
import hashlib,json,sys
p=Path(sys.argv[1]);records=json.loads((p/'calibration-receipts.json').read_text())
ns={'v':'http://www.ivoa.net/xml/VOTable/v1.3'}
for r in records:
 if r['status']!='COMPLETE':continue
 raw=(p/(r['objectId']+'.vot')).read_bytes()
 assert hashlib.sha256(raw).hexdigest()==r['sha256']
 root=ET.fromstring(raw)
 assert [e.attrib.get('value') for e in root.findall('.//v:INFO',ns) if e.attrib.get('name')=='QUERY_STATUS']==['OK']
 table=root.find('.//v:TABLE',ns)
 fields=[e.attrib['name'] for e in table.findall('v:FIELD',ns)]
 rows=[]
 for tr in table.findall('.//v:TR',ns):
  vals=[e.text for e in tr.findall('v:TD',ns)]
  assert len(vals)==len(fields)
  rows.append(dict(zip(fields,vals)))
 assert rows==r['rows'] and len(rows)<=100
print('Verified immutable receipts:',sum(r['status']=='COMPLETE' for r in records))
