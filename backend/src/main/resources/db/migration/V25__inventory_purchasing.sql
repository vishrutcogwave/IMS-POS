-- Standalone inventory and purchasing module. POS orders, KOTs and bills are not modified.
ALTER TABLE users DROP CONSTRAINT users_permitted_actions;
ALTER TABLE users ADD CONSTRAINT users_permitted_actions CHECK (
  permitted_actions IS NULL OR (
    role <> 'OWNER' AND cardinality(permitted_actions) > 0 AND
    permitted_actions <@ ARRAY['DASHBOARD','ORDER','DISCOUNT','TRANSFER','KITCHEN','BILL','CANCEL','REPORT','SETTINGS','USERS','PRINT','PRINT_BILL','REPRINT_KOT','REPRINT_NC_KOT','REPRINT_BILL','PRINT_JOBS','PRINT_TEST','PRINT_RETRY','INVENTORY','INVENTORY_MANAGE','PURCHASE','PURCHASE_APPROVE']::text[]
  )
);

CREATE TABLE inventory_items (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL, name varchar(140) NOT NULL,
 base_unit varchar(24) NOT NULL, active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,name), CHECK (length(trim(name)) > 0), CHECK (length(trim(base_unit)) > 0)
);

CREATE TABLE inventory_locations (
 tenant_id uuid NOT NULL, id uuid NOT NULL, branch_id uuid NOT NULL, outlet_id uuid NOT NULL,
 name varchar(120) NOT NULL, active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,outlet_id,name),
 FOREIGN KEY (tenant_id,branch_id) REFERENCES branches(tenant_id,id),
 FOREIGN KEY (tenant_id,outlet_id) REFERENCES outlets(tenant_id,id)
);

CREATE TABLE inventory_suppliers (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL, name varchar(160) NOT NULL,
 contact_name varchar(120) NOT NULL DEFAULT '', phone varchar(40) NOT NULL DEFAULT '', email varchar(254) NOT NULL DEFAULT '',
 tax_number varchar(80) NOT NULL DEFAULT '', notes text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,name), CHECK(length(trim(name))>0)
);

CREATE TABLE inventory_recipes (
 tenant_id uuid NOT NULL, id uuid NOT NULL, outlet_id uuid NOT NULL, menu_item_id uuid NOT NULL,
 active boolean NOT NULL DEFAULT true, version integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,outlet_id,menu_item_id),
 FOREIGN KEY(tenant_id,outlet_id,menu_item_id) REFERENCES menu_items(tenant_id,outlet_id,id),
 FOREIGN KEY(tenant_id,outlet_id) REFERENCES outlets(tenant_id,id)
);

CREATE TABLE inventory_recipe_lines (
 tenant_id uuid NOT NULL, id uuid NOT NULL, recipe_id uuid NOT NULL, inventory_item_id uuid NOT NULL,
 quantity_per_menu_item numeric(18,6) NOT NULL CHECK(quantity_per_menu_item>0),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,recipe_id,inventory_item_id),
 FOREIGN KEY(tenant_id,recipe_id) REFERENCES inventory_recipes(tenant_id,id) ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,inventory_item_id) REFERENCES inventory_items(tenant_id,id)
);

CREATE TABLE inventory_purchase_orders (
 tenant_id uuid NOT NULL, id uuid NOT NULL, branch_id uuid NOT NULL, location_id uuid NOT NULL,
 supplier_id uuid NOT NULL, order_number varchar(40) NOT NULL, status varchar(16) NOT NULL DEFAULT 'DRAFT'
 CHECK(status IN ('DRAFT','APPROVED','PARTIAL','RECEIVED','CANCELLED')),
 notes text NOT NULL DEFAULT '', created_by uuid NOT NULL, approved_by uuid, created_at timestamptz NOT NULL DEFAULT now(),
 approved_at timestamptz, PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,branch_id,order_number),
 FOREIGN KEY(tenant_id,branch_id) REFERENCES branches(tenant_id,id),
 FOREIGN KEY(tenant_id,location_id) REFERENCES inventory_locations(tenant_id,id),
 FOREIGN KEY(tenant_id,supplier_id) REFERENCES inventory_suppliers(tenant_id,id),
 FOREIGN KEY(tenant_id,created_by) REFERENCES users(tenant_id,id), FOREIGN KEY(tenant_id,approved_by) REFERENCES users(tenant_id,id)
);

