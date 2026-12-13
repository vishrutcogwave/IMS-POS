ALTER TABLE restaurant_tables
  ADD COLUMN section_order integer NOT NULL DEFAULT 0,
  ADD COLUMN sort_order integer NOT NULL DEFAULT 0;

CREATE INDEX restaurant_tables_display_order
  ON restaurant_tables (tenant_id, outlet_id, section_order, section, sort_order, name);
