-- Staged alongside web-research.sql. Apply only after the 0.5 migration/readiness gate.
CREATE TABLE web_research_credits (
 entry_id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 amount INTEGER NOT NULL CHECK(amount IN (4,-1,1)),
 kind TEXT NOT NULL CHECK((kind='STARTER' AND amount=4) OR (kind='DEBIT' AND amount=-1) OR (kind='REFUND' AND amount=1)),
 job_id TEXT,
 created_at INTEGER NOT NULL,
 CHECK((kind='STARTER' AND job_id IS NULL) OR (kind<>'STARTER' AND job_id IS NOT NULL))
);
CREATE UNIQUE INDEX web_research_one_starter ON web_research_credits(user_id) WHERE kind='STARTER';
CREATE UNIQUE INDEX web_research_one_job_entry ON web_research_credits(job_id,kind) WHERE job_id IS NOT NULL;
CREATE TRIGGER web_research_credits_no_update BEFORE UPDATE ON web_research_credits BEGIN SELECT RAISE(ABORT,'CREDIT_LEDGER_IMMUTABLE'); END;
CREATE TRIGGER web_research_credits_no_delete BEFORE DELETE ON web_research_credits BEGIN SELECT RAISE(ABORT,'CREDIT_LEDGER_IMMUTABLE'); END;
CREATE TRIGGER web_research_starter AFTER INSERT ON users WHEN NEW.status='ACTIVE' BEGIN
 INSERT INTO web_research_credits VALUES('starter:'||NEW.id,NEW.id,4,'STARTER',NULL,NEW.created_at);
END;
-- Give pre-existing active accounts the same one-time launch benefit.
INSERT INTO web_research_credits SELECT 'starter:'||id,id,4,'STARTER',NULL,created_at FROM users WHERE status='ACTIVE' ON CONFLICT DO NOTHING;

