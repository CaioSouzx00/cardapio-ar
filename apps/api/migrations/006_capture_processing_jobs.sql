CREATE TABLE IF NOT EXISTS capture_processing_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id),
  dish_id uuid NOT NULL,
  capture_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'succeeded', 'failed')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  worker_id text CHECK (worker_id IS NULL OR length(trim(worker_id)) BETWEEN 1 AND 128),
  queued_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  last_heartbeat_at timestamptz,
  finished_at timestamptz,
  duration_ms integer CHECK (duration_ms IS NULL OR duration_ms >= 0),
  failure_code text CHECK (failure_code IS NULL OR length(trim(failure_code)) BETWEEN 1 AND 64),
  failure_reason text CHECK (failure_reason IS NULL OR length(failure_reason) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id, capture_id) REFERENCES dish_captures(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, dish_id) REFERENCES dishes(restaurant_id, id) ON DELETE CASCADE,
  UNIQUE (capture_id),
  UNIQUE (restaurant_id, capture_id),
  CHECK (
    (status = 'queued' AND finished_at IS NULL)
    OR (status = 'processing' AND started_at IS NOT NULL AND finished_at IS NULL)
    OR (status IN ('succeeded', 'failed') AND finished_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS capture_processing_jobs_dish_lookup_idx
  ON capture_processing_jobs (restaurant_id, dish_id, queued_at DESC);

CREATE INDEX IF NOT EXISTS capture_processing_jobs_active_heartbeat_idx
  ON capture_processing_jobs (status, last_heartbeat_at)
  WHERE status IN ('queued', 'processing');

CREATE TABLE IF NOT EXISTS capture_outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id),
  aggregate_type text NOT NULL CHECK (aggregate_type = 'capture_processing_job'),
  aggregate_id uuid NOT NULL REFERENCES capture_processing_jobs(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (event_type = 'capture.processing.requested'),
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'dead_letter')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 10 CHECK (max_attempts BETWEEN 1 AND 100),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  last_error text CHECK (last_error IS NULL OR length(last_error) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (aggregate_id, event_type),
  CHECK (
    (status = 'pending' AND published_at IS NULL)
    OR (status = 'published' AND published_at IS NOT NULL)
    OR (status = 'dead_letter')
  )
);

CREATE INDEX IF NOT EXISTS capture_outbox_events_pending_idx
  ON capture_outbox_events (next_attempt_at, created_at)
  WHERE status = 'pending';
