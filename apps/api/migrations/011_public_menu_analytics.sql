CREATE UNIQUE INDEX IF NOT EXISTS dining_tables_id_restaurant_uq
  ON dining_tables (id, restaurant_id);
CREATE UNIQUE INDEX IF NOT EXISTS dishes_id_restaurant_uq
  ON dishes (id, restaurant_id);

CREATE TABLE IF NOT EXISTS public_menu_analytics_events (
  table_id uuid NOT NULL,
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  event_id uuid NOT NULL,
  schema_version smallint NOT NULL CHECK (schema_version = 1),
  event_name text NOT NULL CHECK (
    event_name IN ('menu_opened', 'dish_viewed', 'view_3d_clicked', 'ar_started', 'ar_unavailable', 'fallback_shown')
  ),
  dish_id uuid,
  fallback_category text,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (table_id, event_id),
  FOREIGN KEY (table_id, restaurant_id) REFERENCES dining_tables(id, restaurant_id) ON DELETE CASCADE,
  FOREIGN KEY (dish_id, restaurant_id) REFERENCES dishes(id, restaurant_id) ON DELETE CASCADE,
  CHECK ((event_name = 'menu_opened' AND dish_id IS NULL)
      OR (event_name IN ('dish_viewed', 'view_3d_clicked', 'ar_started', 'ar_unavailable') AND dish_id IS NOT NULL)
      OR event_name = 'fallback_shown'),
  CHECK ((event_name = 'fallback_shown' AND fallback_category IS NOT NULL)
      OR (event_name <> 'fallback_shown' AND fallback_category IS NULL)),
  CHECK (fallback_category IS NULL OR fallback_category IN (
    'unsupported_device', 'offline', 'network_error', 'model_missing', 'model_corrupt',
    'unsupported_format', 'permission_denied', 'out_of_memory', 'runtime_error'
  ))
);

CREATE INDEX IF NOT EXISTS public_menu_analytics_occurred_at_idx
  ON public_menu_analytics_events (occurred_at);
CREATE INDEX IF NOT EXISTS public_menu_analytics_restaurant_time_idx
  ON public_menu_analytics_events (restaurant_id, occurred_at);
CREATE INDEX IF NOT EXISTS public_menu_analytics_restaurant_dish_time_idx
  ON public_menu_analytics_events (restaurant_id, dish_id, occurred_at);
