"""Audit an external AstroAlertBench manifest without treating rounded IDs as evidence.

Fetch pinned source metadata, then pass manifest.csv and metadata.csv explicitly.
No model calls; no label information enters any research input.
"""
import argparse
import collections
import csv
import hashlib
import json
import re
from pathlib import Path

p = argparse.ArgumentParser()
p.add_argument("manifest", type=Path)
p.add_argument("metadata", type=Path)
args = p.parse_args()

def load(path):
    with path.open(newline="", encoding="utf-8-sig") as f:
        return list(csv.DictReader(f))

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

rows, files = load(args.manifest), load(args.metadata)
by_oid = {r["oid"]: r for r in files}
assert len(rows) == len({r["oid"] for r in rows}) == len(files) == len(by_oid)
assert all(by_oid[r["oid"]]["target_class"] == r["target_class"] for r in rows)
counts = collections.Counter(r["target_class"] for r in rows)
exact = [r for r in rows if re.fullmatch(r"[1-9][0-9]*", r["candid_used"])]
quality = ["nbad", "mindtoedge", "drb", "jd"]
summary = {
    "manifest_sha256": digest(args.manifest),
    "metadata_sha256": digest(args.metadata),
    "objects": len(rows),
    "label_counts": dict(sorted(counts.items())),
    "canonical_candid_rows": len(exact),
    "noncanonical_candid_rows": len(rows) - len(exact),
    "aggregate_vs_alert_history_count_mismatch": sum(float(r["ndethist"]) != float(r["alert_ndethist"]) for r in rows),
    "alert_history_count_one": sum(float(r["alert_ndethist"]) == 1 for r in rows),
    "missing_epoch_fields": [k for k in quality if k not in rows[0]],
    "canonical_packet_admissions_from_manifest_alone": sum(1 for r in exact if all(r.get(k) for k in ["nbad", "mindtoedge", "jd"]) and all(r.get(k) for k in ["cutoutScience", "cutoutTemplate", "cutoutDifference"])),
    "decision": "require exact source alerts, timestamps and original FITS before paired pipeline replay",
}
print(json.dumps(summary, indent=2, sort_keys=True))
