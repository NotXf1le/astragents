-- Explicit owner action may publish an older report; automatic publication
-- still requires disclosure and consent before a new request is admitted.
ALTER TABLE web_research_publication_intents ADD COLUMN explicit_existing INTEGER NOT NULL DEFAULT 0 CHECK(explicit_existing IN (0,1));
