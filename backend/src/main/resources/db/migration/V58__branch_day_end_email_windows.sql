DROP INDEX day_end_email_due;
ALTER TABLE day_end_email_settings RENAME COLUMN send_time TO end_time;
ALTER TABLE day_end_email_settings
    ADD COLUMN start_time time NOT NULL DEFAULT '00:00';

CREATE INDEX day_end_email_due ON day_end_email_settings(tenant_id,scheduled,end_time);
