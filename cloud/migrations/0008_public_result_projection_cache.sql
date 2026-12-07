ALTER TABLE posts ADD COLUMN public_projection_json TEXT
  CHECK (
    public_projection_json IS NULL
    OR (
      json_valid(public_projection_json)
      AND json_extract(public_projection_json, '$.schemaVersion') = 'cloud-public-result-projection-v1'
    )
  );

CREATE TRIGGER posts_public_projection_immutable
BEFORE UPDATE OF public_projection_json ON posts
WHEN OLD.public_projection_json IS NOT NULL
  AND NEW.public_projection_json IS NOT OLD.public_projection_json
BEGIN
  SELECT RAISE(ABORT, 'public result projection is immutable');
END;
