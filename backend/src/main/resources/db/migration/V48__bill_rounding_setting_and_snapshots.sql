ALTER TABLE tenants
  ADD COLUMN round_off_enabled boolean NOT NULL DEFAULT false;

ALTER TABLE bills
  ADD COLUMN rounding_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN round_off_amount numeric(12,2) NOT NULL DEFAULT 0
    CHECK (round_off_amount BETWEEN -0.99 AND 0.99);
