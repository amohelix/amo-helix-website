-- Apply to the website's dedicated D1 database before enabling Stripe webhooks.
CREATE TABLE IF NOT EXISTS portal_deliveries (
  message_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('signup.checkout_verified', 'subscription.snapshot')),
  stripe_event_id TEXT NOT NULL,
  event_hash TEXT NOT NULL,
  checkout_session_id TEXT UNIQUE,
  subscription_id TEXT NOT NULL,
  parent_message_id TEXT REFERENCES portal_deliveries(message_id),
  message_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'sending', 'delivered', 'rejected')),
  reference_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_ms INTEGER NOT NULL,
  lease_token TEXT,
  lease_until_ms INTEGER,
  last_error TEXT,
  created_at_ms INTEGER NOT NULL,
  UNIQUE (kind, stripe_event_id)
);
CREATE INDEX IF NOT EXISTS portal_deliveries_due ON portal_deliveries(state, next_attempt_ms, lease_until_ms);
CREATE INDEX IF NOT EXISTS portal_deliveries_subscription ON portal_deliveries(subscription_id, created_at_ms);

CREATE TABLE IF NOT EXISTS subscription_delivery_state (
  subscription_id TEXT PRIMARY KEY,
  latest_revision INTEGER NOT NULL CHECK (latest_revision >= 1),
  latest_snapshot_json TEXT NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
