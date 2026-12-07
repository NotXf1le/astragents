-- An owner-only release pilot may verify one live candidate without model spend.
ALTER TABLE web_candidate_refills ADD COLUMN prefill_only INTEGER NOT NULL DEFAULT 0 CHECK(prefill_only IN (0,1));
CREATE TRIGGER web_candidate_prefill_no_admission BEFORE INSERT ON web_research_admissions
WHEN EXISTS(SELECT 1 FROM web_candidate_refills WHERE id=NEW.id AND prefill_only=1)
BEGIN
 SELECT RAISE(ABORT,'PREFILL_CANNOT_DEBIT');
END;
