CREATE UNIQUE INDEX IF NOT EXISTS capture_processing_jobs_restaurant_id_id_uidx
  ON capture_processing_jobs (restaurant_id, id);

CREATE TABLE IF NOT EXISTS capture_model_artifacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id),
  dish_id uuid NOT NULL,
  capture_id uuid NOT NULL,
  job_id uuid NOT NULL,
  artifact_version integer NOT NULL CHECK (artifact_version >= 1),
  format text NOT NULL DEFAULT 'glb' CHECK (format = 'glb'),
  storage_key text NOT NULL UNIQUE CHECK (
    storage_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.glb$'
  ),
  sha256_hex char(64) NOT NULL CHECK (sha256_hex ~ '^[0-9a-f]{64}$'),
  byte_size integer NOT NULL CHECK (byte_size > 0),
  triangle_count integer NOT NULL CHECK (triangle_count > 0),
  vertex_count integer NOT NULL CHECK (vertex_count > 0),
  texture_count integer NOT NULL CHECK (texture_count >= 0),
  pipeline_version text NOT NULL CHECK (length(trim(pipeline_version)) BETWEEN 1 AND 64),
  engine text NOT NULL CHECK (length(trim(engine)) BETWEEN 1 AND 64),
  engine_version text NOT NULL CHECK (length(trim(engine_version)) BETWEEN 1 AND 128),
  tool_versions jsonb NOT NULL,
  pipeline_config jsonb NOT NULL,
  dimensions jsonb NOT NULL,
  compression jsonb NOT NULL,
  quality_metrics jsonb NOT NULL,
  validation_status text NOT NULL CHECK (validation_status IN ('passed', 'failed')),
  validation_report jsonb NOT NULL,
  eligible_for_publish boolean NOT NULL DEFAULT false,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id, dish_id) REFERENCES dishes(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, capture_id) REFERENCES dish_captures(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, job_id) REFERENCES capture_processing_jobs(restaurant_id, id) ON DELETE CASCADE,
  UNIQUE (restaurant_id, dish_id, artifact_version),
  UNIQUE (capture_id, artifact_version),
  CHECK (
    (eligible_for_publish = false AND published_at IS NULL)
    OR (eligible_for_publish = true AND validation_status = 'passed')
  )
);

CREATE INDEX IF NOT EXISTS capture_model_artifacts_dish_idx
  ON capture_model_artifacts (restaurant_id, dish_id, artifact_version DESC);

CREATE INDEX IF NOT EXISTS capture_model_artifacts_capture_idx
  ON capture_model_artifacts (restaurant_id, capture_id, artifact_version DESC);

CREATE OR REPLACE FUNCTION prevent_capture_model_artifact_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.published_at IS NOT NULL THEN
      RAISE EXCEPTION 'Published model artifacts are immutable';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.id <> OLD.id
    OR NEW.restaurant_id <> OLD.restaurant_id
    OR NEW.dish_id <> OLD.dish_id
    OR NEW.capture_id <> OLD.capture_id
    OR NEW.job_id <> OLD.job_id
    OR NEW.artifact_version <> OLD.artifact_version
    OR NEW.format <> OLD.format
    OR NEW.storage_key <> OLD.storage_key
    OR NEW.sha256_hex <> OLD.sha256_hex
    OR NEW.byte_size <> OLD.byte_size
    OR NEW.triangle_count <> OLD.triangle_count
    OR NEW.vertex_count <> OLD.vertex_count
    OR NEW.texture_count <> OLD.texture_count
    OR NEW.pipeline_version <> OLD.pipeline_version
    OR NEW.engine <> OLD.engine
    OR NEW.engine_version <> OLD.engine_version
    OR NEW.tool_versions <> OLD.tool_versions
    OR NEW.pipeline_config <> OLD.pipeline_config
    OR NEW.dimensions <> OLD.dimensions
    OR NEW.compression <> OLD.compression
    OR NEW.quality_metrics <> OLD.quality_metrics
    OR NEW.validation_status <> OLD.validation_status
    OR NEW.validation_report <> OLD.validation_report
    OR NEW.eligible_for_publish <> OLD.eligible_for_publish
    OR NEW.created_at <> OLD.created_at
  THEN
    RAISE EXCEPTION 'capture_model_artifacts rows are immutable once created';
  END IF;

  IF OLD.published_at IS NOT NULL AND NEW.published_at IS DISTINCT FROM OLD.published_at THEN
    RAISE EXCEPTION 'Published timestamp is immutable once set';
  END IF;

  IF NEW.published_at IS NOT NULL AND OLD.eligible_for_publish = false THEN
    RAISE EXCEPTION 'Artifact must be eligible_for_publish before publishing';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS capture_model_artifacts_immutable_trg ON capture_model_artifacts;
CREATE TRIGGER capture_model_artifacts_immutable_trg
  BEFORE UPDATE OR DELETE ON capture_model_artifacts
  FOR EACH ROW
  EXECUTE FUNCTION prevent_capture_model_artifact_mutation();
