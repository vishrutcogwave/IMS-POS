CREATE TABLE menu_item_categories (
  tenant_id uuid NOT NULL,
  outlet_id uuid NOT NULL,
  menu_item_id uuid NOT NULL,
  category_id uuid NOT NULL,
  PRIMARY KEY (tenant_id,outlet_id,menu_item_id,category_id),
  FOREIGN KEY (tenant_id,outlet_id,menu_item_id) REFERENCES menu_items(tenant_id,outlet_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,outlet_id,category_id) REFERENCES categories(tenant_id,outlet_id,id)
);
CREATE INDEX menu_item_categories_category ON menu_item_categories(tenant_id,outlet_id,category_id);
ALTER TABLE menu_items NO FORCE ROW LEVEL SECURITY;
INSERT INTO menu_item_categories(tenant_id,outlet_id,menu_item_id,category_id)
SELECT tenant_id,outlet_id,id,category_id FROM menu_items;
ALTER TABLE menu_items FORCE ROW LEVEL SECURITY;
ALTER TABLE menu_item_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE menu_item_categories FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON menu_item_categories
USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid)
WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE qr_request_lines ADD COLUMN category_id uuid;
ALTER TABLE qr_request_lines ADD FOREIGN KEY (tenant_id,category_id) REFERENCES categories(tenant_id,id);
