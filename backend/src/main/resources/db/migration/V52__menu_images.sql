CREATE TABLE menu_images (
  tenant_id uuid NOT NULL,
  outlet_id uuid NOT NULL,
  entity_type varchar(16) NOT NULL CHECK (entity_type IN ('ITEM','CATEGORY')),
  entity_id uuid NOT NULL,
  content_type varchar(32) NOT NULL CHECK (content_type IN ('image/jpeg','image/png')),
  size_bytes integer NOT NULL CHECK (size_bytes > 0 AND size_bytes < 10485760),
  image_data bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,outlet_id,entity_type,entity_id),
  FOREIGN KEY (tenant_id,outlet_id) REFERENCES outlets(tenant_id,id) ON DELETE CASCADE
);

ALTER TABLE menu_images ENABLE ROW LEVEL SECURITY;
ALTER TABLE menu_images FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON menu_images
  USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid);
