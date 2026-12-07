-- Staging-only bounded event signal outbox. One external publish attempt per
-- persisted job revision; an ambiguous network failure is never retried.
CREATE TABLE web_research_qstash_outbox (
 job_id TEXT NOT NULL REFERENCES web_research_jobs(id) ON DELETE RESTRICT,
 job_revision INTEGER NOT NULL CHECK(job_revision>=0),
 message_key TEXT NOT NULL UNIQUE,
 reserved_at INTEGER NOT NULL CHECK(reserved_at>=0),
 utc_day INTEGER NOT NULL CHECK(utc_day=CAST(reserved_at/86400 AS INTEGER)),
 outcome TEXT NOT NULL CHECK(outcome IN ('RESERVED','SENT','FAILED','CANCELLED')),
 completed_at INTEGER,
 PRIMARY KEY(job_id,job_revision),
 CHECK((outcome='RESERVED')=(completed_at IS NULL)),
 CHECK(completed_at IS NULL OR completed_at>=reserved_at)
);
CREATE INDEX web_research_qstash_outbox_day ON web_research_qstash_outbox(utc_day);
CREATE TRIGGER web_research_qstash_outbox_immutable
BEFORE UPDATE ON web_research_qstash_outbox
WHEN OLD.outcome<>'RESERVED' OR NEW.outcome='RESERVED' OR NEW.job_id<>OLD.job_id
 OR NEW.job_revision<>OLD.job_revision OR NEW.message_key<>OLD.message_key OR NEW.reserved_at<>OLD.reserved_at OR NEW.utc_day<>OLD.utc_day
BEGIN
 SELECT RAISE(ABORT,'IMMUTABLE_QSTASH_OUTBOX');
END;
