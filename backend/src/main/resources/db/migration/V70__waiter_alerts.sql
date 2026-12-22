-- Device subscriptions end automatically when the corresponding staff session is revoked.
alter table auth_sessions add column waiter_outlet_id uuid, add column waiter_fcm_token text;
create index auth_sessions_waiter_outlet on auth_sessions(tenant_id, waiter_outlet_id)
    where waiter_fcm_token is not null;
