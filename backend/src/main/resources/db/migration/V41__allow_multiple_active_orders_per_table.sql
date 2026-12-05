DROP INDEX IF EXISTS one_active_order_per_table;

CREATE INDEX IF NOT EXISTS orders_active_table_lookup
    ON orders (tenant_id, table_id, created_at DESC, id DESC)
    WHERE table_id IS NOT NULL AND status IN ('OPEN', 'BILL_PENDING');
