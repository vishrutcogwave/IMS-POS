-- Existing redemptions already satisfy the narrower uniqueness constraint.
CREATE UNIQUE INDEX cover_once_per_pass ON cover_pass_redemptions(tenant_id,bill_id,cover_pass_id)
    WHERE reversed_at IS NULL;
DROP INDEX cover_once;

-- Never enqueue historical addresses on upgrade.
ALTER TABLE cover_passes
    ADD COLUMN email_status text NOT NULL DEFAULT 'NONE' CHECK(email_status IN ('NONE','PENDING','SENDING','SENT','FAILED')),
    ADD COLUMN email_requested_at timestamptz,
    ADD COLUMN email_attempt_at timestamptz;
CREATE INDEX cover_delivery_queue ON cover_passes(tenant_id,email_requested_at)
    WHERE email_status IN ('PENDING','SENDING');
