-- Retire the legacy Windows publication surface.
-- The browser research path uses web_research_jobs/publication_intents, not posts.
-- Preserve immutable submission and artifact provenance and shared candidate data.
UPDATE posts SET state = 'HIDDEN_BY_ADMIN' WHERE state = 'PUBLISHED';
DELETE FROM user_saved_results WHERE post_id IN (SELECT id FROM posts WHERE state = 'HIDDEN_BY_ADMIN');

-- The retired publication table is no longer a public output surface.
CREATE TRIGGER retired_windows_posts_no_insert
BEFORE INSERT ON posts WHEN NEW.state = 'PUBLISHED'
BEGIN
  SELECT RAISE(ABORT, 'WINDOWS_PUBLICATIONS_RETIRED');
END;

CREATE TRIGGER retired_windows_posts_no_republish
BEFORE UPDATE OF state ON posts WHEN NEW.state = 'PUBLISHED'
BEGIN
  SELECT RAISE(ABORT, 'WINDOWS_PUBLICATIONS_RETIRED');
END;
