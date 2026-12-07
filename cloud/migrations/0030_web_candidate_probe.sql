-- One explicitly enabled, signed QStash diagnostic, with no credit or model call.
CREATE TABLE web_candidate_probe_receipts (
 id TEXT PRIMARY KEY CHECK(id='release-live-v1'),
 created_at INTEGER NOT NULL,
 completed_at INTEGER,
 state TEXT NOT NULL CHECK(state IN ('RUNNING','VERIFIED','FAILED')),
 packet_id TEXT,
 source_object_id TEXT,
 trigger_jd REAL,
 CHECK((state='RUNNING')=(completed_at IS NULL))
);