CREATE TABLE inventory_purchase_order_lines (
 tenant_id uuid NOT NULL, id uuid NOT NULL, purchase_order_id uuid NOT NULL, inventory_item_id uuid NOT NULL,
 ordered_quantity numeric(18,6) NOT NULL CHECK(ordered_quantity>0), received_quantity numeric(18,6) NOT NULL DEFAULT 0 CHECK(received_quantity>=0 AND received_quantity<=ordered_quantity),
 unit_cost numeric(14,4) NOT NULL DEFAULT 0 CHECK(unit_cost>=0),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,purchase_order_id,inventory_item_id),
 FOREIGN KEY(tenant_id,purchase_order_id) REFERENCES inventory_purchase_orders(tenant_id,id) ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,inventory_item_id) REFERENCES inventory_items(tenant_id,id)
);

CREATE TABLE inventory_consumptions (
 tenant_id uuid NOT NULL, id uuid NOT NULL, outlet_id uuid NOT NULL, location_id uuid NOT NULL,
 menu_item_id uuid NOT NULL, menu_quantity integer NOT NULL CHECK(menu_quantity BETWEEN 1 AND 100000),
 note text NOT NULL DEFAULT '', business_at timestamptz NOT NULL DEFAULT now(), status varchar(12) NOT NULL DEFAULT 'POSTED' CHECK(status IN ('POSTED','REVERSED')),
 reversed_at timestamptz, reversal_reason text NOT NULL DEFAULT '', created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,outlet_id,menu_item_id) REFERENCES menu_items(tenant_id,outlet_id,id),
 FOREIGN KEY(tenant_id,outlet_id) REFERENCES outlets(tenant_id,id), FOREIGN KEY(tenant_id,location_id) REFERENCES inventory_locations(tenant_id,id),
 FOREIGN KEY(tenant_id,created_by) REFERENCES users(tenant_id,id)
);

CREATE TABLE inventory_consumption_lines (
 tenant_id uuid NOT NULL, id uuid NOT NULL, consumption_id uuid NOT NULL, inventory_item_id uuid NOT NULL,
 quantity numeric(18,6) NOT NULL CHECK(quantity>0), unit varchar(24) NOT NULL,
 PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,consumption_id) REFERENCES inventory_consumptions(tenant_id,id),
 FOREIGN KEY(tenant_id,inventory_item_id) REFERENCES inventory_items(tenant_id,id)
);

CREATE TABLE inventory_receipts (
 tenant_id uuid NOT NULL, id uuid NOT NULL, purchase_order_id uuid NOT NULL, received_by uuid NOT NULL,
 reference varchar(100) NOT NULL DEFAULT '', received_at timestamptz NOT NULL DEFAULT now(), notes text NOT NULL DEFAULT '',
 PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,purchase_order_id) REFERENCES inventory_purchase_orders(tenant_id,id),
 FOREIGN KEY(tenant_id,received_by) REFERENCES users(tenant_id,id)
);

CREATE TABLE inventory_movements (
 tenant_id uuid NOT NULL, id uuid NOT NULL, branch_id uuid NOT NULL, outlet_id uuid NOT NULL,
 location_id uuid NOT NULL, inventory_item_id uuid NOT NULL,
 movement_type varchar(16) NOT NULL CHECK(movement_type IN ('OPENING','RECEIPT','CONSUMPTION','ADJUSTMENT','REVERSAL')),
 quantity_delta numeric(18,6) NOT NULL CHECK(quantity_delta<>0), unit_cost numeric(14,4) NOT NULL DEFAULT 0 CHECK(unit_cost>=0),
 reference_type varchar(24) NOT NULL, reference_id uuid NOT NULL, reason text NOT NULL DEFAULT '',
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,branch_id) REFERENCES branches(tenant_id,id), FOREIGN KEY(tenant_id,outlet_id) REFERENCES outlets(tenant_id,id),
 FOREIGN KEY(tenant_id,location_id) REFERENCES inventory_locations(tenant_id,id), FOREIGN KEY(tenant_id,inventory_item_id) REFERENCES inventory_items(tenant_id,id),
 FOREIGN KEY(tenant_id,created_by) REFERENCES users(tenant_id,id)
);
CREATE INDEX inventory_movement_balance ON inventory_movements(tenant_id,location_id,inventory_item_id,created_at);
CREATE INDEX inventory_movement_report ON inventory_movements(tenant_id,branch_id,outlet_id,created_at);

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['inventory_items','inventory_locations','inventory_suppliers','inventory_recipes','inventory_recipe_lines','inventory_purchase_orders','inventory_purchase_order_lines','inventory_consumptions','inventory_consumption_lines','inventory_receipts','inventory_movements'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = nullif(current_setting(''app.tenant_id'',true),'''')::uuid) WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'',true),'''')::uuid)',t);
 END LOOP;
END $$;
