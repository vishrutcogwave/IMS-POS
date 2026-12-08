CREATE TABLE bill_charge_masters (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  outlet_id uuid NOT NULL,
  name varchar(120) NOT NULL,
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id,outlet_id) REFERENCES outlets(tenant_id,id),
  UNIQUE (tenant_id,outlet_id,id),
  UNIQUE (tenant_id,outlet_id,name)
);
CREATE INDEX bill_charge_masters_outlet_idx ON bill_charge_masters(tenant_id,outlet_id,active,name);
ALTER TABLE bill_charge_masters ENABLE ROW LEVEL SECURITY;
ALTER TABLE bill_charge_masters FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON bill_charge_masters
  USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE bills ADD COLUMN extra_charges jsonb NOT NULL DEFAULT '[]'::jsonb
  CHECK (jsonb_typeof(extra_charges) = 'array');

ALTER TABLE users ADD COLUMN discount_limit_percent numeric(5,2) NOT NULL DEFAULT 100
  CHECK (discount_limit_percent >= 0 AND discount_limit_percent <= 100);
