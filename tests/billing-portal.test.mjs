import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { onRequestPost } from "../functions/api/billing/portal-session.js";
import { onRequestPost as verifyRecoveryCode } from "../functions/api/billing/recovery/verify.js";
import { createStripeBillingPortalSession } from "../functions/lib/stripe-billing.js";
import { storeVerifiedCheckout } from "../functions/lib/self-serve-delivery.js";
import { hmacHex, readSignedServiceRequest } from "../functions/lib/service-auth.js";

const secretHex = "ab".repeat(32);
const nonce = "4511e24a-e99a-4c70-93f4-c7b309842711";
const referenceId = `ref_${"a".repeat(48)}`;
const portalUrl = `https://billing.stripe.com/p/session?secret=test_${"A".repeat(40)}`;
const portalSession = (configuration, returnUrl, url = portalUrl) => ({
  object: "billing_portal.session", configuration, customer: "cus_Billing123",
  return_url: returnUrl, livemode: false, flow: { type: "subscription_cancel" }, url,
});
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
      all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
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

test("website accepts the frozen Portal billing signature bytes", async () => {
  const vector = JSON.parse(readFileSync(new URL("./fixtures/SELF_SERVE_BILLING_SIGNATURE_VECTOR_V1.json", import.meta.url), "utf8"));
  const request = new Request(`https://amohelix.example${vector.path}`, {
    method: vector.method,
    headers: { "content-type": "application/json", "x-nexus-key-id": vector.key_id,
      "x-nexus-timestamp": String(vector.timestamp_epoch), "x-nexus-signature": vector.signature,
      "idempotency-key": vector.idempotency_key },
    body: vector.body_utf8,
  });
  assert.equal(await readSignedServiceRequest(request, {
    keyId: vector.key_id, secretHex: vector.secret_hex, path: vector.path,
    maxBytes: 4_096, nowEpoch: vector.timestamp_epoch,
  }), vector.body_utf8);
  const payload = JSON.parse(vector.body_utf8);
  assert.equal(payload.nonce, vector.idempotency_key);
  assert.equal(payload.expires_at_epoch, vector.timestamp_epoch + 120);
  assert.equal(payload.stripe_subscription_id, "sub_Billing123");
});

