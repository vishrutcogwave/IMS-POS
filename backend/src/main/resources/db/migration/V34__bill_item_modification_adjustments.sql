ALTER TABLE bill_items ALTER COLUMN order_item_id DROP NOT NULL;

CREATE TABLE bill_adjustments (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  outlet_id uuid NOT NULL,
  bill_id uuid NOT NULL,
  delta numeric(12,2) NOT NULL CHECK (delta <> 0),
  method varchar(30) NOT NULL,
  reference varchar(160) NOT NULL DEFAULT '',
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id,bill_id) REFERENCES bills(tenant_id,id)
);
CREATE INDEX bill_adjustments_bill_idx ON bill_adjustments(tenant_id,bill_id,created_at);
ALTER TABLE bill_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE bill_adjustments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON bill_adjustments
  USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid);
