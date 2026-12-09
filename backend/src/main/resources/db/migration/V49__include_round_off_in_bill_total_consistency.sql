ALTER TABLE bills DROP CONSTRAINT IF EXISTS bill_total_consistency;

ALTER TABLE bills
  ADD CONSTRAINT bill_total_consistency
  CHECK (discount <= subtotal AND total = subtotal - discount + tax + round_off_amount);
