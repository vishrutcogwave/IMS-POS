-- Exact-hash capability lookup used only to find the tenant-scoped guest session.
-- Contains no customer information and is not searchable by table or restaurant.
CREATE TABLE qr_guest_session_lookup (
  token_hash char(64) PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  guest_session_id uuid NOT NULL,
  active boolean NOT NULL DEFAULT true,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id,guest_session_id) REFERENCES qr_guest_sessions(tenant_id,id)
);
CREATE INDEX qr_guest_lookup_expiry ON qr_guest_session_lookup(expires_at);
