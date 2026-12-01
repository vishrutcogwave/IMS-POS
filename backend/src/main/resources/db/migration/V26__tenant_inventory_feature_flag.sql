-- Inventory remains disabled for every existing restaurant unless the platform admin enables it.
ALTER TABLE tenants ADD COLUMN inventory_enabled boolean NOT NULL DEFAULT false;
