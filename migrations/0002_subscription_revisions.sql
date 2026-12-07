-- Apply after 0001. Existing initial snapshots become revision 1.
ALTER TABLE portal_deliveries ADD COLUMN source_revision INTEGER;
UPDATE portal_deliveries SET source_revision=1
  WHERE kind='subscription.snapshot' AND source_revision IS NULL;
CREATE UNIQUE INDEX portal_delivery_subscription_revision
  ON portal_deliveries(subscription_id, source_revision)
  WHERE source_revision IS NOT NULL;
