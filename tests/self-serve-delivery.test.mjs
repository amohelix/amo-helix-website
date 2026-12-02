import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { deliverOne, drainDue, storeSubscriptionSnapshot, storeVerifiedCheckout } from "../functions/lib/self-serve-delivery.js";
import { onRequestPost } from "../functions/api/stripe-webhook.js";
import { reconcileSubscriptions } from "../functions/lib/subscription-reconciliation.js";

function database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../migrations/0001_self_serve_delivery.sql", import.meta.url), "utf8"));
  sqlite.exec(readFileSync(new URL("../migrations/0002_subscription_revisions.sql", import.meta.url), "utf8"));
  sqlite.exec(readFileSync(new URL("../migrations/0003_billing_operations.sql", import.meta.url), "utf8"));
  const db = {
    prepare(sql) {
      return {
        bind(...params) {
          return {
            all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
            first: async () => sqlite.prepare(sql).get(...params),
            run: async () => { const info = sqlite.prepare(sql).run(...params); return { meta: { changes: info.changes } }; },
          };
        },
      };
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) { sqlite.exec("ROLLBACK"); throw error; }
    },
  };
  return { db, sqlite };
}

const event = { id: "evt_Test123", type: "checkout.session.completed", livemode: false, data: { object: { id: "cs_test_Test123" } } };
const signup = {
  signup_attempt_id: "4511e24a-e99a-4c70-93f4-c7b309842711",
  company_name: "Example Company", manager_name: "Taylor Example", manager_email: "taylor@example.com",
  plan: "nexus_pro", technician_count: 3, terms_acceptance_version: "terms-v1",
  stripe_checkout_session_id: "cs_test_Test123", stripe_customer_id: "cus_Test123",
  stripe_subscription_id: "sub_Test123", stripe_price_id: "price_Pro123",
  subscription_status: "trialing", trial_start_epoch: 1790000000,
  trial_end_epoch: 1792592000, current_period_end_epoch: 1792592000,
  cancel_at_period_end: false, cancel_at_epoch: null, pause_collection: null,
};

test("verified checkout stores signup and first snapshot atomically, once", async () => {
  const { db, sqlite } = database();
  const first = await storeVerifiedCheckout(db, event, signup, 1000);
  assert.equal(first.duplicate, false);
  const second = await storeVerifiedCheckout(db, event, signup, 2000);
  assert.equal(second.duplicate, true);
  assert.equal(first.messageId, second.messageId);
  const rows = sqlite.prepare("SELECT * FROM portal_deliveries ORDER BY kind").all();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].message_id, first.messageId);
  assert.equal(JSON.parse(rows[1].message_json).subscription.source_revision, 1);
  assert.equal(rows[1].parent_message_id, first.messageId);
  assert.equal(sqlite.prepare("SELECT latest_revision FROM subscription_delivery_state").get().latest_revision, 1);
  await assert.rejects(storeVerifiedCheckout(db, { ...event, livemode: true }, signup, 3000), /stripe_event_conflict/);
});

test("outage retries the exact signup body, then unlocks its snapshot", async () => {
  const { db, sqlite } = database();
  const { messageId } = await storeVerifiedCheckout(db, event, signup, 1000);
  const env = { SIGNUP_DB: db, NEXUS_SELF_SERVE_DELIVERY_URL: "https://portal.example/v1/platform/self-serve/events",
    NEXUS_SELF_SERVE_HMAC_KEY_ID: "test-key", NEXUS_SELF_SERVE_HMAC_SECRET_HEX: "ab".repeat(32) };
  let bodyBeforeLostReceipt;
  const first = await deliverOne(env, messageId, { now: () => 1000, fetcher: async (_url, request) => {
    bodyBeforeLostReceipt = request.body;
    throw new Error("portal committed but receipt was lost");
  } });
  assert.equal(first.state, "pending");
  assert.equal(sqlite.prepare("SELECT attempts FROM portal_deliveries WHERE message_id=?").get(messageId).attempts, 1);
  assert.deepEqual(await drainDue(env, { now: () => 1001, fetcher: async () => { throw new Error("not due"); } }), []);
  const snapshotId = sqlite.prepare("SELECT message_id FROM portal_deliveries WHERE kind='subscription.snapshot'").get().message_id;
  assert.equal((await deliverOne(env, snapshotId, { now: () => 6000 })).state, "not_due");
  const deliveredBodies = [];
  const fetcher = async (_url, request) => {
    deliveredBodies.push(request.body);
    assert.equal(request.headers["idempotency-key"], JSON.parse(request.body).message_id);
    assert.match(request.headers["x-nexus-signature"], /^v1=[a-f0-9]{64}$/);
    return new Response(JSON.stringify({ schema_version: 1, status: "accepted", reference_id: `ref_${"a".repeat(48)}` }), { status: 202 });
  };
  const results = await drainDue(env, { now: () => 6000, fetcher });
  assert.equal(results[0].state, "delivered");
  assert.equal(results[1].state, "delivered");
  assert.equal(deliveredBodies.length, 2);
  assert.equal(deliveredBodies[0], bodyBeforeLostReceipt);
  assert.equal(JSON.parse(deliveredBodies[0]).kind, "signup.checkout_verified");
  assert.equal(JSON.parse(deliveredBodies[1]).kind, "subscription.snapshot");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM portal_deliveries WHERE state='delivered'").get().count, 2);
  assert.equal(sqlite.prepare("SELECT message_json FROM portal_deliveries WHERE message_id=?").get(messageId).message_json, "{}");
});

