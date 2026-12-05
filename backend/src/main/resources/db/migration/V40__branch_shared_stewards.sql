ALTER TABLE stewards ADD COLUMN branch_id uuid;

DO $$
DECLARE current_tenant uuid;
BEGIN
    FOR current_tenant IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', current_tenant::text, true);

        UPDATE stewards s
        SET branch_id = o.branch_id
        FROM outlets o
        WHERE o.tenant_id = s.tenant_id AND o.id = s.outlet_id;
    END LOOP;

    PERFORM set_config('app.tenant_id', '', true);
END $$;

DROP INDEX steward_name_per_outlet;
ALTER TABLE stewards DROP CONSTRAINT stewards_tenant_id_outlet_id_fkey;
ALTER TABLE stewards DROP COLUMN outlet_id;
ALTER TABLE stewards ALTER COLUMN branch_id SET NOT NULL;
ALTER TABLE stewards ADD CONSTRAINT stewards_tenant_branch_fk
    FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id) ON DELETE CASCADE;
CREATE INDEX stewards_by_branch
    ON stewards (tenant_id, branch_id, lower(name));
