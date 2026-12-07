CREATE TRIGGER assignments_expired_event
AFTER UPDATE OF state ON assignments
WHEN OLD.state = 'OPEN' AND NEW.state = 'EXPIRED'
BEGIN
  INSERT INTO assignment_events (
    id, assignment_id, event_type, actor_kind, actor_id, metadata_json, created_at
  ) VALUES (
    'assignment-transition:' || NEW.id || ':EXPIRED',
    NEW.id,
    'EXPIRED',
    'SYSTEM',
    NULL,
    json_object('assignment_state', NEW.state, 'reason', NEW.rejection_reason),
    NEW.closed_at
  );
END;

CREATE TRIGGER assignments_cancelled_event
AFTER UPDATE OF state ON assignments
WHEN OLD.state = 'OPEN'
  AND NEW.state IN ('CANCELLED_BY_MIGRATION', 'CANCELLED_BY_ADMIN')
BEGIN
  INSERT INTO assignment_events (
    id, assignment_id, event_type, actor_kind, actor_id, metadata_json, created_at
  ) VALUES (
    'assignment-transition:' || NEW.id || ':' || NEW.state,
    NEW.id,
    'CANCELLED',
    CASE WHEN NEW.state = 'CANCELLED_BY_ADMIN' THEN 'ADMIN' ELSE 'SYSTEM' END,
    NULL,
    json_object('assignment_state', NEW.state),
    NEW.closed_at
  );
END;
