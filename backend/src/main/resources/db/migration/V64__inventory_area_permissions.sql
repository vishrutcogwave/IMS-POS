ALTER TABLE users DROP CONSTRAINT users_permitted_actions;
ALTER TABLE users ADD CONSTRAINT users_permitted_actions CHECK (
  permitted_actions IS NULL OR (
    role <> 'OWNER' AND cardinality(permitted_actions) > 0 AND
    permitted_actions <@ ARRAY[
      'DASHBOARD','ORDER','DISCOUNT','BILL_MODIFY','OPEN_BILL','TRANSFER','KITCHEN','BILL','CANCEL','REPORT','SETTINGS','USERS','PRINT',
      'PRINT_BILL','REPRINT_KOT','REPRINT_NC_KOT','REPRINT_BILL','PRINT_JOBS','PRINT_TEST','PRINT_RETRY',
      'INVENTORY','INVENTORY_MANAGE','PURCHASE','PURCHASE_VIEW','PURCHASE_CREATE','PURCHASE_EDIT',
      'PURCHASE_APPROVE','PURCHASE_RECEIVE','PURCHASE_RETURN','SUPPLIER_MANAGE','QR_REQUESTS','BAR_VIEW','BAR_COUNTER','INVENTORY_UPLOAD','BAR_ISSUE','BAR_RECEIVE','BAR_CONSUME','BAR_CONFIRM','BAR_RETURN','BAR_WASTE','BAR_EDIT','BAR_REPORT'
    ]::text[]
  )
);


-- Retain access previously granted by the combined inventory permissions.
DO $$
DECLARE current_tenant uuid;
BEGIN
    FOR current_tenant IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', current_tenant::text, true);
        UPDATE users
        SET permitted_actions = permitted_actions
            || CASE WHEN 'BAR_VIEW'=ANY(permitted_actions) THEN ARRAY['BAR_COUNTER'] ELSE ARRAY[]::text[] END
            || CASE WHEN 'INVENTORY_MANAGE'=ANY(permitted_actions) THEN ARRAY['INVENTORY_UPLOAD'] ELSE ARRAY[]::text[] END
        WHERE tenant_id=current_tenant AND 'INVENTORY'=ANY(permitted_actions)
            AND permitted_actions && ARRAY['BAR_VIEW','INVENTORY_MANAGE']::text[];
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
