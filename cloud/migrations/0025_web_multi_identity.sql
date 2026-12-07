-- Staging only; transactionally rebuild the only child and parent, preserving
-- every identity ID, legal acceptance, user ID, and existing subject hash.
ALTER TABLE legal_acceptances RENAME TO legal_acceptances_legacy;
ALTER TABLE auth_identities RENAME TO auth_identities_legacy;
CREATE TABLE auth_identities (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 provider TEXT NOT NULL CHECK(provider IN ('CHATGPT_SITES','MANAGED_AUTH')),
 subject_hash TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('ACTIVE','REVOKED','DELETED')),
 created_at INTEGER NOT NULL,
 last_seen_at INTEGER NOT NULL,
 revoked_at INTEGER,
 UNIQUE(provider,subject_hash),
 CHECK(last_seen_at>=created_at),
 CHECK((status='ACTIVE' AND revoked_at IS NULL) OR (status<>'ACTIVE' AND revoked_at IS NOT NULL))
);
INSERT INTO auth_identities SELECT * FROM auth_identities_legacy;
CREATE TABLE legal_acceptances (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 document_type TEXT NOT NULL CHECK(document_type IN ('TERMS','PRIVACY')),
 document_version TEXT NOT NULL,
 identity_id TEXT NOT NULL REFERENCES auth_identities(id) ON DELETE RESTRICT,
 ip_hash TEXT,
 user_agent_hash TEXT,
 accepted_at INTEGER NOT NULL,
 UNIQUE(user_id,document_type,document_version)
);
INSERT INTO legal_acceptances SELECT * FROM legal_acceptances_legacy;
DROP TABLE legal_acceptances_legacy;
DROP TABLE auth_identities_legacy;
CREATE UNIQUE INDEX auth_identities_one_active_per_provider ON auth_identities(user_id,provider) WHERE status='ACTIVE';
CREATE INDEX auth_identities_user_status_idx ON auth_identities(user_id,status);
CREATE INDEX legal_acceptances_user_idx ON legal_acceptances(user_id,accepted_at DESC);
