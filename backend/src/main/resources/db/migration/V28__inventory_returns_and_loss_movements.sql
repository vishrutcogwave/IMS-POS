-- Keep every stock correction in the immutable branch movement ledger.
ALTER TABLE inventory_movements
    ALTER COLUMN movement_type TYPE varchar(24);

ALTER TABLE inventory_movements
    DROP CONSTRAINT inventory_movements_movement_type_check;

ALTER TABLE inventory_movements
    ADD CONSTRAINT inventory_movements_movement_type_check CHECK (
        movement_type IN (
            'OPENING', 'RECEIPT', 'CONSUMPTION', 'ADJUSTMENT', 'REVERSAL',
            'PURCHASE_RETURN', 'DAMAGE', 'EXPIRY', 'WASTAGE', 'LOSS',
            'FOUND', 'CUSTOMER_RETURN', 'COUNT_ADJUSTMENT'
        )
    );

CREATE TABLE inventory_purchase_returns (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL,
    branch_id uuid NOT NULL,
    location_id uuid NOT NULL,
    purchase_order_id uuid NOT NULL,
    supplier_id uuid NOT NULL,
    return_number varchar(40) NOT NULL,
    reference varchar(100) NOT NULL DEFAULT '',
    notes text NOT NULL DEFAULT '',
    created_by uuid NOT NULL,
    returned_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, branch_id, return_number),
    FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id),
    FOREIGN KEY (tenant_id, location_id) REFERENCES inventory_locations(tenant_id, id),
    FOREIGN KEY (tenant_id, purchase_order_id) REFERENCES inventory_purchase_orders(tenant_id, id),
    FOREIGN KEY (tenant_id, supplier_id) REFERENCES inventory_suppliers(tenant_id, id),
    FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id)
);

CREATE TABLE inventory_purchase_return_lines (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL,
    purchase_return_id uuid NOT NULL,
    purchase_order_line_id uuid NOT NULL,
    inventory_item_id uuid NOT NULL,
    quantity numeric(18,6) NOT NULL CHECK (quantity > 0),
    unit_cost numeric(14,4) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, purchase_return_id, purchase_order_line_id),
    FOREIGN KEY (tenant_id, purchase_return_id) REFERENCES inventory_purchase_returns(tenant_id, id),
    FOREIGN KEY (tenant_id, purchase_order_line_id) REFERENCES inventory_purchase_order_lines(tenant_id, id),
    FOREIGN KEY (tenant_id, inventory_item_id) REFERENCES inventory_items(tenant_id, id)
);

CREATE INDEX inventory_purchase_return_branch ON inventory_purchase_returns(tenant_id, branch_id, returned_at);
CREATE INDEX inventory_purchase_return_line_order ON inventory_purchase_return_lines(tenant_id, purchase_order_line_id);

ALTER TABLE inventory_purchase_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_purchase_returns FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON inventory_purchase_returns
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE inventory_purchase_return_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_purchase_return_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON inventory_purchase_return_lines
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
