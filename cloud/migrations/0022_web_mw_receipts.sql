-- Staging schema; no provider acquisition is activated by this file.
CREATE TABLE web_mw_receipts (
 job_id TEXT NOT NULL REFERENCES web_research_jobs(id) ON DELETE RESTRICT,
 domain TEXT NOT NULL CHECK(domain IN ('X_RAY','INFRARED','ULTRAVIOLET','RADIO')),
 call_id TEXT NOT NULL,
 packet_hash TEXT NOT NULL CHECK(length(packet_hash)=64 AND packet_hash NOT GLOB '*[^0-9a-f]*'),
 generation INTEGER NOT NULL CHECK(generation>0),
 revision INTEGER NOT NULL CHECK(revision>=0),
 lease_owner TEXT NOT NULL,
 reserved_at INTEGER NOT NULL CHECK(reserved_at>=0),
 artifact_sha256 TEXT CHECK(artifact_sha256 IS NULL OR (length(artifact_sha256)=64 AND artifact_sha256 NOT GLOB '*[^0-9a-f]*')),
 persisted_at INTEGER CHECK(persisted_at IS NULL OR persisted_at>=reserved_at*1000),
 PRIMARY KEY(job_id,domain),
 UNIQUE(job_id,call_id),
 CHECK((artifact_sha256 IS NULL)=(persisted_at IS NULL))
);
CREATE TRIGGER web_mw_receipt_immutable
BEFORE UPDATE ON web_mw_receipts
WHEN OLD.artifact_sha256 IS NOT NULL OR NEW.job_id<>OLD.job_id OR NEW.domain<>OLD.domain
 OR NEW.call_id<>OLD.call_id OR NEW.packet_hash<>OLD.packet_hash OR NEW.generation<>OLD.generation
 OR NEW.revision<>OLD.revision OR NEW.lease_owner<>OLD.lease_owner OR NEW.reserved_at<>OLD.reserved_at
 OR NEW.artifact_sha256 IS NULL OR NEW.persisted_at IS NULL
BEGIN
 SELECT RAISE(ABORT,'IMMUTABLE_MW_RECEIPT');
END;
