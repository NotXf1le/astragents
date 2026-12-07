-- Record the source of publication consent.
ALTER TABLE web_research_publication_intents ADD COLUMN consent_source TEXT NOT NULL DEFAULT 'AUTHOR' CHECK(consent_source IN ('AUTHOR','ADMIN_CONFIRMED'));
