-- Bounded temporary OpenRouter bridge while the primary provider is unavailable.
-- Preserve completed admissions and credits; cap total admissions, model calls
-- per admission, and concurrent platform research independent of clients.
DROP TRIGGER web_temporary_platform_cap;
CREATE TRIGGER web_temporary_platform_cap BEFORE INSERT ON web_research_admissions
WHEN NEW.model_provider='OPENROUTER_PILOT'
BEGIN
 SELECT CASE WHEN NEW.funding<>'PLATFORM' OR NEW.max_model_calls>5 OR
 (SELECT COUNT(*) FROM web_research_admissions WHERE model_provider='OPENROUTER_PILOT')>=12 OR
 EXISTS(SELECT 1 FROM web_research_admissions a JOIN web_research_jobs j ON a.id=j.id WHERE a.model_provider='OPENROUTER_PILOT' AND j.phase IN ('QUEUED','RUNNING'))
 THEN RAISE(ABORT,'TEMPORARY_PLATFORM_LIMIT') END;
END;
