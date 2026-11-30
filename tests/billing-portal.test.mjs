import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { onRequestPost } from "../functions/api/billing/portal-session.js";
import { createStripeBillingPortalSession } from "../functions/lib/stripe-billing.js";
import { storeVerifiedCheckout } from "../functions/lib/self-serve-delivery.js";

const secretHex = "ab".repeat(32);
const nonce = "4511e24a-e99a-4c70-93f4-c7b309842711";
const referenceId = `ref_${"a".repeat(48)}`;
const portalUrl = `https://billing.stripe.com/p/session?secret=test_${"A".repeat(40)}`;
const event = { id: "evt_BillingTest123", type: "checkout.session.completed", livemode: false,
  data: { object: { id: "cs_test_Billing123" } } };
const signup = {
  signup_attempt_id: nonce, company_name: "Example Company", manager_name: "Taylor Example",
  manager_email: "taylor@example.com", plan: "nexus_pro", technician_count: 3,
  terms_acceptance_version: "terms-v1", stripe_checkout_session_id: "cs_test_Billing123",
  stripe_customer_id: "cus_Billing123", stripe_subscription_id: "sub_Billing123",
  stripe_price_id: "price_Pro123", subscription_status: "trialing",
  trial_start_epoch: 1790000000, trial_end_epoch: 1792592000,
  current_period_end_epoch: 1792592000, cancel_at_period_end: false,
  cancel_at_epoch: null, pause_collection: null,
};

function database() {
  const sqlite = new DatabaseSync(":memory:");
  for (const file of ["0001_self_serve_delivery.sql", "0002_subscription_revisions.sql", "0003_billing_operations.sql"])
    sqlite.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), "utf8"));
  const db = {
    prepare(sql) { return { bind(...params) { return {
      first: async () => sqlite.prepare(sql).get(...params),
      run: async () => ({ meta: { changes: sqlite.prepare(sql).run(...params).changes } }),
    }; } }; },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try { for (const statement of statements) await statement.run(); sqlite.exec("COMMIT"); }
      catch (error) { sqlite.exec("ROLLBACK"); throw error; }
    },
  };
  return { db, sqlite };
}

async function signedRequest(body, nowEpoch) {
  const raw = JSON.stringify(body);
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw))),
    byte => byte.toString(16).padStart(2, "0")).join("");
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(secretHex.match(/../g), x => Number.parseInt(x, 16)),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const data = `v1\nPOST\n/api/billing/portal-session\n${nowEpoch}\n${digest}`;
  const signature = Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data))),
    byte => byte.toString(16).padStart(2, "0")).join("");
  return new Request("https://amohelix.example/api/billing/portal-session", { method: "POST",
    headers: { "content-type": "application/json", "x-nexus-key-id": "portal-billing-v1",
      "x-nexus-timestamp": String(nowEpoch), "x-nexus-signature": `v1=${signature}`,
      "idempotency-key": body.nonce }, body: raw });
}

