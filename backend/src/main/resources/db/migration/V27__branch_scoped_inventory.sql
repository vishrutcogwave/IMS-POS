-- Inventory balances and purchasing are shared by every outlet in a branch.
ALTER TABLE inventory_locations ALTER COLUMN outlet_id DROP NOT NULL;
ALTER TABLE inventory_movements ALTER COLUMN outlet_id DROP NOT NULL;

CREATE UNIQUE INDEX inventory_branch_store_unique
    ON inventory_locations(tenant_id, branch_id, name) WHERE outlet_id IS NULL;

-- Existing outlet balances are merged to the branch store lazily under the
-- authenticated tenant context, so row-level security is preserved.

CREATE INDEX inventory_branch_balance ON inventory_movements(tenant_id,branch_id,inventory_item_id,created_at);
