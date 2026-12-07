-- Apply after web-research.sql and web-research-admission.sql in isolated staging.
-- The legacy Node issuing path must be disabled while this pilot is enabled.
CREATE TRIGGER web_research_staging_round_guard BEFORE INSERT ON web_research_admissions BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM assignments WHERE state='OPEN' AND expires_at>NEW.created_at AND (user_id=NEW.user_id OR object_round_id=NEW.round_id)) THEN RAISE(ABORT,'ROUND_BUSY') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM submissions WHERE user_id=NEW.user_id AND object_round_id=NEW.round_id AND validation_state IN ('PENDING','ACCEPTED','INVALIDATED')) THEN RAISE(ABORT,'ROUND_ALREADY_PARTICIPATED') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM web_research_admissions a JOIN web_research_jobs j ON j.id=a.id WHERE (a.user_id=NEW.user_id OR a.round_id=NEW.round_id) AND j.phase IN ('QUEUED','RUNNING')) THEN RAISE(ABORT,'ROUND_BUSY') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM web_research_admissions a JOIN web_research_jobs j ON j.id=a.id WHERE a.user_id=NEW.user_id AND a.round_id=NEW.round_id AND j.phase IN ('COMPLETE','PARTIAL')) THEN RAISE(ABORT,'ROUND_ALREADY_PARTICIPATED') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM refill_jobs f WHERE f.object_round_id=NEW.round_id AND f.state='SUCCEEDED' AND f.reserved_for_user_id<>NEW.user_id AND (f.completed_at IS NULL OR f.completed_at>NEW.created_at-1800)) THEN RAISE(ABORT,'ROUND_RESERVED') END;
END;
