import assert from "node:assert/strict";
import test from "node:test";
import { onRequestPost } from "../functions/api/start-trial.js";

test("trial checkout stays closed unless signup is explicitly enabled", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error("fetch should not run"); };
  try {
    const request = new Request("https://amohelix.example/api/start-trial", { method: "POST" });
    const response = await onRequestPost({ request, env: { STRIPE_SECRET_KEY: "sk_test_example" } });
    assert.equal(response.status, 503);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = original; }
});

test("enabled checkout requires an explicit site origin", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error("fetch should not run"); };
  try {
    const request = new Request("https://amohelix.com/api/start-trial", { method: "POST" });
    const response = await onRequestPost({ request, env: {
      SELF_SERVE_SIGNUP_ENABLED: "true", STRIPE_SECRET_KEY: "sk_live_example",
    } });
    assert.equal(response.status, 503);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = original; }
});

test("trial checkout explicitly collects a payment method and adds no onboarding fee", async () => {
  const original = globalThis.fetch;
  const env = { SELF_SERVE_SIGNUP_ENABLED: "true", SIGNUP_SITE_ORIGIN: "https://amohelix.example", STRIPE_SECRET_KEY: "sk_test_example",
    STRIPE_PRICE_ID_NEXUS_CORE: "price_Test123", SIGNUP_TERMS_VERSION: "terms-v1" };
  let checkoutParams;
  globalThis.fetch = async (_url, init) => {
    if (init?.method === "POST") {
      checkoutParams = new URLSearchParams(init.body);
      return Response.json({ url: "https://checkout.stripe.com/test-session" });
    }
    return Response.json({ id: "price_Test123", active: true, livemode: false,
      currency: "usd", unit_amount: 2900, recurring: { interval: "month", interval_count: 1 } });
  };
  try {
    const request = new Request("https://amohelix.example/api/start-trial", {
      method: "POST", headers: { origin: "https://amohelix.example", "content-type": "application/json" },
      body: JSON.stringify({ plan: "nexus_core", technicians: 2, company_name: "Example Company",
        manager_name: "Taylor Example", manager_email: "taylor@example.com",
        signup_attempt_id: "4511e24a-e99a-4c70-93f4-c7b309842711", terms_accepted: true, terms_version: "terms-v1",
        quoted_price_id: "price_Test123", quoted_unit_amount: 2900 }),
    });
    const response = await onRequestPost({ request, env });
    assert.equal(response.status, 200);
    assert.equal(checkoutParams.get("payment_method_collection"), "always");
    assert.equal(checkoutParams.get("subscription_data[trial_period_days]"), "30");
    assert.equal(checkoutParams.get("line_items[0][quantity]"), "2");
    assert.equal(checkoutParams.getAll("line_items[0][price]").length, 1);
  } finally { globalThis.fetch = original; }
});

test("checkout rejects a stale terms version before calling Stripe", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error("Stripe should not run"); };
  try {
    const origin = "https://preview.amohelix.example";
    const request = new Request(`${origin}/api/start-trial`, {
      method: "POST", headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ plan: "nexus_core", technicians: 1, company_name: "Example Company",
        manager_name: "Taylor Example", manager_email: "taylor@example.com",
        signup_attempt_id: "4511e24a-e99a-4c70-93f4-c7b309842711",
        terms_accepted: true, terms_version: "old-terms" }),
    });
    const response = await onRequestPost({ request, env: {
      SELF_SERVE_SIGNUP_ENABLED: "true", SIGNUP_SITE_ORIGIN: origin,
      STRIPE_SECRET_KEY: "sk_test_example", STRIPE_PRICE_ID_NEXUS_CORE: "price_Test123",
      SIGNUP_TERMS_VERSION: "terms-v1",
    } });
    assert.equal(response.status, 409);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = original; }
});

