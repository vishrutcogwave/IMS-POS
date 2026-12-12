CREATE TABLE tenant_payment_qr_targets (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  method_code varchar(30) NOT NULL,
  target varchar(180) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, method_code)
);

ALTER TABLE tenant_payment_qr_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_payment_qr_targets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenant_payment_qr_targets
  USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid);
