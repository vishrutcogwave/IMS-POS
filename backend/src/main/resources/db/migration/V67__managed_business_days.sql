ALTER TABLE users DROP CONSTRAINT users_permitted_actions;
ALTER TABLE users ADD CONSTRAINT users_permitted_actions CHECK (
  permitted_actions IS NULL OR (
    role <> 'OWNER' AND cardinality(permitted_actions) > 0 AND
    permitted_actions <@ ARRAY[
      'DASHBOARD','ORDER','DISCOUNT','BILL_MODIFY','OPEN_BILL','TRANSFER','KITCHEN','BILL','CANCEL','REPORT','SETTINGS','USERS','PRINT',
      'PRINT_BILL','REPRINT_KOT','REPRINT_NC_KOT','REPRINT_BILL','PRINT_JOBS','PRINT_TEST','PRINT_RETRY',
      'INVENTORY','INVENTORY_MANAGE','PURCHASE','PURCHASE_VIEW','PURCHASE_CREATE','PURCHASE_EDIT',
      'PURCHASE_APPROVE','PURCHASE_RECEIVE','PURCHASE_RETURN','SUPPLIER_MANAGE','QR_REQUESTS','BAR_VIEW','BAR_COUNTER','INVENTORY_UPLOAD','BAR_ISSUE','BAR_RECEIVE','BAR_CONSUME','BAR_CONFIRM','BAR_RETURN','BAR_WASTE','BAR_EDIT','BAR_REPORT','DAY_START','DAY_CLOSE','DAY_CORRECT'
    ]::text[]
  )
);

ALTER TABLE inventory_day_settings ADD COLUMN managed boolean NOT NULL DEFAULT false;
CREATE TABLE branch_days (
 tenant_id uuid NOT NULL,branch_id uuid NOT NULL,business_date date NOT NULL,
 opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),opened_by text NOT NULL,
 deadline timestamptz NOT NULL,closed_at timestamptz,closed_by text,
 summary jsonb, report_body text, mail_state text,mail_at timestamptz,attempts int NOT NULL DEFAULT 0,
 PRIMARY KEY(tenant_id,branch_id,business_date),
 FOREIGN KEY(tenant_id,branch_id) REFERENCES branches(tenant_id,id) ON DELETE CASCADE,
 CHECK (deadline>opened_at AND (closed_at IS NULL OR closed_at>=opened_at))
);
CREATE UNIQUE INDEX one_open_branch_day ON branch_days(tenant_id,branch_id) WHERE closed_at IS NULL;
ALTER TABLE branch_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE branch_days FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON branch_days USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);

-- A business date starts at the earlier of midnight or an early opening,
-- except when yesterday's service ran past midnight.
CREATE FUNCTION pos_boundary(t uuid, b uuid, d date, z text) RETURNS timestamptz
LANGUAGE sql STABLE AS $$
 SELECT coalesce(
   (SELECT opened_at FROM branch_days WHERE tenant_id=t AND branch_id=b AND business_date=d AND opened_at < (d::timestamp AT TIME ZONE z)),
   (SELECT coalesce(closed_at,deadline) FROM branch_days WHERE tenant_id=t AND branch_id=b AND business_date=d-1
     AND coalesce(closed_at,deadline) > (d::timestamp AT TIME ZONE z)),
   d::timestamp AT TIME ZONE z)
$$;
CREATE FUNCTION pos_day(t uuid, outlet uuid, stamp timestamptz, z text) RETURNS date
LANGUAGE sql STABLE AS $$
 SELECT coalesce((SELECT d.business_date FROM outlets o JOIN branch_days d ON d.tenant_id=o.tenant_id AND d.branch_id=o.branch_id
   WHERE o.tenant_id=t AND o.id=outlet AND stamp>=d.opened_at AND stamp<coalesce(d.closed_at,d.deadline)
   ORDER BY d.business_date DESC LIMIT 1),(stamp AT TIME ZONE z)::date)
$$;