test("subscription changes advance durable revisions in delivery order", async () => {
  const { db, sqlite } = database();
  await storeVerifiedCheckout(db, event, signup, 1000);
  const first = {
    stripe_customer_id: signup.stripe_customer_id,
    stripe_subscription_id: signup.stripe_subscription_id,
    stripe_price_id: signup.stripe_price_id,
    status: "active", technician_count: 3,
    trial_end_epoch: signup.trial_end_epoch,
    current_period_end_epoch: 1795184000,
    cancel_at_period_end: false, cancel_at_epoch: null, pause_collection: null,
  };
  const changed = { id: "evt_SubUpdate1", type: "customer.subscription.updated", livemode: false };
  const stored = await storeSubscriptionSnapshot(db, changed, first, 2000);
  assert.equal(stored.revision, 2);
  assert.equal((await storeSubscriptionSnapshot(db, changed, first, 3000)).duplicate, true);
  assert.equal((await storeSubscriptionSnapshot(db,
    { id: "evt_SubUpdate2", type: "customer.subscription.updated", livemode: false }, first, 4000)).unchanged, true);
  const ending = { ...first, cancel_at_period_end: true, cancel_at_epoch: first.current_period_end_epoch };
  assert.equal((await storeSubscriptionSnapshot(db,
    { id: "evt_SubUpdate3", type: "customer.subscription.updated", livemode: false }, ending, 5000)).revision, 3);
  const rows = sqlite.prepare("SELECT message_id,parent_message_id,source_revision FROM portal_deliveries WHERE source_revision IS NOT NULL ORDER BY source_revision").all();
  assert.deepEqual(rows.map(row => row.source_revision), [1, 2, 3]);
  assert.equal(rows[1].parent_message_id, rows[0].message_id);
  assert.equal(rows[2].parent_message_id, rows[1].message_id);
  assert.equal(sqlite.prepare("SELECT latest_revision FROM subscription_delivery_state").get().latest_revision, 3);
});

async function signedRequest(value, secret) {
  const body = JSON.stringify(value), timestamp = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key,
    new TextEncoder().encode(`${timestamp}.${body}`))), byte => byte.toString(16).padStart(2, "0")).join("");
  return new Request("https://amohelix.example/api/stripe-webhook", {
    method: "POST", headers: { "stripe-signature": `t=${timestamp},v1=${signature}` }, body,
  });
}

test("signed Stripe test Checkout creates durable delivery with current subscription fields", async () => {
  const { db, sqlite } = database();
  const env = { SIGNUP_DB: db, STRIPE_WEBHOOK_SECRET: "whsec_test",
    STRIPE_SECRET_KEY: "sk_test_example", STRIPE_PRICE_ID_NEXUS_PRO: "price_Pro123",
    SIGNUP_RECOVERY_EMAIL_HMAC_SECRET_HEX: "cd".repeat(32) };
  const checkout = { ...event, data: { object: {
    id: "cs_test_Test123", object: "checkout.session", mode: "subscription", status: "complete",
    client_reference_id: signup.signup_attempt_id, customer: "cus_Test123",
    subscription: "sub_Test123", metadata: { signup_attempt_id: signup.signup_attempt_id,
      company_name: signup.company_name, manager_name: signup.manager_name,
      manager_email: signup.manager_email, plan: signup.plan,
      technician_count: String(signup.technician_count),
      terms_acceptance_version: signup.terms_acceptance_version },
  } } };
  const current = { id: "sub_Test123", customer: "cus_Test123", status: "trialing",
    start_date: signup.trial_start_epoch, current_period_start: signup.trial_start_epoch,
    trial_end: signup.trial_end_epoch, cancel_at_period_end: false, cancel_at: null,
    pause_collection: null, items: { data: [{ quantity: signup.technician_count,
      current_period_end: signup.current_period_end_epoch,
      price: { id: signup.stripe_price_id, active: true, livemode: false,
        currency: "usd", recurring: { interval: "month", interval_count: 1 } } }] } };
  const original = globalThis.fetch;
  globalThis.fetch = async () => Response.json(current);
  try {
    const request = await signedRequest(checkout, env.STRIPE_WEBHOOK_SECRET);
    assert.equal((await onRequestPost({ request, env })).status, 200);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM portal_deliveries").get().count, 2);
    assert.equal(JSON.parse(sqlite.prepare("SELECT message_json FROM portal_deliveries WHERE kind='signup.checkout_verified'").get().message_json).signup.trial_start_epoch, signup.trial_start_epoch);
  } finally { globalThis.fetch = original; }
});

