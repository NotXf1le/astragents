-- Staging-only signed callback admission. One authenticated message consumes
-- at most one bounded worker turn; no user ID or candidate in the delivery.
CREATE TABLE web_research_qstash_receipts (
 message_id TEXT PRIMARY KEY,
 signature_hash TEXT NOT NULL UNIQUE CHECK(length(signature_hash)=64 AND signature_hash NOT GLOB '*[^0-9a-f]*'),
 received_at INTEGER NOT NULL CHECK(received_at>=0),
 utc_day INTEGER NOT NULL CHECK(utc_day=CAST(received_at/86400 AS INTEGER)),
 outcome TEXT NOT NULL CHECK(outcome IN ('RESERVED','DONE','FAILED')),
 completed_at INTEGER,
 CHECK((outcome='RESERVED')=(completed_at IS NULL)),
 CHECK(completed_at IS NULL OR completed_at>=received_at)
);
CREATE INDEX web_research_qstash_day ON web_research_qstash_receipts(utc_day);
CREATE TRIGGER web_research_qstash_receipt_immutable
BEFORE UPDATE ON web_research_qstash_receipts
WHEN OLD.outcome<>'RESERVED' OR NEW.outcome='RESERVED' OR NEW.message_id<>OLD.message_id
 OR NEW.signature_hash<>OLD.signature_hash OR NEW.received_at<>OLD.received_at OR NEW.utc_day<>OLD.utc_day
BEGIN
 SELECT RAISE(ABORT,'IMMUTABLE_QSTASH_RECEIPT');
END;
