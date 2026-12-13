CREATE TABLE customer_page_settings (
  tenant_id uuid NOT NULL,
  outlet_id uuid NOT NULL,
  instagram_url varchar(500) NOT NULL DEFAULT '',
  facebook_url varchar(500) NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,outlet_id),
  FOREIGN KEY (tenant_id,outlet_id) REFERENCES outlets(tenant_id,id) ON DELETE CASCADE
);

CREATE TABLE customer_page_images (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  outlet_id uuid NOT NULL,
  sort_order smallint NOT NULL,
  content_type varchar(32) NOT NULL CHECK (content_type IN ('image/jpeg','image/png')),
  size_bytes integer NOT NULL CHECK (size_bytes > 0 AND size_bytes < 10485760),
  image_data bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,outlet_id,sort_order),
  FOREIGN KEY (tenant_id,outlet_id) REFERENCES outlets(tenant_id,id) ON DELETE CASCADE
);

ALTER TABLE customer_page_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_page_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON customer_page_settings
  USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE customer_page_images ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_page_images FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON customer_page_images
  USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid);
