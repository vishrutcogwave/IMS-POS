CREATE TABLE cover_passes (
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    id UUID NOT NULL,
    outlet_id UUID NOT NULL,
    pass_code VARCHAR(32) NOT NULL,
    customer_name VARCHAR(128) NOT NULL,
    mobile VARCHAR(32) NOT NULL,
    email VARCHAR(128),
    initial_amount NUMERIC(12,2) NOT NULL,
    remaining_amount NUMERIC(12,2) NOT NULL,
    payment_method VARCHAR(32) NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
    created_by VARCHAR(128),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    redeemed_at TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, pass_code),
    FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets(tenant_id, id)
);

CREATE TABLE cover_pass_redemptions (
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    id UUID NOT NULL,
    cover_pass_id UUID NOT NULL,
    bill_id UUID NOT NULL,
    amount_applied NUMERIC(12,2) NOT NULL,
    applied_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, cover_pass_id) REFERENCES cover_passes(tenant_id, id),
    FOREIGN KEY (tenant_id, bill_id) REFERENCES bills(tenant_id, id)
);

ALTER TABLE cover_passes ENABLE ROW LEVEL SECURITY;
ALTER TABLE cover_passes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cover_passes
  USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE cover_pass_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE cover_pass_redemptions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cover_pass_redemptions
  USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid);
