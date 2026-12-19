CREATE TABLE inventory_day_settings (
  tenant_id uuid NOT NULL, branch_id uuid NOT NULL,
  closing_minutes integer NOT NULL CHECK (closing_minutes BETWEEN 0 AND 1439),
  recipient varchar(254) NOT NULL DEFAULT '',
  next_day date NOT NULL, last_sent date,
  attempt_at timestamptz, delivery_status text NOT NULL DEFAULT '',
  PRIMARY KEY (tenant_id,branch_id),
  FOREIGN KEY (tenant_id,branch_id) REFERENCES branches(tenant_id,id) ON DELETE CASCADE
);
ALTER TABLE inventory_day_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_day_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON inventory_day_settings
 USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);

CREATE FUNCTION inventory_day(at_time timestamptz, minutes integer) RETURNS date
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT ((at_time AT TIME ZONE 'Asia/Kolkata') - make_interval(mins => minutes))::date
$$;

-- Freeze the closing rule on insert. Existing rows retain midnight IST.
CREATE FUNCTION inventory_stamp_cutoff() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE branch uuid;
BEGIN
  IF TG_TABLE_NAME='inventory_consumptions' THEN
    SELECT branch_id INTO STRICT branch FROM outlets WHERE tenant_id=NEW.tenant_id AND id=NEW.outlet_id;
  ELSIF TG_TABLE_NAME='inventory_receipts' THEN
    SELECT branch_id INTO STRICT branch FROM inventory_purchase_orders WHERE tenant_id=NEW.tenant_id AND id=NEW.purchase_order_id;
  ELSE
    branch:=NEW.branch_id;
  END IF;
  SELECT coalesce((SELECT closing_minutes FROM inventory_day_settings
    WHERE tenant_id=NEW.tenant_id AND branch_id=branch FOR SHARE),0) INTO NEW.cutoff_minutes;
  IF TG_TABLE_NAME='inventory_movements' THEN
    IF NEW.reference_type='CONSUMPTION' THEN
      SELECT business_date INTO NEW.source_day FROM inventory_consumptions
        WHERE tenant_id=NEW.tenant_id AND id=NEW.reference_id;
    END IF;
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE inventory_movements ADD COLUMN source_day date;
ALTER TABLE inventory_purchase_orders
  ADD COLUMN cutoff_minutes integer NOT NULL DEFAULT 0,
  ADD COLUMN business_date date GENERATED ALWAYS AS (inventory_day(created_at,cutoff_minutes)) STORED;
CREATE TRIGGER inventory_cutoff BEFORE INSERT ON inventory_purchase_orders
  FOR EACH ROW EXECUTE FUNCTION inventory_stamp_cutoff();
ALTER TABLE inventory_receipts
  ADD COLUMN cutoff_minutes integer NOT NULL DEFAULT 0,
  ADD COLUMN business_date date GENERATED ALWAYS AS (inventory_day(received_at,cutoff_minutes)) STORED;
CREATE TRIGGER inventory_cutoff BEFORE INSERT ON inventory_receipts
  FOR EACH ROW EXECUTE FUNCTION inventory_stamp_cutoff();
ALTER TABLE inventory_purchase_returns
  ADD COLUMN cutoff_minutes integer NOT NULL DEFAULT 0,
  ADD COLUMN business_date date GENERATED ALWAYS AS (inventory_day(returned_at,cutoff_minutes)) STORED;
CREATE TRIGGER inventory_cutoff BEFORE INSERT ON inventory_purchase_returns
  FOR EACH ROW EXECUTE FUNCTION inventory_stamp_cutoff();
ALTER TABLE inventory_consumptions
  ADD COLUMN cutoff_minutes integer NOT NULL DEFAULT 0,
  ADD COLUMN business_date date GENERATED ALWAYS AS (inventory_day(business_at,cutoff_minutes)) STORED;
CREATE TRIGGER inventory_cutoff BEFORE INSERT ON inventory_consumptions
  FOR EACH ROW EXECUTE FUNCTION inventory_stamp_cutoff();
ALTER TABLE inventory_movements
  ADD COLUMN cutoff_minutes integer NOT NULL DEFAULT 0,
  ADD COLUMN business_date date GENERATED ALWAYS AS (coalesce(source_day, inventory_day(created_at,cutoff_minutes))) STORED;
CREATE TRIGGER inventory_cutoff BEFORE INSERT ON inventory_movements
  FOR EACH ROW EXECUTE FUNCTION inventory_stamp_cutoff();
CREATE INDEX inventory_movement_day ON inventory_movements(tenant_id,branch_id,business_date);