CREATE FUNCTION enforce_branch_day() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE branch uuid; day_key date; ts timestamptz; managed_day boolean;
BEGIN
 IF current_setting('app.transaction_reset',true)='yes' THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME IN ('orders','bills','kots','qr_service_requests','inventory_consumptions') THEN
   SELECT branch_id INTO STRICT branch FROM outlets WHERE tenant_id=NEW.tenant_id AND id=NEW.outlet_id;
 ELSIF TG_TABLE_NAME='order_items' THEN
   SELECT o.branch_id INTO STRICT branch FROM orders x JOIN outlets o ON o.tenant_id=x.tenant_id AND o.id=x.outlet_id
     WHERE x.tenant_id=NEW.tenant_id AND x.id=NEW.order_id;
 ELSIF TG_TABLE_NAME IN ('payments','bill_adjustments') THEN
   SELECT o.branch_id INTO STRICT branch FROM bills x JOIN outlets o ON o.tenant_id=x.tenant_id AND o.id=x.outlet_id
     WHERE x.tenant_id=NEW.tenant_id AND x.id=NEW.bill_id;
 ELSIF TG_TABLE_NAME='inventory_receipts' THEN
   SELECT branch_id INTO STRICT branch FROM inventory_purchase_orders WHERE tenant_id=NEW.tenant_id AND id=NEW.purchase_order_id;
 ELSE branch:=NEW.branch_id;
 END IF;
 SELECT managed INTO managed_day FROM inventory_day_settings WHERE tenant_id=NEW.tenant_id AND branch_id=branch FOR SHARE;
 IF managed_day IS NOT TRUE THEN
   IF TG_OP='INSERT' AND TG_TABLE_NAME LIKE 'inventory_%' THEN NEW.cutoff_minutes:=0; END IF;
   RETURN NEW;
 END IF;
 SELECT business_date INTO day_key FROM branch_days WHERE tenant_id=NEW.tenant_id AND branch_id=branch
   AND closed_at IS NULL AND deadline>clock_timestamp() AND opened_at<=now();
 IF day_key IS NULL THEN RAISE EXCEPTION 'Business day closed' USING ERRCODE='P7001'; END IF;
 IF TG_OP='INSERT' AND TG_TABLE_NAME LIKE 'inventory_%' THEN
   ts:=now();
   IF TG_TABLE_NAME='inventory_consumptions' THEN ts:=NEW.business_at; END IF;
   IF TG_TABLE_NAME='inventory_consumptions' AND NOT EXISTS (
      SELECT 1 FROM branch_days WHERE tenant_id=NEW.tenant_id AND branch_id=branch AND business_date=day_key
      AND ts>=date_trunc('minute',opened_at) AND ts<deadline) THEN
     RAISE EXCEPTION 'Consumption time outside day' USING ERRCODE='P7002';
   END IF;
   -- Map the actual timestamp to the session date without modifying the timestamp.
   NEW.cutoff_minutes:=((ts AT TIME ZONE 'Asia/Kolkata')::date-day_key)*1440;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER validate_business_day BEFORE INSERT OR UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION enforce_branch_day();
CREATE TRIGGER validate_business_day BEFORE INSERT OR UPDATE ON order_items FOR EACH ROW EXECUTE FUNCTION enforce_branch_day();
CREATE TRIGGER validate_business_day BEFORE INSERT OR UPDATE ON kots FOR EACH ROW EXECUTE FUNCTION enforce_branch_day();
CREATE TRIGGER validate_business_day BEFORE INSERT OR UPDATE ON bills FOR EACH ROW EXECUTE FUNCTION enforce_branch_day();
CREATE TRIGGER validate_business_day BEFORE INSERT OR UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION enforce_branch_day();
CREATE TRIGGER validate_business_day BEFORE INSERT OR UPDATE ON bill_adjustments FOR EACH ROW EXECUTE FUNCTION enforce_branch_day();
CREATE TRIGGER validate_business_day BEFORE INSERT OR UPDATE ON qr_service_requests FOR EACH ROW EXECUTE FUNCTION enforce_branch_day();
CREATE TRIGGER validate_business_day BEFORE INSERT OR UPDATE ON inventory_movements FOR EACH ROW EXECUTE FUNCTION enforce_branch_day();
CREATE TRIGGER validate_business_day BEFORE INSERT OR UPDATE ON inventory_purchase_orders FOR EACH ROW EXECUTE FUNCTION enforce_branch_day();
CREATE TRIGGER validate_business_day BEFORE INSERT OR UPDATE ON inventory_receipts FOR EACH ROW EXECUTE FUNCTION enforce_branch_day();
CREATE TRIGGER validate_business_day BEFORE INSERT OR UPDATE ON inventory_purchase_returns FOR EACH ROW EXECUTE FUNCTION enforce_branch_day();
CREATE TRIGGER validate_business_day BEFORE INSERT OR UPDATE ON inventory_consumptions FOR EACH ROW EXECUTE FUNCTION enforce_branch_day();
CREATE TRIGGER validate_business_day BEFORE INSERT OR UPDATE ON bar_entries FOR EACH ROW EXECUTE FUNCTION enforce_branch_day();
