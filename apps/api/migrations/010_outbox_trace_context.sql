ALTER TABLE capture_outbox_events
  ADD COLUMN traceparent text;

ALTER TABLE capture_outbox_events
  ADD CONSTRAINT capture_outbox_events_traceparent_format_check
  CHECK (
    traceparent IS NULL
    OR traceparent ~ '^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$'
  );
