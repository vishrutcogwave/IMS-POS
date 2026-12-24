-- Enable cover charges feature flag for tenants
ALTER TABLE tenants ADD COLUMN cover_charges_enabled boolean NOT NULL DEFAULT false;
