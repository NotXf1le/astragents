-- Explicit short-lived public smoke budget. Exactly one temporary platform
-- admission across the entire production site; normal Terra/BYOK unaffected.
ALTER TABLE web_research_admissions ADD COLUMN model_provider TEXT NOT NULL DEFAULT 'OPENAI' CHECK(model_provider IN ('OPENAI','OPENROUTER_PILOT'));
ALTER TABLE web_candidate_refills ADD COLUMN model_provider TEXT NOT NULL DEFAULT 'OPENAI' CHECK(model_provider IN ('OPENAI','OPENROUTER_PILOT'));
CREATE TRIGGER web_temporary_platform_cap BEFORE INSERT ON web_research_admissions
WHEN NEW.model_provider='OPENROUTER_PILOT'
BEGIN
 SELECT CASE WHEN NEW.funding<>'PLATFORM' OR NEW.max_model_calls>5 OR EXISTS(SELECT 1 FROM web_research_admissions WHERE model_provider='OPENROUTER_PILOT') THEN RAISE(ABORT,'TEMPORARY_PLATFORM_LIMIT') END;
END;