test("signed manager billing handoff checks Stripe binding and rejects nonce replay", async () => {
  const { db, sqlite } = database();
  const stored = await storeVerifiedCheckout(db, event, signup, 1_000, "d".repeat(64));
  sqlite.prepare("UPDATE portal_deliveries SET state='delivered', reference_id=? WHERE message_id IN (?, (SELECT message_id FROM portal_deliveries WHERE parent_message_id=?))")
    .run(referenceId, stored.messageId, stored.messageId);
  const nowEpoch = 1_790_000_100;
  const body = { schema_version: 1, portal_reference_id: referenceId,
    stripe_customer_id: signup.stripe_customer_id, stripe_subscription_id: signup.stripe_subscription_id,
    cancellation_mode: "at_period_end", nonce, expires_at_epoch: nowEpoch + 90 };
  const env = { NEXUS_BILLING_HANDOFF_ENABLED: "true", SIGNUP_DB: db, STRIPE_SECRET_KEY: "sk_test_example",
    STRIPE_BILLING_PORTAL_PERIOD_END_CONFIGURATION_ID: "bpc_NexusEnd123",
    STRIPE_BILLING_PORTAL_IMMEDIATE_CONFIGURATION_ID: "bpc_NexusNow123",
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
  const configurations = [];
  const fetcher = async (url, init = {}) => {
    calls.push([String(url), init]);
    if (String(url).includes("/v1/subscriptions/")) return Response.json(current);
    assert.match(String(url), /\/v1\/billing_portal\/sessions$/);
    assert.equal(new URLSearchParams(init.body).get("customer"), signup.stripe_customer_id);
    assert.equal(new URLSearchParams(init.body).get("return_url"), env.NEXUS_WORK_PORTAL_RETURN_URL);
    assert.equal(new URLSearchParams(init.body).get("flow_data[type]"), "subscription_cancel");
    assert.equal(new URLSearchParams(init.body).get("flow_data[subscription_cancel][subscription]"), signup.stripe_subscription_id);
    configurations.push(new URLSearchParams(init.body).get("configuration"));
    return Response.json(portalSession(new URLSearchParams(init.body).get("configuration"),
      env.NEXUS_WORK_PORTAL_RETURN_URL));
  };
  const request = await signedRequest(body, nowEpoch);
  const first = await onRequestPost({ request, env, fetcher, nowEpoch });
  assert.equal(first.status, 200);
  assert.equal((await first.json()).url, portalUrl);
  assert.equal(calls.length, 2);
  assert.deepEqual(configurations, [env.STRIPE_BILLING_PORTAL_PERIOD_END_CONFIGURATION_ID]);
  const replay = await onRequestPost({ request: await signedRequest(body, nowEpoch), env, fetcher, nowEpoch });
  assert.equal(replay.status, 409);
  assert.equal(calls.length, 3); // Stripe state is rechecked before nonce reservation.
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS total FROM billing_portal_nonces").get().total, 1);
  const immediate = await onRequestPost({ request: await signedRequest({
    ...body, cancellation_mode: "immediately", nonce: "4511e24a-e99a-4c70-93f4-c7b309842712",
  }, nowEpoch), env, fetcher, nowEpoch });
  assert.equal(immediate.status, 200);
  assert.deepEqual(configurations, [env.STRIPE_BILLING_PORTAL_PERIOD_END_CONFIGURATION_ID,
    env.STRIPE_BILLING_PORTAL_IMMEDIATE_CONFIGURATION_ID]);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS total FROM billing_portal_nonces").get().total, 2);
  const invalid = await onRequestPost({ request: await signedRequest({
    ...body, cancellation_mode: "other", nonce: "4511e24a-e99a-4c70-93f4-c7b309842713",
  }, nowEpoch), env, fetcher, nowEpoch });
  assert.equal(invalid.status, 400);
  current.items.data[0].current_period_end += 86_400;
  const unsafe = await onRequestPost({ request: await signedRequest({
    ...body, nonce: "4511e24a-e99a-4c70-93f4-c7b309842715",
  }, nowEpoch), env, fetcher, nowEpoch });
  assert.equal(unsafe.status, 409);
  assert.equal(configurations.length, 2); // No Stripe portal session for the wrong end date.
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS total FROM billing_portal_nonces").get().total, 2);
  const safeImmediate = await onRequestPost({ request: await signedRequest({
    ...body, cancellation_mode: "immediately", nonce: "4511e24a-e99a-4c70-93f4-c7b309842716",
  }, nowEpoch), env, fetcher, nowEpoch });
  assert.equal(safeImmediate.status, 200);
  assert.equal(configurations.at(-1), env.STRIPE_BILLING_PORTAL_IMMEDIATE_CONFIGURATION_ID);
});

test("manager billing handoff stays closed unless explicitly enabled", async () => {
  let fetchCalls = 0;
  const request = await signedRequest({ schema_version: 1, portal_reference_id: referenceId,
    stripe_customer_id: signup.stripe_customer_id, stripe_subscription_id: signup.stripe_subscription_id,
    cancellation_mode: "at_period_end", nonce, expires_at_epoch: 1_790_000_190 }, 1_790_000_100);
  const response = await onRequestPost({ request, env: {}, nowEpoch: 1_790_000_100,
    fetcher: async () => { fetchCalls += 1; throw new Error("must remain closed"); } });
  assert.equal(response.status, 503);
  assert.equal(fetchCalls, 0);
});

test("Stripe portal session needs an explicit configuration and current URL shape", async () => {
  const valid = { STRIPE_SECRET_KEY: "sk_test_example",
    STRIPE_BILLING_PORTAL_PERIOD_END_CONFIGURATION_ID: "bpc_NexusEnd123",
    STRIPE_BILLING_PORTAL_IMMEDIATE_CONFIGURATION_ID: "bpc_NexusNow123" };
  let calls = 0;
  const configurations = [];
  const fetcher = async (_url, init) => {
    calls += 1;
    configurations.push(new URLSearchParams(init.body).get("configuration"));
    return Response.json(portalSession(new URLSearchParams(init.body).get("configuration"),
      "https://work.amohelix.com/staging-portal"));
  };
  await assert.rejects(createStripeBillingPortalSession(
    { STRIPE_SECRET_KEY: valid.STRIPE_SECRET_KEY }, "cus_Billing123",
    { subscriptionId: "sub_Billing123", returnUrl: "https://work.amohelix.com/staging-portal", idempotencyKey: "billing-test",
      cancellationMode: "at_period_end", fetcher },
  ), /billing_session_configuration_invalid/);
  assert.equal(calls, 0);
  assert.equal((await createStripeBillingPortalSession(valid, "cus_Billing123", {
    subscriptionId: "sub_Billing123", returnUrl: "https://work.amohelix.com/staging-portal", idempotencyKey: "billing-test",
    cancellationMode: "at_period_end", fetcher,
  })).url, portalUrl);
  assert.equal((await createStripeBillingPortalSession(valid, "cus_Billing123", {
    subscriptionId: "sub_Billing123", returnUrl: "https://work.amohelix.com/staging-portal", idempotencyKey: "billing-test-now",
    cancellationMode: "immediately", fetcher,
  })).url, portalUrl);
  assert.deepEqual(configurations, [valid.STRIPE_BILLING_PORTAL_PERIOD_END_CONFIGURATION_ID,
    valid.STRIPE_BILLING_PORTAL_IMMEDIATE_CONFIGURATION_ID]);
  await assert.rejects(createStripeBillingPortalSession(valid, "cus_Billing123", {
    subscriptionId: "sub_Billing123", returnUrl: "https://work.amohelix.com/staging-portal", idempotencyKey: "billing-test-invalid",
    cancellationMode: "other", fetcher,
  }), /billing_session_configuration_invalid/);
  assert.equal(calls, 2);
  await assert.rejects(createStripeBillingPortalSession(valid, "cus_Billing123", {
    subscriptionId: "sub_wrong/other", returnUrl: "https://work.amohelix.com/staging-portal",
    idempotencyKey: "billing-test-wrong-subscription", cancellationMode: "at_period_end", fetcher,
  }), /billing_session_configuration_invalid/);
  assert.equal(calls, 2);
  const hostile = async () => Response.json(portalSession(valid.STRIPE_BILLING_PORTAL_PERIOD_END_CONFIGURATION_ID,
    "https://work.amohelix.com/staging-portal", `${portalUrl}&redirect=https://evil.example`));
  await assert.rejects(createStripeBillingPortalSession(valid, "cus_Billing123", {
    subscriptionId: "sub_Billing123", returnUrl: "https://work.amohelix.com/staging-portal", idempotencyKey: "billing-test-2",
    cancellationMode: "at_period_end", fetcher: hostile,
  }), /billing_session_create_failed/);
  const mismatched = async () => Response.json(portalSession(
    valid.STRIPE_BILLING_PORTAL_IMMEDIATE_CONFIGURATION_ID,
    "https://work.amohelix.com/staging-portal"));
  await assert.rejects(createStripeBillingPortalSession(valid, "cus_Billing123", {
    subscriptionId: "sub_Billing123", returnUrl: "https://work.amohelix.com/staging-portal",
    idempotencyKey: "billing-test-mismatch", cancellationMode: "at_period_end", fetcher: mismatched,
  }), /billing_session_create_failed/);
  const wrongModeUrl = async () => Response.json(portalSession(
    valid.STRIPE_BILLING_PORTAL_PERIOD_END_CONFIGURATION_ID,
    "https://work.amohelix.com/staging-portal", portalUrl.replace("secret=test_", "secret=live_")));
  await assert.rejects(createStripeBillingPortalSession(valid, "cus_Billing123", {
    subscriptionId: "sub_Billing123", returnUrl: "https://work.amohelix.com/staging-portal",
    idempotencyKey: "billing-test-live-link", cancellationMode: "at_period_end", fetcher: wrongModeUrl,
  }), /billing_session_create_failed/);
});

for (const mismatch of [false, true]) test(`verified-email recovery ${mismatch ? "omits unsafe trial-end link" : "sends both cancellation paths"} once`, async () => {
  const { db, sqlite } = database();
  const emailSecret = "cd".repeat(32);
  const codeSecret = "ef".repeat(32);
  const emailHmac = await hmacHex(emailSecret, signup.manager_email);
  const stored = await storeVerifiedCheckout(db, event, signup, 1_000, emailHmac);
  sqlite.prepare("UPDATE portal_deliveries SET state='delivered', reference_id=? WHERE message_id IN (?, (SELECT message_id FROM portal_deliveries WHERE parent_message_id=?))")
    .run(referenceId, stored.messageId, stored.messageId);
  const nowEpoch = 1_790_000_100;
  const challengeId = "4511e24a-e99a-4c70-93f4-c7b309842714";
  const code = "12345678";
  const codeHmac = await hmacHex(codeSecret, `${challengeId}|${emailHmac}|${code}`);
  sqlite.prepare(`INSERT INTO billing_recovery_challenges
    (challenge_id, manager_email_hmac, code_hmac, created_at_ms, expires_at_ms, attempts, consumed_at_ms)
    VALUES (?, ?, ?, ?, ?, 0, NULL)`).run(challengeId, emailHmac, codeHmac,
      nowEpoch * 1000 - 1_000, nowEpoch * 1000 + 60_000);
  const env = { SIGNUP_DB: db, STRIPE_SECRET_KEY: "sk_test_example",
    STRIPE_PRICE_ID_NEXUS_PRO: signup.stripe_price_id,
    STRIPE_BILLING_PORTAL_PERIOD_END_CONFIGURATION_ID: "bpc_NexusEnd123",
    STRIPE_BILLING_PORTAL_IMMEDIATE_CONFIGURATION_ID: "bpc_NexusNow123",
    SIGNUP_RECOVERY_EMAIL_HMAC_SECRET_HEX: emailSecret,
    SIGNUP_RECOVERY_CODE_HMAC_SECRET_HEX: codeSecret,
    SIGNUP_SITE_ORIGIN: "https://amohelix.com",
    RESEND_API_KEY: "re_test", PILOT_REQUEST_FROM: "AMO Helix <noreply@amohelix.com>" };
  const current = { id: signup.stripe_subscription_id, customer: signup.stripe_customer_id,
    status: "trialing", trial_end: signup.trial_end_epoch, cancel_at_period_end: false,
    cancel_at: null, pause_collection: null, items: { data: [{ quantity: signup.technician_count,
      current_period_end: signup.current_period_end_epoch,
      price: { id: signup.stripe_price_id, livemode: false, currency: "usd",
        recurring: { interval: "month", interval_count: 1 } } }] } };
  if (mismatch) current.items.data[0].current_period_end += 86_400;
  const sent = [];
  const configurations = [];
  const fetcher = async (url, init = {}) => {
    if (String(url).includes("/v1/subscriptions/")) return Response.json(current);
    if (String(url).endsWith("/v1/billing_portal/sessions")) {
      const configuration = new URLSearchParams(init.body).get("configuration");
      assert.equal(new URLSearchParams(init.body).get("flow_data[type]"), "subscription_cancel");
      assert.equal(new URLSearchParams(init.body).get("flow_data[subscription_cancel][subscription]"), signup.stripe_subscription_id);
      configurations.push(configuration);
      return Response.json(portalSession(configuration,
        "https://amohelix.com/billing-recovery.html?done=1",
        configuration === env.STRIPE_BILLING_PORTAL_PERIOD_END_CONFIGURATION_ID
          ? portalUrl : portalUrl.replace(/A/g, "B")));
    }
    if (String(url).endsWith("/emails")) {
      sent.push(JSON.parse(init.body));
      return Response.json({ id: "email_1" });
    }
    throw new Error("unexpected external call");
  };
  const request = () => new Request("https://amohelix.com/api/billing/recovery/verify", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ challenge_id: challengeId, code, email: signup.manager_email }),
  });
  const first = await verifyRecoveryCode({ request: request(), env, fetcher,
    now: () => nowEpoch * 1000 });
  assert.equal(first.status, 202, JSON.stringify({ response: await first.json(), configurations, sentCount: sent.length }));
  assert.deepEqual(configurations, mismatch
    ? [env.STRIPE_BILLING_PORTAL_IMMEDIATE_CONFIGURATION_ID]
    : [env.STRIPE_BILLING_PORTAL_PERIOD_END_CONFIGURATION_ID,
      env.STRIPE_BILLING_PORTAL_IMMEDIATE_CONFIGURATION_ID]);
  assert.equal(sent.length, 1);
  if (mismatch) {
    assert.doesNotMatch(sent[0].text, /Review cancellation at (?:period|trial) end:/);
    assert.match(sent[0].text, /To schedule cancellation at trial end, contact/);
  } else {
    assert.match(sent[0].text, /Review cancellation at trial end:/);
    assert.ok(sent[0].text.includes(portalUrl));
  }
  assert.match(sent[0].text, /Review immediate cancellation:/);
  assert.ok(sent[0].text.includes(portalUrl.replace(/A/g, "B")));
  assert.equal((await verifyRecoveryCode({ request: request(), env, fetcher,
    now: () => nowEpoch * 1000 })).status, 400);
  assert.equal(sent.length, 1);
});
