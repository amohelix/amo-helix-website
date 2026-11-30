-- Apply after 0002 on the test D1 database before enabling operations features.
ALTER TABLE subscription_delivery_state
  ADD COLUMN next_reconcile_at_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE subscription_delivery_state
  ADD COLUMN last_reconciliation_error TEXT;
ALTER TABLE portal_deliveries ADD COLUMN last_operator_audit_id TEXT;
ALTER TABLE portal_deliveries ADD COLUMN manager_email_hmac TEXT;

CREATE TABLE IF NOT EXISTS delivery_operations_audit (
  audit_id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES portal_deliveries(message_id),
  actor_email TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('retry_rejected_delivery')),
  prior_state TEXT NOT NULL,
  resulting_state TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS delivery_operations_audit_created
  ON delivery_operations_audit(created_at_ms DESC);

CREATE TABLE IF NOT EXISTS billing_portal_nonces (
  nonce TEXT PRIMARY KEY,
  payload_sha256 TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS billing_portal_nonces_expiry
  ON billing_portal_nonces(expires_at_ms);

CREATE TABLE IF NOT EXISTS billing_recovery_challenges (
  challenge_id TEXT PRIMARY KEY,
  manager_email_hmac TEXT NOT NULL,
  code_hmac TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  consumed_at_ms INTEGER
);
CREATE INDEX IF NOT EXISTS billing_recovery_challenges_email_time
  ON billing_recovery_challenges(manager_email_hmac, created_at_ms DESC);
CREATE INDEX IF NOT EXISTS billing_recovery_challenges_expiry
  ON billing_recovery_challenges(expires_at_ms);