test("signed subscription webhook reads current Stripe state and persists change", async () => {
  const { db, sqlite } = database();
  const env = { SIGNUP_DB: db, STRIPE_WEBHOOK_SECRET: "whsec_test",
    STRIPE_SECRET_KEY: "sk_test_example", STRIPE_PRICE_ID_NEXUS_PRO: "price_Pro123",
    SIGNUP_RECOVERY_EMAIL_HMAC_SECRET_HEX: "cd".repeat(32) };
  const eventBeforeCheckout = { id: "evt_Before123", type: "customer.subscription.created",
    livemode: false, data: { object: { id: "sub_Test123" } } };
  assert.equal((await onRequestPost({ request: await signedRequest(eventBeforeCheckout, env.STRIPE_WEBHOOK_SECRET), env })).status, 200);
  await storeVerifiedCheckout(db, event, signup, 1000);
  const subscription = { id: "sub_Test123", customer: "cus_Test123", status: "active",
    trial_end: null, cancel_at_period_end: true, cancel_at: 1795184000, pause_collection: null,
    items: { data: [{ quantity: 5, current_period_end: 1795184000,
      price: { id: "price_Pro123", livemode: false, currency: "usd",
        recurring: { interval: "month", interval_count: 1 } } }] } };
  const original = globalThis.fetch;
  globalThis.fetch = async url => {
    assert.match(String(url), /api\.stripe\.com\/v1\/subscriptions\/sub_Test123/);
    return Response.json(subscription);
  };
  try {
    const changed = { id: "evt_Changed123", type: "customer.subscription.updated",
      livemode: false, data: { object: { id: "sub_Test123" } } };
    const response = await onRequestPost({ request: await signedRequest(changed, env.STRIPE_WEBHOOK_SECRET), env });
    assert.equal(response.status, 200);
    assert.equal(sqlite.prepare("SELECT latest_revision FROM subscription_delivery_state").get().latest_revision, 2);
    const body = JSON.parse(sqlite.prepare("SELECT message_json FROM portal_deliveries WHERE source_revision=2").get().message_json);
    assert.equal(body.subscription.technician_count, 5);
    assert.equal(body.subscription.cancel_at_epoch, 1795184000);
    assert.equal((await onRequestPost({ request: await signedRequest(changed, env.STRIPE_WEBHOOK_SECRET), env })).status, 200);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM portal_deliveries WHERE source_revision=2").get().count, 1);
  } finally { globalThis.fetch = original; }
});

test("periodic reconciliation detects a missed Stripe update and schedules the next check", async () => {
  const { db, sqlite } = database();
  await storeVerifiedCheckout(db, event, signup, 1000);
  const env = { SIGNUP_DB: db, STRIPE_SECRET_KEY: "sk_test_example",
    STRIPE_PRICE_ID_NEXUS_PRO: "price_Pro123",
    NEXUS_SELF_SERVE_DELIVERY_URL: "https://portal.example/v1/platform/self-serve/events",
    NEXUS_SELF_SERVE_HMAC_KEY_ID: "test-key", NEXUS_SELF_SERVE_HMAC_SECRET_HEX: "ab".repeat(32) };
  const current = { id: "sub_Test123", customer: "cus_Test123", status: "active",
    trial_end: null, cancel_at_period_end: false, cancel_at: null, pause_collection: null,
    items: { data: [{ quantity: 4, current_period_end: 1795184000,
      price: { id: "price_Pro123", livemode: false, currency: "usd",
        recurring: { interval: "month", interval_count: 1 } } }] } };
  const results = await reconcileSubscriptions(env, {
    now: () => 20_000,
    stripeFetch: async url => {
      assert.match(String(url), /api\.stripe\.com\/v1\/subscriptions\/sub_Test123/);
      return Response.json(current);
    },
    deliveryFetch: async () => { throw new Error("portal endpoint is not available in this test"); },
  });
  assert.deepEqual(results.map(row => row.state), ["snapshot_saved"]);
  assert.equal(sqlite.prepare("SELECT latest_revision FROM subscription_delivery_state").get().latest_revision, 2);
  assert.equal(JSON.parse(sqlite.prepare("SELECT latest_snapshot_json FROM subscription_delivery_state").get().latest_snapshot_json).technician_count, 4);
  assert.equal(sqlite.prepare("SELECT next_reconcile_at_ms FROM subscription_delivery_state").get().next_reconcile_at_ms, 920_000);
});
