ALTER TABLE users DROP CONSTRAINT users_permitted_actions;
ALTER TABLE users ADD CONSTRAINT users_permitted_actions CHECK (
  permitted_actions IS NULL OR (role <> 'OWNER' AND cardinality(permitted_actions)>0 AND permitted_actions <@ ARRAY[
    'DASHBOARD','ORDER','DISCOUNT','BILL_MODIFY','OPEN_BILL','TRANSFER','KITCHEN','BILL','CANCEL','REPORT','SETTINGS','USERS','PRINT',
    'PRINT_BILL','REPRINT_KOT','REPRINT_NC_KOT','REPRINT_BILL','PRINT_JOBS','PRINT_TEST','PRINT_RETRY',
    'INVENTORY','INVENTORY_MANAGE','PURCHASE','PURCHASE_VIEW','PURCHASE_CREATE','PURCHASE_EDIT',
    'PURCHASE_APPROVE','PURCHASE_RECEIVE','PURCHASE_RETURN','SUPPLIER_MANAGE','QR_REQUESTS','BAR_VIEW','BAR_COUNTER','INVENTORY_UPLOAD',
    'BAR_ISSUE','BAR_RECEIVE','BAR_CONSUME','BAR_CONFIRM','BAR_RETURN','BAR_WASTE','BAR_EDIT','BAR_REPORT','BAR_STOCK_IMPORT',
    'DAY_START','DAY_CLOSE','DAY_CORRECT']::text[])
);

CREATE TABLE bar_counter_adjustments (
  tenant_id uuid NOT NULL, id uuid NOT NULL, branch_id uuid NOT NULL, item_id uuid NOT NULL,
  business_date date NOT NULL, before_ml bigint NOT NULL CHECK(before_ml>=0),
  after_ml bigint NOT NULL CHECK(after_ml>=0), loose_ml bigint NOT NULL CHECK(loose_ml>=0 AND loose_ml<=after_ml),
  reason text NOT NULL, staff text NOT NULL, created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id),
  FOREIGN KEY(tenant_id,branch_id) REFERENCES branches(tenant_id,id),
  FOREIGN KEY(tenant_id,item_id) REFERENCES inventory_items(tenant_id,id),
  FOREIGN KEY(tenant_id,created_by) REFERENCES users(tenant_id,id)
);
CREATE INDEX bar_counter_adjustment_history ON bar_counter_adjustments(tenant_id,branch_id,item_id,business_date);
ALTER TABLE bar_counter_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE bar_counter_adjustments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON bar_counter_adjustments USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
