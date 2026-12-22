ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS totp_secret_ciphertext bytea;
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS totp_secret_nonce bytea;
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS totp_secret_tag bytea;
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS totp_last_used_step bigint NOT NULL DEFAULT -1;
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS mfa_enabled boolean NOT NULL DEFAULT false;

ALTER TABLE admin_users DROP CONSTRAINT IF EXISTS admin_users_mfa_secret_check;
ALTER TABLE admin_users ADD CONSTRAINT admin_users_mfa_secret_check CHECK (
  (mfa_enabled = false AND totp_secret_ciphertext IS NULL AND totp_secret_nonce IS NULL AND totp_secret_tag IS NULL)
  OR (mfa_enabled = true AND totp_secret_ciphertext IS NOT NULL AND totp_secret_nonce IS NOT NULL AND totp_secret_tag IS NOT NULL)
);
