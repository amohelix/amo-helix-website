import { stripeSubscription, normalizedSubscription } from "../stripe-webhook.js";
import { sha256 } from "../../lib/self-serve-delivery.js";
import { readSignedServiceRequest } from "../../lib/service-auth.js";
import { createStripeBillingPortalSession } from "../../lib/stripe-billing.js";

const PATH = "/api/billing/portal-session";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STRIPE_ID = /^(?:cus|sub)_[A-Za-z0-9]+$/;
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff" },
});

function portalReturnUrl(env) {
  const value = env.NEXUS_WORK_PORTAL_RETURN_URL;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.origin !== value.replace(/\/$/, "") && url.toString() !== value
      || url.username || url.password || url.search || url.hash) throw new Error("portal_return_url_invalid");
  return url.toString();
}

export async function onRequestPost({ request, env, fetcher = fetch, nowEpoch = Math.floor(Date.now() / 1000) }) {
  if (env.NEXUS_BILLING_HANDOFF_ENABLED !== "true") {
    return json({ message: "Billing management is temporarily unavailable." }, 503);
  }
  if (!env.SIGNUP_DB || typeof env.SIGNUP_DB.prepare !== "function"
      || typeof env.STRIPE_SECRET_KEY !== "string") return json({ message: "Billing is temporarily unavailable." }, 503);
  let raw;
  try {
    raw = await readSignedServiceRequest(request, {
      keyId: env.NEXUS_BILLING_HMAC_KEY_ID,
      secretHex: env.NEXUS_BILLING_HMAC_SECRET_HEX,
      path: PATH, maxBytes: 4_096, nowEpoch,
    });
  } catch { return json({ message: "Billing request could not be authenticated." }, 401); }
  let input;
  try { input = JSON.parse(raw); } catch { return json({ message: "Billing request could not be read." }, 400); }
  const expected = ["schema_version", "portal_reference_id", "stripe_customer_id", "stripe_subscription_id", "cancellation_mode", "nonce", "expires_at_epoch"];
  if (!input || typeof input !== "object" || Array.isArray(input)
      || Object.keys(input).sort().join("|") !== expected.slice().sort().join("|")
      || input.schema_version !== 1 || !/^ref_[a-f0-9]{48}$/.test(input.portal_reference_id || "")
      || !STRIPE_ID.test(input.stripe_customer_id || "") || !STRIPE_ID.test(input.stripe_subscription_id || "")
      || !["at_period_end", "immediately"].includes(input.cancellation_mode)
      || !UUID.test(input.nonce || "") || !Number.isSafeInteger(input.expires_at_epoch)
      || input.expires_at_epoch <= nowEpoch || input.expires_at_epoch > nowEpoch + 120) {
    return json({ message: "Billing request is invalid or expired." }, 400);
  }
  if (request.headers.get("idempotency-key") !== input.nonce) {
    return json({ message: "Billing request could not be authenticated." }, 401);
  }
  const nonceBodyHash = await sha256(raw);
  try {
    const signup = await env.SIGNUP_DB.prepare(`SELECT reference_id FROM portal_deliveries
      WHERE kind='signup.checkout_verified' AND subscription_id=? AND state='delivered'`)
      .bind(input.stripe_subscription_id).first();
    const saved = await env.SIGNUP_DB.prepare(`SELECT latest_snapshot_json FROM subscription_delivery_state
      WHERE subscription_id=?`).bind(input.stripe_subscription_id).first();
    if (!signup || signup.reference_id !== input.portal_reference_id || !saved) {
      return json({ message: "Subscription was not found for this Portal reference." }, 404);
    }
    const prior = JSON.parse(saved.latest_snapshot_json);
    if (prior.stripe_subscription_id !== input.stripe_subscription_id
        || prior.stripe_customer_id !== input.stripe_customer_id) {
      return json({ message: "Subscription was not found for this Portal reference." }, 404);
    }
    let current;
    try { current = await stripeSubscription(env, input.stripe_subscription_id, fetcher); }
    catch { return json({ message: "Current subscription could not be checked." }, 503); }
    const normalized = normalizedSubscription(current, env, prior.trial_end_epoch);
    if (!normalized || normalized.stripe_subscription_id !== input.stripe_subscription_id
        || normalized.stripe_customer_id !== input.stripe_customer_id) {
      return json({ message: "Current subscription could not be verified." }, 503);
    }
    if (input.cancellation_mode === "at_period_end" && normalized.status === "trialing"
        && normalized.current_period_end_epoch !== normalized.trial_end_epoch) {
      return json({ message: "Trial-end cancellation requires assistance. Contact AMO Helix." }, 409);
    }
    let returnUrl;
    try { returnUrl = portalReturnUrl(env); }
    catch { return json({ message: "Billing return route is not configured." }, 503); }
    const reserved = await env.SIGNUP_DB.prepare(`INSERT OR IGNORE INTO billing_portal_nonces
      (nonce, payload_sha256, created_at_ms, expires_at_ms) VALUES (?, ?, ?, ?)`)
      .bind(input.nonce, nonceBodyHash, nowEpoch * 1000, input.expires_at_epoch * 1000).run();
    if (reserved.meta?.changes !== 1) return json({ message: "This billing request has already been used." }, 409);
    const session = await createStripeBillingPortalSession(env, input.stripe_customer_id, {
      subscriptionId: input.stripe_subscription_id,
      returnUrl, idempotencyKey: `portal-${input.nonce}`,
      cancellationMode: input.cancellation_mode, fetcher,
    });
    return json({ schema_version: 1, url: session.url, expires_at_epoch: session.expires_at_epoch });
  } catch { return json({ message: "Billing is temporarily unavailable." }, 503); }
}

export async function onRequest(context) {
  if (context.request.method !== "POST") return json({ message: "Method not allowed." }, 405);
  return onRequestPost(context);
}
