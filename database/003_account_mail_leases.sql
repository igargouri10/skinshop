-- Delivery is claimed briefly in SQL; external HTTP never holds the commerce lock.
ALTER TABLE shop_account_mail_outbox ADD COLUMN IF NOT EXISTS lease_id uuid NULL;
ALTER TABLE shop_account_mail_outbox ADD COLUMN IF NOT EXISTS lease_until timestamptz NULL;
ALTER TABLE shop_account_mail_outbox ADD COLUMN IF NOT EXISTS first_attempt_at timestamptz NULL;
ALTER TABLE shop_account_mail_outbox ADD COLUMN IF NOT EXISTS provider_message_id text NULL;
ALTER TABLE shop_account_mail_outbox ADD COLUMN IF NOT EXISTS last_error_code text NULL;
CREATE INDEX IF NOT EXISTS shop_account_mail_leases ON shop_account_mail_outbox(lease_until) WHERE state='pending';
