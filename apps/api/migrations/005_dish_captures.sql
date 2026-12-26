CREATE UNIQUE INDEX IF NOT EXISTS dishes_restaurant_id_id_uidx ON dishes (restaurant_id, id);

CREATE TABLE IF NOT EXISTS dish_captures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id),
  dish_id uuid NOT NULL,
  created_by_user_id uuid NOT NULL REFERENCES admin_users(id),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'archived')),
  protocol_version text NOT NULL DEFAULT 'v1' CHECK (protocol_version = 'v1'),
  submitted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id, dish_id) REFERENCES dishes(restaurant_id, id) ON DELETE CASCADE,
  CHECK ((status = 'submitted' AND submitted_at IS NOT NULL) OR (status <> 'submitted'))
);

CREATE UNIQUE INDEX IF NOT EXISTS dish_captures_restaurant_id_id_uidx ON dish_captures (restaurant_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS dish_captures_one_draft_per_dish_idx ON dish_captures (restaurant_id, dish_id) WHERE status = 'draft';
CREATE INDEX IF NOT EXISTS dish_captures_dish_lookup_idx ON dish_captures (restaurant_id, dish_id, created_at DESC);

CREATE TABLE IF NOT EXISTS dish_capture_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  capture_id uuid NOT NULL,
  restaurant_id uuid NOT NULL,
  dish_id uuid NOT NULL,
  slot_key text NOT NULL CHECK (slot_key ~ '^(ring_low_(0[1-9]|1[0-9]|20)|ring_high_(0[1-9]|1[0-2])|top_0[1-4])$'),
  angle_group text NOT NULL CHECK (angle_group IN ('ring_low', 'ring_high', 'top')),
  slot_index integer NOT NULL CHECK (slot_index BETWEEN 1 AND 20),
  target_angle_deg integer NOT NULL CHECK (target_angle_deg BETWEEN 0 AND 359),
  storage_key text NOT NULL UNIQUE CHECK (length(storage_key) BETWEEN 1 AND 255),
  sha256_hex char(64) NOT NULL CHECK (sha256_hex ~ '^[0-9a-f]{64}$'),
  mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 15728640),
  width integer NOT NULL CHECK (width BETWEEN 1 AND 20000),
  height integer NOT NULL CHECK (height BETWEEN 1 AND 20000),
  orientation text NOT NULL CHECK (orientation IN ('portrait', 'landscape', 'square')),
  capture_source text NOT NULL CHECK (capture_source IN ('live_camera', 'image_capture', 'file_fallback')),
  location_metadata_stripped boolean NOT NULL DEFAULT true,
  captured_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id, capture_id) REFERENCES dish_captures(restaurant_id, id) ON DELETE CASCADE,
  UNIQUE (capture_id, slot_key)
);

CREATE INDEX IF NOT EXISTS dish_capture_photos_capture_idx ON dish_capture_photos (restaurant_id, capture_id, angle_group, slot_index);
