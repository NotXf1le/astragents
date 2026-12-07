-- Consent applies only to an explicitly public new request, never old drafts.
CREATE TABLE web_research_publication_intents(
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 request_key TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 PRIMARY KEY(user_id,request_key)
);