-- Only trusted encrypted-vault provisioning may register a credential reference.
-- This table must never contain the actual API key.
CREATE TABLE web_research_credential_refs (
 id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 provider TEXT NOT NULL CHECK(provider='OPENAI'),
 state TEXT NOT NULL CHECK(state IN ('ACTIVE','REVOKED')),
 created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX web_research_one_active_credential ON web_research_credential_refs(user_id) WHERE state='ACTIVE';
CREATE TABLE web_research_vault (
 credential_id TEXT PRIMARY KEY REFERENCES web_research_credential_refs(id) ON DELETE RESTRICT,
 nonce TEXT NOT NULL CHECK(length(nonce)=24 AND nonce NOT GLOB '*[^0-9a-f]*'),
 ciphertext TEXT NOT NULL CHECK(length(ciphertext) BETWEEN 60 AND 1040 AND length(ciphertext)%2=0 AND ciphertext NOT GLOB '*[^0-9a-f]*'),
 version INTEGER NOT NULL CHECK(version=1)
);
CREATE TRIGGER web_research_credential_owner_guard BEFORE INSERT ON web_research_credential_refs
 WHEN NOT EXISTS(SELECT 1 FROM users WHERE id=NEW.user_id AND status='ACTIVE')
 BEGIN SELECT RAISE(ABORT,'ACCOUNT_NOT_ACTIVE'); END;
CREATE TRIGGER web_research_credential_identity_immutable BEFORE UPDATE OF id,user_id,provider,created_at ON web_research_credential_refs
 BEGIN SELECT RAISE(ABORT,'CREDENTIAL_IDENTITY_IMMUTABLE'); END;
CREATE TRIGGER web_research_credential_no_reactivate BEFORE UPDATE OF state ON web_research_credential_refs
 WHEN OLD.state='REVOKED' AND NEW.state<>'REVOKED'
 BEGIN SELECT RAISE(ABORT,'CREDENTIAL_REVOKED'); END;
CREATE TRIGGER web_research_erase_deleted_account_key AFTER UPDATE OF status ON users
 WHEN NEW.status='DELETED'
 BEGIN
 DELETE FROM web_research_vault WHERE credential_id IN(SELECT id FROM web_research_credential_refs WHERE user_id=NEW.id);
 UPDATE web_research_credential_refs SET state='REVOKED' WHERE user_id=NEW.id AND state='ACTIVE';
 END;
CREATE TABLE web_research_admissions (
 id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 request_key TEXT NOT NULL,round_id TEXT NOT NULL REFERENCES scientific_bundles(object_round_id) ON DELETE RESTRICT,
 packet_id TEXT NOT NULL,packet_hash TEXT NOT NULL,
 funding TEXT NOT NULL CHECK(funding IN ('PLATFORM','BYOK')),
 credential_id TEXT REFERENCES web_research_credential_refs(id) ON DELETE RESTRICT,
 initial_snapshot TEXT NOT NULL CHECK(json_valid(initial_snapshot) AND length(initial_snapshot)<=100000),
 max_model_calls INTEGER NOT NULL CHECK(max_model_calls BETWEEN 1 AND 32),
 created_at INTEGER NOT NULL,
 UNIQUE(user_id,request_key),
 CHECK((funding='PLATFORM' AND credential_id IS NULL) OR (funding='BYOK' AND credential_id IS NOT NULL))
);
CREATE TRIGGER web_research_admission_guard BEFORE INSERT ON web_research_admissions BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM users WHERE id=NEW.user_id AND status='ACTIVE') THEN RAISE(ABORT,'ACCOUNT_NOT_ACTIVE') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM scientific_bundles b JOIN object_rounds r ON r.id=b.object_round_id WHERE b.object_round_id=NEW.round_id AND b.packet_id=NEW.packet_id AND b.packet_archive_sha256=NEW.packet_hash AND b.state='READY' AND r.state='ACTIVE') THEN RAISE(ABORT,'BUNDLE_NOT_READY') END;
 SELECT CASE WHEN NEW.funding='PLATFORM' AND COALESCE((SELECT SUM(amount) FROM web_research_credits WHERE user_id=NEW.user_id),0)<1 THEN RAISE(ABORT,'INSUFFICIENT_CREDITS') END;
 SELECT CASE WHEN NEW.funding='BYOK' AND NOT EXISTS(SELECT 1 FROM web_research_credential_refs WHERE id=NEW.credential_id AND user_id=NEW.user_id AND state='ACTIVE') THEN RAISE(ABORT,'CREDENTIAL_UNAVAILABLE') END;
 SELECT CASE WHEN json_extract(NEW.initial_snapshot,'$.state.id') IS NOT NEW.id OR json_extract(NEW.initial_snapshot,'$.state.objectId') IS NOT NEW.packet_id OR json_extract(NEW.initial_snapshot,'$.state.packetHash') IS NOT NEW.packet_hash THEN RAISE(ABORT,'SNAPSHOT_BINDING_INVALID') END;
END;
CREATE TRIGGER web_research_admission_commit AFTER INSERT ON web_research_admissions BEGIN
 INSERT INTO web_research_jobs(id,user_id,request_key,phase,snapshot,max_model_calls,created_at,updated_at)
 VALUES(NEW.id,NEW.user_id,NEW.request_key,'QUEUED',NEW.initial_snapshot,NEW.max_model_calls,NEW.created_at,NEW.created_at);
 INSERT INTO web_research_credits SELECT 'debit:'||NEW.id,NEW.user_id,-1,'DEBIT',NEW.id,NEW.created_at WHERE NEW.funding='PLATFORM';
END;
CREATE TRIGGER web_research_admission_immutable BEFORE UPDATE ON web_research_admissions BEGIN SELECT RAISE(ABORT,'ADMISSION_IMMUTABLE'); END;
CREATE TRIGGER web_research_admission_no_delete BEFORE DELETE ON web_research_admissions BEGIN SELECT RAISE(ABORT,'ADMISSION_IMMUTABLE'); END;
-- Refund an unused platform credit only when a job is terminal before any model reservation.
CREATE TRIGGER web_research_unused_refund AFTER UPDATE OF phase ON web_research_jobs
 WHEN NEW.phase IN ('CANCELLED','FAILED') AND OLD.phase IN ('QUEUED','RUNNING') AND NEW.model_calls=0
 BEGIN
 INSERT INTO web_research_credits SELECT 'refund:'||NEW.id,NEW.user_id,1,'REFUND',NEW.id,NEW.updated_at
 WHERE EXISTS(SELECT 1 FROM web_research_credits WHERE job_id=NEW.id AND kind='DEBIT' AND user_id=NEW.user_id)
 ON CONFLICT DO NOTHING;
 END;
