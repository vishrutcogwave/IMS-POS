ALTER TABLE users
  ALTER COLUMN discount_limit_percent SET DEFAULT 0,
  ALTER COLUMN discount_limit_value SET DEFAULT 0;

-- Before per-login limits existed, the database's 100% default was copied to
-- every staff account. Treat those inherited defaults as no discount access.
UPDATE users
SET discount_limit_percent = 0,
    discount_limit_value = 0
WHERE role <> 'OWNER'
  AND discount_limit_type = 'PERCENT'
  AND discount_limit_value = 100
  AND discount_limit_percent = 100;
