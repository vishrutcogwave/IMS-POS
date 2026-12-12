ALTER TABLE branches
  ADD COLUMN payment_methods text[] NOT NULL DEFAULT ARRAY['CASH','CARD','UPI'];

-- Preserve every method that was enabled at any outlet before moving the setting
-- to branch scope. No existing branch loses a previously configured method.
UPDATE branches b
SET payment_methods = COALESCE((
  SELECT array_agg(DISTINCT method ORDER BY method)
  FROM outlets o CROSS JOIN LATERAL unnest(o.payment_methods) AS method
  WHERE o.tenant_id=b.tenant_id AND o.branch_id=b.id
), ARRAY['CASH','CARD','UPI']);

CREATE TABLE payment_method_masters (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  code varchar(30) NOT NULL,
  name varchar(60) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, name)
);

ALTER TABLE payment_method_masters ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_method_masters FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payment_method_masters
  USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid);
