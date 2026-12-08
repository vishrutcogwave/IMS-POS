ALTER TABLE users
  ADD COLUMN discount_limit_type varchar(8) NOT NULL DEFAULT 'PERCENT',
  ADD COLUMN discount_limit_value numeric(12,2) NOT NULL DEFAULT 100;

UPDATE users
SET discount_limit_value = discount_limit_percent;

ALTER TABLE users
  ADD CONSTRAINT users_discount_limit_type_check
    CHECK (discount_limit_type IN ('PERCENT', 'AMOUNT')),
  ADD CONSTRAINT users_discount_limit_value_check
    CHECK (discount_limit_value >= 0 AND
      (discount_limit_type <> 'PERCENT' OR discount_limit_value <= 100));
