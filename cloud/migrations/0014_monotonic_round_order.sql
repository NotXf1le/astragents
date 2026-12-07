PRAGMA foreign_keys = ON;

CREATE TABLE object_round_order (
  round_sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  object_round_id TEXT NOT NULL UNIQUE
    REFERENCES object_rounds(id) ON DELETE RESTRICT
);

INSERT INTO object_round_order (object_round_id)
SELECT id
FROM object_rounds
ORDER BY created_at, rowid;

CREATE TRIGGER object_round_order_no_update
BEFORE UPDATE ON object_round_order
BEGIN
  SELECT RAISE(ABORT, 'object round order is immutable');
END;

CREATE TRIGGER object_round_order_no_delete
BEFORE DELETE ON object_round_order
BEGIN
  SELECT RAISE(ABORT, 'object round order is immutable');
END;
