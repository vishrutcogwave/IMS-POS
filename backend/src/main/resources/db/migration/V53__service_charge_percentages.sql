-- New service-charge masters use a percentage. Keep the legacy amount column
-- nullable so previously configured fixed charges remain visible for editing,
-- while existing bill JSON snapshots remain completely unchanged.
ALTER TABLE bill_charge_masters
  ADD COLUMN rate numeric(5,2);

ALTER TABLE bill_charge_masters
  ADD CONSTRAINT bill_charge_masters_rate_check
  CHECK (rate IS NULL OR (rate >= 0 AND rate <= 100));

ALTER TABLE bill_charge_masters
  ALTER COLUMN amount DROP NOT NULL;

ALTER TABLE bill_charge_masters
  DROP CONSTRAINT IF EXISTS bill_charge_masters_amount_check;

-- Fixed amount masters cannot silently continue as active service charges.
UPDATE bill_charge_masters SET active=false, updated_at=now() WHERE rate IS NULL;
