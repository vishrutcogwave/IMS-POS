ALTER TABLE inventory_purchase_orders
    ADD COLUMN order_sequence bigint;

ALTER TABLE inventory_purchase_orders
    DROP CONSTRAINT IF EXISTS inventory_purchase_orders_tenant_id_branch_id_order_number_key;

DO $$
DECLARE current_tenant uuid;
BEGIN
    FOR current_tenant IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', current_tenant::text, true);

        WITH numbered AS (
            SELECT tenant_id,
                   id,
                   row_number() OVER (PARTITION BY tenant_id, branch_id ORDER BY created_at, id) AS order_sequence
            FROM inventory_purchase_orders
            WHERE tenant_id = current_tenant
        )
        UPDATE inventory_purchase_orders purchase
        SET order_sequence = numbered.order_sequence,
            order_number = 'PO-' || CASE
                WHEN numbered.order_sequence < 10000 THEN lpad(numbered.order_sequence::text, 4, '0')
                ELSE numbered.order_sequence::text
            END
        FROM numbered
        WHERE purchase.tenant_id = numbered.tenant_id
          AND purchase.id = numbered.id;
    END LOOP;

    PERFORM set_config('app.tenant_id', '', true);
END $$;

ALTER TABLE inventory_purchase_orders
    ALTER COLUMN order_sequence SET NOT NULL,
    ADD CONSTRAINT inventory_purchase_orders_branch_number_key UNIQUE (tenant_id, branch_id, order_number),
    ADD CONSTRAINT inventory_purchase_orders_branch_sequence_key UNIQUE (tenant_id, branch_id, order_sequence);
