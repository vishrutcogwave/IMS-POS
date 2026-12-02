-- Kitchen & KOTs and Order Display stay disabled unless a platform admin enables KDS.
ALTER TABLE tenants ADD COLUMN kds_enabled boolean NOT NULL DEFAULT false;
