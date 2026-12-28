CREATE UNIQUE INDEX IF NOT EXISTS capture_model_artifacts_tenant_dish_id_uidx
  ON capture_model_artifacts (restaurant_id, dish_id, id);

ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS menu_cache_version bigint NOT NULL DEFAULT 1 CHECK (menu_cache_version >= 1);

ALTER TABLE dishes
  ADD COLUMN IF NOT EXISTS published_model_artifact_id uuid NULL;

ALTER TABLE dishes
  DROP CONSTRAINT IF EXISTS dishes_published_model_artifact_fk;

ALTER TABLE dishes
  ADD CONSTRAINT dishes_published_model_artifact_fk
  FOREIGN KEY (restaurant_id, id, published_model_artifact_id)
  REFERENCES capture_model_artifacts (restaurant_id, dish_id, id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX IF NOT EXISTS dishes_published_model_idx
  ON dishes (restaurant_id, published_model_artifact_id)
  WHERE published_model_artifact_id IS NOT NULL;

CREATE OR REPLACE FUNCTION validate_dish_published_model_artifact()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_eligible boolean;
  v_status text;
BEGIN
  IF NEW.published_model_artifact_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT eligible_for_publish, validation_status
    INTO v_eligible, v_status
    FROM capture_model_artifacts
   WHERE restaurant_id = NEW.restaurant_id
     AND dish_id = NEW.id
     AND id = NEW.published_model_artifact_id;

  IF NOT FOUND OR v_eligible IS NOT TRUE OR v_status <> 'passed' THEN
    RAISE EXCEPTION 'Only validated and eligible GLB artifacts can be published';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS dishes_validate_published_model_trg ON dishes;
CREATE TRIGGER dishes_validate_published_model_trg
  BEFORE INSERT OR UPDATE OF published_model_artifact_id ON dishes
  FOR EACH ROW
  EXECUTE FUNCTION validate_dish_published_model_artifact();

CREATE TABLE IF NOT EXISTS capture_model_reviews (
  artifact_id uuid PRIMARY KEY,
  restaurant_id uuid NOT NULL REFERENCES restaurants(id),
  dish_id uuid NOT NULL,
  review_status text NOT NULL CHECK (review_status IN ('approved', 'rejected')),
  reviewed_by_user_id uuid NOT NULL REFERENCES admin_users(id),
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  rejection_reason text CHECK (
    rejection_reason IS NULL OR length(trim(rejection_reason)) BETWEEN 3 AND 500
  ),
  requested_next_action text CHECK (
    requested_next_action IS NULL OR requested_next_action IN ('reprocess', 'new_capture')
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id, dish_id, artifact_id)
    REFERENCES capture_model_artifacts (restaurant_id, dish_id, id) ON DELETE CASCADE,
  CHECK (
    (review_status = 'approved' AND rejection_reason IS NULL AND requested_next_action IS NULL)
    OR (review_status = 'rejected' AND rejection_reason IS NOT NULL AND requested_next_action IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS capture_model_reviews_dish_idx
  ON capture_model_reviews (restaurant_id, dish_id, reviewed_at DESC);

CREATE TABLE IF NOT EXISTS model_publication_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id),
  dish_id uuid NOT NULL,
  artifact_id uuid NOT NULL,
  previous_artifact_id uuid NULL,
  action text NOT NULL CHECK (action IN ('published', 'unpublished', 'rolled_back', 'rejected')),
  actor_user_id uuid NOT NULL REFERENCES admin_users(id),
  reason text CHECK (reason IS NULL OR length(trim(reason)) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id, dish_id) REFERENCES dishes(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, dish_id, artifact_id)
    REFERENCES capture_model_artifacts (restaurant_id, dish_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (restaurant_id, dish_id, previous_artifact_id)
    REFERENCES capture_model_artifacts (restaurant_id, dish_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS model_publication_audit_logs_dish_idx
  ON model_publication_audit_logs (restaurant_id, dish_id, created_at DESC);

CREATE OR REPLACE FUNCTION prevent_model_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'model_publication_audit_logs is append-only';
END;
$$;

DROP TRIGGER IF EXISTS model_publication_audit_logs_immutable_trg ON model_publication_audit_logs;
CREATE TRIGGER model_publication_audit_logs_immutable_trg
  BEFORE UPDATE OR DELETE ON model_publication_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION prevent_model_audit_log_mutation();
