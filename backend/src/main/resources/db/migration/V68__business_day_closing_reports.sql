ALTER TABLE inventory_day_settings ALTER COLUMN recipient TYPE text;
ALTER TABLE inventory_day_settings ADD COLUMN email_enabled boolean NOT NULL DEFAULT false;

-- Run in each tenant's RLS context. Keep existing closing recipients authoritative.
DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id',t::text,true);
    UPDATE inventory_day_settings SET email_enabled=true WHERE tenant_id=t AND recipient<>'';
    INSERT INTO inventory_day_settings(tenant_id,branch_id,closing_minutes,recipient,next_day,email_enabled)
    SELECT tenant_id,branch_id,180,
           (SELECT string_agg(email,', ') FROM jsonb_array_elements_text(recipients) AS a(email)),
           current_date,scheduled
    FROM day_end_email_settings WHERE tenant_id=t AND jsonb_array_length(recipients)>0
    ON CONFLICT (tenant_id,branch_id) DO UPDATE SET recipient=excluded.recipient
      WHERE inventory_day_settings.recipient='';
    UPDATE day_end_email_settings SET scheduled=false WHERE tenant_id=t AND scheduled;
  END LOOP;
  PERFORM set_config('app.tenant_id','',true);
END $$;
