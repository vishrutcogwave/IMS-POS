ALTER TABLE users DROP CONSTRAINT users_permitted_actions;
ALTER TABLE users ADD CONSTRAINT users_permitted_actions CHECK (
  permitted_actions IS NULL OR (
    role <> 'OWNER' AND cardinality(permitted_actions) > 0 AND
    permitted_actions <@ ARRAY[
      'DASHBOARD','ORDER','DISCOUNT','BILL_MODIFY','OPEN_BILL','TRANSFER','KITCHEN','BILL','CANCEL','REPORT','SETTINGS','USERS','PRINT',
      'PRINT_BILL','REPRINT_KOT','REPRINT_NC_KOT','REPRINT_BILL','PRINT_JOBS','PRINT_TEST','PRINT_RETRY',
      'INVENTORY','INVENTORY_MANAGE','PURCHASE','PURCHASE_VIEW','PURCHASE_CREATE','PURCHASE_EDIT',
      'PURCHASE_APPROVE','PURCHASE_RECEIVE','PURCHASE_RETURN','SUPPLIER_MANAGE','QR_REQUESTS','BAR_VIEW','BAR_ISSUE','BAR_RECEIVE','BAR_CONSUME','BAR_CONFIRM','BAR_RETURN','BAR_WASTE','BAR_EDIT','BAR_REPORT'
    ]::text[]
  )
);


ALTER TABLE inventory_items ADD COLUMN bottle_ml integer CHECK (bottle_ml BETWEEN 1 AND 100000),
 ADD COLUMN minimum_bottles integer NOT NULL DEFAULT 0 CHECK (minimum_bottles >= 0);
ALTER TABLE inventory_movements DROP CONSTRAINT inventory_movements_movement_type_check;
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_movement_type_check CHECK (
 movement_type IN ('OPENING','RECEIPT','CONSUMPTION','ADJUSTMENT','REVERSAL','PURCHASE_RETURN','DAMAGE',
 'EXPIRY','WASTAGE','LOSS','FOUND','CUSTOMER_RETURN','COUNT_ADJUSTMENT','BAR_ISSUE','BAR_RETURN'));

-- Each transfer line pairs with exactly one whole-bottle store movement by reference_id.
CREATE TABLE bar_entries (
 tenant_id uuid NOT NULL, id uuid NOT NULL, branch_id uuid NOT NULL, item_id uuid NOT NULL,
 document_no text NOT NULL, business_date date NOT NULL, kind text NOT NULL CHECK(kind IN ('ISSUE','RETURN','CLOSE')),
 draft boolean NOT NULL DEFAULT false, bottles integer NOT NULL DEFAULT 0 CHECK(bottles>=0),
 consumed_ml bigint NOT NULL DEFAULT 0 CHECK(consumed_ml>=0), waste_ml bigint NOT NULL DEFAULT 0 CHECK(waste_ml>=0),
 counted_ml bigint CHECK(counted_ml>=0), reason text NOT NULL, staff text NOT NULL, created_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 version integer NOT NULL DEFAULT 1, received_by text, received_at timestamptz,
 PRIMARY KEY (tenant_id,id),
 FOREIGN KEY(tenant_id,branch_id) REFERENCES branches(tenant_id,id),
 FOREIGN KEY(tenant_id,item_id) REFERENCES inventory_items(tenant_id,id),
 FOREIGN KEY(tenant_id,created_by) REFERENCES users(tenant_id,id),
 CHECK ((kind='CLOSE' AND bottles=0) OR (kind<>'CLOSE' AND bottles>0 AND NOT draft AND consumed_ml=0 AND waste_ml=0))
);
CREATE UNIQUE INDEX bar_daily_close ON bar_entries(tenant_id,branch_id,item_id,business_date) WHERE kind='CLOSE';
CREATE INDEX bar_history ON bar_entries(tenant_id,branch_id,business_date,item_id);
ALTER TABLE bar_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE bar_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON bar_entries USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
