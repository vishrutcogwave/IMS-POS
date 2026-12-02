ALTER TABLE kot_items
  ADD COLUMN ready boolean NOT NULL DEFAULT false;

UPDATE kot_items i
SET ready = true
FROM kots k
WHERE k.tenant_id = i.tenant_id
  AND k.id = i.kot_id
  AND k.status IN ('READY', 'SERVED');
