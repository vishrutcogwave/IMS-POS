ALTER TABLE document_counters ADD COLUMN generation integer NOT NULL DEFAULT 1 CHECK (generation > 0);
ALTER TABLE branch_bill_counters ADD COLUMN generation integer NOT NULL DEFAULT 1 CHECK (generation > 0);
ALTER TABLE branch_bill_counters DROP CONSTRAINT branch_bill_counters_value_check;
ALTER TABLE branch_bill_counters ADD CONSTRAINT branch_bill_counters_value_check CHECK (value >= 0);

ALTER TABLE kots ADD COLUMN number_series integer NOT NULL DEFAULT 1 CHECK (number_series > 0);
ALTER TABLE bills ADD COLUMN number_series integer NOT NULL DEFAULT 1 CHECK (number_series > 0);
ALTER TABLE kots DROP CONSTRAINT kots_tenant_id_outlet_id_number_key;
ALTER TABLE kots ADD CONSTRAINT kots_tenant_outlet_number_series_key UNIQUE (tenant_id,outlet_id,number,number_series);
ALTER TABLE bills DROP CONSTRAINT bills_tenant_id_outlet_id_number_key;
ALTER TABLE bills ADD CONSTRAINT bills_tenant_outlet_number_series_key UNIQUE (tenant_id,outlet_id,number,number_series);
