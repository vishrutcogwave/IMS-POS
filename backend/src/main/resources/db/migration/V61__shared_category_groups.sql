CREATE TABLE category_menu_groups (
  tenant_id uuid NOT NULL,
  outlet_id uuid NOT NULL,
  category_id uuid NOT NULL,
  group_id uuid NOT NULL,
  PRIMARY KEY (tenant_id,outlet_id,category_id,group_id),
  FOREIGN KEY (tenant_id,outlet_id,category_id) REFERENCES categories(tenant_id,outlet_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,outlet_id,group_id) REFERENCES menu_groups(tenant_id,outlet_id,id)
);
CREATE INDEX category_menu_groups_group ON category_menu_groups(tenant_id,outlet_id,group_id);
ALTER TABLE categories NO FORCE ROW LEVEL SECURITY;
INSERT INTO category_menu_groups(tenant_id,outlet_id,category_id,group_id)
SELECT tenant_id,outlet_id,id,group_id FROM categories;
ALTER TABLE categories FORCE ROW LEVEL SECURITY;
ALTER TABLE category_menu_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE category_menu_groups FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON category_menu_groups
USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE order_items ADD COLUMN menu_group_id uuid, ADD COLUMN menu_group_name text;
ALTER TABLE qr_request_lines ADD COLUMN menu_group_id uuid;
ALTER TABLE order_items NO FORCE ROW LEVEL SECURITY;
ALTER TABLE categories NO FORCE ROW LEVEL SECURITY;
ALTER TABLE menu_groups NO FORCE ROW LEVEL SECURITY;
UPDATE order_items i SET menu_group_id=g.id,menu_group_name=g.name
FROM categories c JOIN menu_groups g ON (g.tenant_id,g.outlet_id,g.id)=(c.tenant_id,c.outlet_id,c.group_id)
WHERE i.tenant_id=c.tenant_id AND i.category_id=c.id;
ALTER TABLE qr_request_lines NO FORCE ROW LEVEL SECURITY;
UPDATE qr_request_lines i SET menu_group_id=c.group_id FROM categories c
WHERE i.tenant_id=c.tenant_id AND i.category_id=c.id;
ALTER TABLE qr_request_lines FORCE ROW LEVEL SECURITY;
ALTER TABLE bill_items NO FORCE ROW LEVEL SECURITY;
UPDATE bill_items b SET snapshot=b.snapshot || jsonb_build_object('menu_group_id',i.menu_group_id,'menu_group_name',i.menu_group_name)
FROM order_items i WHERE (b.tenant_id,b.order_item_id)=(i.tenant_id,i.id)
AND b.snapshot->>'category_id'=i.category_id::text AND i.menu_group_id IS NOT NULL
AND NOT (b.snapshot ? 'menu_group_id');
ALTER TABLE bill_items FORCE ROW LEVEL SECURITY;
ALTER TABLE menu_groups FORCE ROW LEVEL SECURITY;
ALTER TABLE categories FORCE ROW LEVEL SECURITY;
ALTER TABLE order_items FORCE ROW LEVEL SECURITY;