test("checkout refuses a changed Price ID or amount before creating a subscription", async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method || "GET" });
    return Response.json({ id: "price_Current123", active: true, livemode: false,
      currency: "usd", unit_amount: 3900,
      recurring: { interval: "month", interval_count: 1 } });
  };
  try {
    const origin = "https://preview.amohelix.example";
    const env = { SELF_SERVE_SIGNUP_ENABLED: "true", SIGNUP_SITE_ORIGIN: origin,
      STRIPE_SECRET_KEY: "sk_test_example", STRIPE_PRICE_ID_NEXUS_CORE: "price_Current123",
      SIGNUP_TERMS_VERSION: "terms-v1" };
    for (const [priceId, amount, expectedLookups] of [
      ["price_Old123", 2900, 0], ["price_Current123", 2900, 1],
    ]) {
      const request = new Request(`${origin}/api/start-trial`, {
        method: "POST", headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ plan: "nexus_core", technicians: 1, company_name: "Example Company",
          manager_name: "Taylor Example", manager_email: "taylor@example.com",
          signup_attempt_id: "4511e24a-e99a-4c70-93f4-c7b309842711",
          terms_accepted: true, terms_version: "terms-v1",
          quoted_price_id: priceId, quoted_unit_amount: amount }),
      });
      const response = await onRequestPost({ request, env });
      assert.equal(response.status, 409);
      assert.equal(calls.length, expectedLookups);
      assert.ok(calls.every(call => call.method === "GET"));
    }
  } finally { globalThis.fetch = original; }
});

test("public origin aliases cannot create a sandbox checkout", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error("fetch should not run"); };
  try {
    for (const origin of ["https://amohelix.com", "https://www.amohelix.com", "https://amohelix.com."]) {
      const request = new Request(`${origin}/api/start-trial`, {
        method: "POST", headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ plan: "nexus_core", technicians: 1, company_name: "Example Company",
          manager_name: "Taylor Example", manager_email: "taylor@example.com",
          signup_attempt_id: "4511e24a-e99a-4c70-93f4-c7b309842711", terms_accepted: true, terms_version: "terms-v1" }),
      });
      const response = await onRequestPost({ request, env: {
        SELF_SERVE_SIGNUP_ENABLED: "true", SIGNUP_SITE_ORIGIN: origin,
        STRIPE_SECRET_KEY: "sk_test_example", STRIPE_PRICE_ID_NEXUS_CORE: "price_Test123",
        SIGNUP_TERMS_VERSION: "terms-v1",
      } });
      assert.equal(response.status, 503);
    }
    assert.equal(calls, 0);
  } finally { globalThis.fetch = original; }
});

test("preview origin cannot create a live checkout", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error("fetch should not run"); };
  try {
    const origin = "https://preview.amohelix.example";
    const request = new Request(`${origin}/api/start-trial`, {
      method: "POST", headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ plan: "nexus_core", technicians: 1, company_name: "Example Company",
        manager_name: "Taylor Example", manager_email: "taylor@example.com",
        signup_attempt_id: "4511e24a-e99a-4c70-93f4-c7b309842711", terms_accepted: true, terms_version: "terms-v1" }),
    });
    const response = await onRequestPost({ request, env: {
      SELF_SERVE_SIGNUP_ENABLED: "true", SIGNUP_SITE_ORIGIN: origin,
      STRIPE_SECRET_KEY: "sk_live_example", STRIPE_PRICE_ID_NEXUS_CORE: "price_Test123",
      SIGNUP_TERMS_VERSION: "terms-v1",
    } });
    assert.equal(response.status, 503);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = original; }
});

test("public origin can create a verified live trial checkout", async () => {
  const original = globalThis.fetch;
  let checkoutParams;
  globalThis.fetch = async (_url, init) => {
    if (init?.method === "POST") {
      checkoutParams = new URLSearchParams(init.body);
      return Response.json({ url: "https://checkout.stripe.com/live-session" });
    }
    return Response.json({ id: "price_Live123", active: true, livemode: true,
      currency: "usd", unit_amount: 3900, recurring: { interval: "month", interval_count: 1 } });
  };
  try {
    const origin = "https://amohelix.com";
    const request = new Request(`${origin}/api/start-trial`, {
      method: "POST", headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ plan: "nexus_core", technicians: 1, company_name: "Example Company",
        manager_name: "Taylor Example", manager_email: "taylor@example.com",
        signup_attempt_id: "4511e24a-e99a-4c70-93f4-c7b309842711", terms_accepted: true, terms_version: "terms-v1",
        quoted_price_id: "price_Live123", quoted_unit_amount: 3900 }),
    });
    const response = await onRequestPost({ request, env: {
      SELF_SERVE_SIGNUP_ENABLED: "true", SIGNUP_SITE_ORIGIN: origin,
      STRIPE_SECRET_KEY: "sk_live_example", STRIPE_PRICE_ID_NEXUS_CORE: "price_Live123",
      SIGNUP_TERMS_VERSION: "terms-v1",
    } });
    assert.equal(response.status, 200);
    assert.equal(checkoutParams.get("subscription_data[trial_period_days]"), "30");
  } finally { globalThis.fetch = original; }
});
