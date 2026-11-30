import { normalizedSubscription, stripeSubscription } from "../../stripe-webhook.js";
import { readSignedServiceRequest } from "../../../lib/service-auth.js";
import { drainDue, sha256, storeSubscriptionSnapshot } from "../../../lib/self-serve-delivery.js";

const STRIPE_ID = /^sub_[A-Za-z0-9]+$/;
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff" },
});

export async function onRequestGet({ request, env, params, waitUntil, fetcher = fetch, nowEpoch = Math.floor(Date.now() / 1000) }) {
  const id = params?.subscription_id;
  if (!STRIPE_ID.test(id || "") || !env.SIGNUP_DB || typeof env.SIGNUP_DB.prepare !== "function"
      || typeof env.STRIPE_SECRET_KEY !== "string") return json({ message: "Subscription snapshot is unavailable." }, 404);
  let path;
  try { path = new URL(request.url).pathname; }
  catch { return json({ message: "Request could not be authenticated." }, 401); }
  try {
    const raw = await readSignedServiceRequest(request, { keyId: env.NEXUS_SELF_SERVE_HMAC_KEY_ID,
      secretHex: env.NEXUS_SELF_SERVE_HMAC_SECRET_HEX, path, maxBytes: 0, nowEpoch });
    if (raw !== "") throw new Error("body_not_allowed");
  } catch { return json({ message: "Request could not be authenticated." }, 401); }
  try {
    const saved = await env.SIGNUP_DB.prepare(`SELECT latest_snapshot_json FROM subscription_delivery_state
      WHERE subscription_id=?`).bind(id).first();
    if (!saved) return json({ message: "Subscription snapshot was not found." }, 404);
    const previous = JSON.parse(saved.latest_snapshot_json);
    let stripe;
    try { stripe = await stripeSubscription(env, id, fetcher); }
    catch { return json({ message: "Current subscription is temporarily unavailable." }, 503); }
    const current = normalizedSubscription(stripe, env, previous.trial_end_epoch);
    if (!current || current.stripe_subscription_id !== id
        || current.stripe_customer_id !== previous.stripe_customer_id) {
      return json({ message: "Current subscription could not be verified." }, 503);
    }
    const eventStateHash = await sha256(JSON.stringify({ livemode: env.STRIPE_SECRET_KEY.startsWith("sk_live_"), current }));
    const event = { id: `evt_reconcile${eventStateHash}`,
      livemode: env.STRIPE_SECRET_KEY.startsWith("sk_live_"), type: "subscription.reconciliation" };
    const stored = await storeSubscriptionSnapshot(env.SIGNUP_DB, event, current);
    await env.SIGNUP_DB.prepare(`UPDATE subscription_delivery_state SET next_reconcile_at_ms=?,
      last_reconciliation_error=NULL WHERE subscription_id=?`).bind(Date.now() + 15 * 60_000, id).run();
    if (stored.messageId && typeof waitUntil === "function") {
      waitUntil(drainDue(env).catch(() => {}));
    }
    const row = await env.SIGNUP_DB.prepare(`SELECT latest_snapshot_json FROM subscription_delivery_state
      WHERE subscription_id=?`).bind(id).first();
    return json({ schema_version: 1, subscription: JSON.parse(row.latest_snapshot_json) });
  } catch { return json({ message: "Current subscription snapshot could not be saved." }, 503); }
}

export async function onRequest(context) {
  if (context.request.method !== "GET") return json({ message: "Method not allowed." }, 405);
  return onRequestGet(context);
}
