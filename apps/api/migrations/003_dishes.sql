CREATE TABLE IF NOT EXISTS dishes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  price_cents integer NOT NULL CHECK (price_cents BETWEEN 0 AND 100000000),
  category text NOT NULL CHECK (category IN ('entrada','prato_principal','sobremesa','bebida','acompanhamento','outro')),
  active boolean NOT NULL DEFAULT true,
  cover_image_url text CHECK (cover_image_url IS NULL OR length(cover_image_url) <= 2048),
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dishes_public_listing_idx ON dishes (restaurant_id, category, sort_order, created_at, id) WHERE active = TRUE;
CREATE INDEX IF NOT EXISTS dishes_admin_listing_idx ON dishes (restaurant_id, category, sort_order, created_at, id);
