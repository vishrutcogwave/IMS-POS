-- Keep one bill record and number while item edits are in progress. Payment
-- reversals remain attached to the bill for the audit trail but are excluded
-- from active payment totals.
ALTER TABLE bills DROP CONSTRAINT bills_status_check;
ALTER TABLE bills ADD CONSTRAINT bills_status_check CHECK (status IN ('OPEN','EDITING','PAID','CANCELLED'));

ALTER TABLE payments ADD COLUMN reversed_at timestamptz;
ALTER TABLE payments ADD COLUMN reversal_reason text NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN refund_reference varchar(160) NOT NULL DEFAULT '';

CREATE INDEX active_bill_payments_idx ON payments(tenant_id,bill_id) WHERE reversed_at IS NULL;