test("signed manager billing handoff checks Stripe binding and rejects nonce replay", async () => {
  const { db, sqlite } = database();
  const stored = await storeVerifiedCheckout(db, event, signup, 1_000, "d".repeat(64));
  sqlite.prepare("UPDATE portal_deliveries SET state='delivered', reference_id=? WHERE message_id IN (?, (SELECT message_id FROM portal_deliveries WHERE parent_message_id=?))")
    .run(referenceId, stored.messageId, stored.messageId);
  const nowEpoch = 1_790_000_100;
  const body = { schema_version: 1, portal_reference_id: referenceId,
    stripe_customer_id: signup.stripe_customer_id, stripe_subscription_id: signup.stripe_subscription_id,
    nonce, expires_at_epoch: nowEpoch + 90 };
  const env = { NEXUS_BILLING_HANDOFF_ENABLED: "true", SIGNUP_DB: db, STRIPE_SECRET_KEY: "sk_test_example",
    STRIPE_BILLING_PORTAL_CONFIGURATION_ID: "bpc_NexusTest123",
    STRIPE_PRICE_ID_NEXUS_PRO: signup.stripe_price_id,
    NEXUS_BILLING_HMAC_KEY_ID: "portal-billing-v1", NEXUS_BILLING_HMAC_SECRET_HEX: secretHex,
    NEXUS_WORK_PORTAL_RETURN_URL: "https://portal.example/account" };
  const current = { id: signup.stripe_subscription_id, customer: signup.stripe_customer_id,
    status: "trialing", trial_end: signup.trial_end_epoch, cancel_at_period_end: false,
    cancel_at: null, pause_collection: null, items: { data: [{ quantity: signup.technician_count,
      current_period_end: signup.current_period_end_epoch,
      price: { id: signup.stripe_price_id, livemode: false, currency: "usd",
        recurring: { interval: "month", interval_count: 1 } } }] } };
  const calls = [];
  const fetcher = async (url, init = {}) => {
    calls.push([String(url), init]);
    if (String(url).includes("/v1/subscriptions/")) return Response.json(current);
    assert.match(String(url), /\/v1\/billing_portal\/sessions$/);
    assert.equal(new URLSearchParams(init.body).get("customer"), signup.stripe_customer_id);
    assert.equal(new URLSearchParams(init.body).get("return_url"), env.NEXUS_WORK_PORTAL_RETURN_URL);
    assert.equal(new URLSearchParams(init.body).get("configuration"), env.STRIPE_BILLING_PORTAL_CONFIGURATION_ID);
    return Response.json({ url: portalUrl });
  };
  const request = await signedRequest(body, nowEpoch);
  const first = await onRequestPost({ request, env, fetcher, nowEpoch });
  assert.equal(first.status, 200);
  assert.equal((await first.json()).url, portalUrl);
  assert.equal(calls.length, 2);
  const replay = await onRequestPost({ request: await signedRequest(body, nowEpoch), env, fetcher, nowEpoch });
  assert.equal(replay.status, 409);
  assert.equal(calls.length, 3); // Stripe state is rechecked before nonce reservation.
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS total FROM billing_portal_nonces").get().total, 1);
});

test("manager billing handoff stays closed unless explicitly enabled", async () => {
  let fetchCalls = 0;
  const request = await signedRequest({ schema_version: 1, portal_reference_id: referenceId,
    stripe_customer_id: signup.stripe_customer_id, stripe_subscription_id: signup.stripe_subscription_id,
    nonce, expires_at_epoch: 1_790_000_190 }, 1_790_000_100);
  const response = await onRequestPost({ request, env: {}, nowEpoch: 1_790_000_100,
    fetcher: async () => { fetchCalls += 1; throw new Error("must remain closed"); } });
  assert.equal(response.status, 503);
  assert.equal(fetchCalls, 0);
});

test("Stripe portal session needs an explicit configuration and current URL shape", async () => {
  const valid = { STRIPE_SECRET_KEY: "sk_test_example",
    STRIPE_BILLING_PORTAL_CONFIGURATION_ID: "bpc_NexusTest123" };
  let calls = 0;
  const fetcher = async (_url, init) => {
    calls += 1;
    assert.equal(new URLSearchParams(init.body).get("configuration"), valid.STRIPE_BILLING_PORTAL_CONFIGURATION_ID);
    return Response.json({ url: portalUrl });
  };
  await assert.rejects(createStripeBillingPortalSession(
    { STRIPE_SECRET_KEY: valid.STRIPE_SECRET_KEY }, "cus_Billing123",
    { returnUrl: "https://work.amohelix.com/staging-portal", idempotencyKey: "billing-test", fetcher },
  ), /billing_session_configuration_invalid/);
  assert.equal(calls, 0);
  assert.equal((await createStripeBillingPortalSession(valid, "cus_Billing123", {
    returnUrl: "https://work.amohelix.com/staging-portal", idempotencyKey: "billing-test", fetcher,
  })).url, portalUrl);
  const hostile = async () => Response.json({ url: `${portalUrl}&redirect=https://evil.example` });
  await assert.rejects(createStripeBillingPortalSession(valid, "cus_Billing123", {
    returnUrl: "https://work.amohelix.com/staging-portal", idempotencyKey: "billing-test-2", fetcher: hostile,
  }), /billing_session_create_failed/);
});
