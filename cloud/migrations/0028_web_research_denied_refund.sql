-- Only explicit provider access denial on the very first reserved inference
-- proves the request did not run. Ambiguous timeouts and successful inference
-- do not qualify; cancellation/refund invariants remain unchanged.
CREATE TRIGGER web_research_denied_refund AFTER UPDATE OF phase ON web_research_jobs
 WHEN NEW.phase='FAILED' AND OLD.phase IN ('QUEUED','RUNNING')
 AND NEW.model_calls=1
 AND json_extract(NEW.snapshot,'$.state.report.reason')='MODEL_PROVIDER_DENIED'
 AND json_extract(NEW.snapshot,'$.state.events[#-1].kind')='MODEL_PROVIDER_DENIED'
 BEGIN
 INSERT INTO web_research_credits SELECT 'refund:'||NEW.id,NEW.user_id,1,'REFUND',NEW.id,NEW.updated_at
 WHERE EXISTS(SELECT 1 FROM web_research_credits WHERE job_id=NEW.id AND kind='DEBIT' AND user_id=NEW.user_id)
 ON CONFLICT DO NOTHING;
 END;
