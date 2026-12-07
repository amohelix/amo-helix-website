import { normalizedSubscription, stripeSubscription } from "../api/stripe-webhook.js";
import { deliverOne, drainDue, sha256, storeSubscriptionSnapshot } from "./self-serve-delivery.js";

const RECONCILE_INTERVAL_MS = 15 * 60_000;
const RETRY_INTERVAL_MS = 5 * 60_000;
const MAX_SUBSCRIPTIONS_PER_RUN = 50;

async function updateSchedule(db, subscriptionId, nextAt, error) {
  await db.prepare(`UPDATE subscription_delivery_state SET next_reconcile_at_ms=?,
    last_reconciliation_error=? WHERE subscription_id=?`).bind(nextAt, error, subscriptionId).run();
}

export async function reconcileSubscriptions(env, {
  now = Date.now, stripeFetch = fetch, deliveryFetch = fetch, limit = MAX_SUBSCRIPTIONS_PER_RUN,
} = {}) {
  const db = env.SIGNUP_DB;
  if (!db || typeof db.prepare !== "function") throw new Error("signup database unavailable");
  const currentMs = now();
  const due = await db.prepare(`SELECT subscription_id, latest_snapshot_json
    FROM subscription_delivery_state WHERE next_reconcile_at_ms<=?
    ORDER BY next_reconcile_at_ms, subscription_id LIMIT ?`).bind(currentMs, limit).all();
  const results = [];
  for (const row of due.results || []) {
    try {
      const previous = JSON.parse(row.latest_snapshot_json);
      const subscription = await stripeSubscription(env, row.subscription_id, stripeFetch);
      const current = normalizedSubscription(subscription, env, previous.trial_end_epoch);
      if (!current || current.stripe_subscription_id !== row.subscription_id
          || current.stripe_customer_id !== previous.stripe_customer_id) {
        await updateSchedule(db, row.subscription_id, currentMs + RETRY_INTERVAL_MS,
          "stripe_state_mismatch");
        results.push({ subscriptionId: row.subscription_id, state: "invalid" });
        continue;
      }
      const eventStateHash = await sha256(JSON.stringify({ livemode: env.STRIPE_SECRET_KEY.startsWith("sk_live_"), current }));
      const event = {
        id: `evt_reconcile${eventStateHash}`,
        livemode: env.STRIPE_SECRET_KEY.startsWith("sk_live_"),
        type: "subscription.reconciliation",
      };
      const stored = await storeSubscriptionSnapshot(db, event, current, currentMs);
      await updateSchedule(db, row.subscription_id, currentMs + RECONCILE_INTERVAL_MS, null);
      if (stored.messageId) {
        await deliverOne(env, stored.messageId, { now, fetcher: deliveryFetch });
        await drainDue(env, { now, fetcher: deliveryFetch });
      }
      results.push({ subscriptionId: row.subscription_id,
        state: stored.messageId ? "snapshot_saved" : stored.unchanged ? "unchanged" : "already_saved" });
    } catch {
      await updateSchedule(db, row.subscription_id, now() + RETRY_INTERVAL_MS,
        "stripe_reconciliation_failed");
      results.push({ subscriptionId: row.subscription_id, state: "retry_scheduled" });
    }
  }
  return results;
}

