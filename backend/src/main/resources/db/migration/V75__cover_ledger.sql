ALTER TABLE cover_passes
    ADD COLUMN branch_id uuid,
    ADD CONSTRAINT cover_balance CHECK (initial_amount>0 AND remaining_amount BETWEEN 0 AND initial_amount),
    ADD CONSTRAINT cover_branch FOREIGN KEY (tenant_id,branch_id) REFERENCES branches(tenant_id,id);
CREATE TRIGGER validate_business_day BEFORE INSERT ON cover_passes
    FOR EACH ROW EXECUTE FUNCTION enforce_branch_day();
ALTER TABLE cover_pass_redemptions ADD COLUMN reversed_at timestamptz,
    ADD CONSTRAINT cover_positive CHECK (amount_applied>0);
CREATE UNIQUE INDEX cover_once ON cover_pass_redemptions(tenant_id,bill_id) WHERE reversed_at IS NULL;
CREATE INDEX cover_history ON cover_passes(tenant_id,outlet_id,created_at DESC);
CREATE INDEX cover_usage ON cover_pass_redemptions(tenant_id,cover_pass_id);
