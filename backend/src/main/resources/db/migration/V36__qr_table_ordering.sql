ALTER TABLE tenants ADD COLUMN qr_ordering_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE orders ADD COLUMN customer_phone varchar(40) NOT NULL DEFAULT '';

-- A capability-only lookup. It contains no customer data; public resolution uses an
-- unguessable token hash and then enters the matched tenant's RLS transaction.
CREATE TABLE qr_public_links (
  token_hash char(64) PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  qr_id uuid NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX qr_public_links_tenant ON qr_public_links(tenant_id,qr_id);

CREATE TABLE table_qr_codes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  outlet_id uuid NOT NULL,
  table_id uuid NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,outlet_id,table_id),
  FOREIGN KEY (tenant_id,outlet_id,table_id) REFERENCES restaurant_tables(tenant_id,outlet_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id)
);

CREATE TABLE qr_guest_sessions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  outlet_id uuid NOT NULL,
  table_id uuid NOT NULL,
  qr_id uuid NOT NULL,
  name varchar(120) NOT NULL,
  mobile varchar(40) NOT NULL,
  token_hash char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  UNIQUE (tenant_id,id),
  UNIQUE (token_hash),
  FOREIGN KEY (tenant_id,outlet_id,table_id) REFERENCES restaurant_tables(tenant_id,outlet_id,id),
  FOREIGN KEY (tenant_id,qr_id) REFERENCES table_qr_codes(tenant_id,id)
);
CREATE INDEX qr_guest_sessions_expiry ON qr_guest_sessions(expires_at);

CREATE TABLE qr_service_requests (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  outlet_id uuid NOT NULL,
  table_id uuid NOT NULL,
  guest_session_id uuid NOT NULL,
  request_type varchar(12) NOT NULL CHECK (request_type IN ('ORDER','BILL')),
  status varchar(12) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACCEPTED','REJECTED','COMPLETED')),
  order_id uuid,
  handled_by uuid,
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,outlet_id,table_id) REFERENCES restaurant_tables(tenant_id,outlet_id,id),
  FOREIGN KEY (tenant_id,guest_session_id) REFERENCES qr_guest_sessions(tenant_id,id),
  FOREIGN KEY (tenant_id,order_id) REFERENCES orders(tenant_id,id),
  FOREIGN KEY (tenant_id,handled_by) REFERENCES users(tenant_id,id)
);
CREATE INDEX qr_service_requests_queue ON qr_service_requests(tenant_id,outlet_id,status,created_at);

CREATE TABLE qr_request_lines (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  request_id uuid NOT NULL,
  menu_item_id uuid NOT NULL,
  name varchar(200) NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 999),
  unit_price numeric(12,2) NOT NULL CHECK (unit_price >= 0),
  tax_rate numeric(5,2) NOT NULL CHECK (tax_rate BETWEEN 0 AND 100),
  variant varchar(100) NOT NULL DEFAULT '',
  modifiers jsonb NOT NULL DEFAULT '[]',
  notes text NOT NULL DEFAULT '',
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,request_id) REFERENCES qr_service_requests(tenant_id,id),
  FOREIGN KEY (tenant_id,menu_item_id) REFERENCES menu_items(tenant_id,id)
);
CREATE INDEX qr_request_lines_request ON qr_request_lines(tenant_id,request_id);

DO $$ DECLARE table_name text; BEGIN
  FOREACH table_name IN ARRAY ARRAY['table_qr_codes','qr_guest_sessions','qr_service_requests','qr_request_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',table_name);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = nullif(current_setting(''app.tenant_id'',true),'''')::uuid) WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'',true),'''')::uuid)',table_name);
  END LOOP;
END $$;
