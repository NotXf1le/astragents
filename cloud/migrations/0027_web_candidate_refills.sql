-- Browser candidate acquisition, independent of legacy node sessions and pool slots.
CREATE TABLE web_candidate_refills (
 id TEXT PRIMARY KEY,
 reserved_for_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 protocol_version TEXT NOT NULL,
 request_key TEXT NOT NULL,
 funding TEXT NOT NULL CHECK(funding IN ('PLATFORM','BYOK')),
 credential_id TEXT REFERENCES web_research_credential_refs(id),
 resolved_at INTEGER,

 state TEXT NOT NULL CHECK(state IN ('QUEUED','RUNNING','SUCCEEDED','FAILED','CANCELLED')),
 runner_id TEXT,
 claimed_at INTEGER,
 lease_expires_at INTEGER,
 object_round_id TEXT REFERENCES object_rounds(id) ON DELETE RESTRICT,
 failure_code TEXT,
 created_at INTEGER NOT NULL,
 completed_at INTEGER,
 UNIQUE(reserved_for_user_id,request_key),
 CHECK((funding='PLATFORM' AND credential_id IS NULL) OR (funding='BYOK' AND credential_id IS NOT NULL)),
 CHECK((state='QUEUED' AND claimed_at IS NULL AND lease_expires_at IS NULL AND completed_at IS NULL)
 OR(state='RUNNING' AND runner_id IS NOT NULL AND claimed_at IS NOT NULL AND lease_expires_at IS NOT NULL AND completed_at IS NULL)
 OR(state IN ('SUCCEEDED','FAILED','CANCELLED') AND completed_at IS NOT NULL))
);
CREATE UNIQUE INDEX web_candidate_single_active ON web_candidate_refills((1)) WHERE state IN ('QUEUED','RUNNING') OR (state='SUCCEEDED' AND resolved_at IS NULL);

-- Candidate admission and cancellation serialize through the admission trigger.
CREATE TRIGGER web_candidate_admission_guard BEFORE INSERT ON web_research_admissions
WHEN EXISTS(SELECT 1 FROM web_candidate_refills WHERE id=NEW.id OR (reserved_for_user_id=NEW.user_id AND request_key=NEW.request_key))
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM web_candidate_refills WHERE id=NEW.id AND reserved_for_user_id=NEW.user_id AND request_key=NEW.request_key AND state='SUCCEEDED' AND resolved_at IS NULL AND object_round_id=NEW.round_id AND funding=NEW.funding AND credential_id IS NEW.credential_id) THEN RAISE(ABORT,'CANDIDATE_REQUEST_INVALID') END;
END;
CREATE TRIGGER web_candidate_admitted AFTER INSERT ON web_research_admissions
BEGIN UPDATE web_candidate_refills SET resolved_at=NEW.created_at WHERE id=NEW.id AND state='SUCCEEDED'; END;
CREATE TABLE web_candidate_signals (
 refill_id TEXT PRIMARY KEY REFERENCES web_candidate_refills(id),
 message_key TEXT NOT NULL UNIQUE, reserved_at INTEGER NOT NULL, utc_day INTEGER NOT NULL,
 outcome TEXT NOT NULL CHECK(outcome IN ('RESERVED','SENT','FAILED','CANCELLED')),
 completed_at INTEGER
);

CREATE TRIGGER web_candidate_round_reserved BEFORE INSERT ON web_research_admissions
WHEN EXISTS(SELECT 1 FROM web_candidate_refills WHERE object_round_id=NEW.round_id AND state='SUCCEEDED' AND resolved_at IS NULL AND id<>NEW.id)
BEGIN SELECT RAISE(ABORT,'ROUND_RESERVED'); END;

CREATE TRIGGER web_candidate_user_pending BEFORE INSERT ON web_research_admissions
WHEN EXISTS(SELECT 1 FROM web_candidate_refills WHERE reserved_for_user_id=NEW.user_id AND id<>NEW.id AND (state IN ('QUEUED','RUNNING') OR (state='SUCCEEDED' AND resolved_at IS NULL)))
BEGIN SELECT RAISE(ABORT,'ROUND_BUSY'); END;
