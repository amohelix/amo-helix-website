import assert from "node:assert/strict";
import test from "node:test";
import { onRequestGet } from "../functions/api/plans.js";

test("plan prices remain hidden while the public trial is closed", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error("fetch should not run"); };
  try {
    const response = await onRequestGet({ env: { STRIPE_SECRET_KEY: "sk_test_example" } });
    assert.equal(response.status, 503);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = original; }
});

test("enabled sandbox prices are read from Stripe and labeled sandbox", async () => {
  const original = globalThis.fetch;
  const env = { SELF_SERVE_SIGNUP_ENABLED: "true", SIGNUP_SITE_ORIGIN: "https://preview.amohelix.example", STRIPE_SECRET_KEY: "sk_test_example",
    STRIPE_PRICE_ID_NEXUS_CORE: "price_Core123", STRIPE_PRICE_ID_NEXUS_PRO: "price_Pro123", SIGNUP_TERMS_VERSION: "terms-v1" };
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), version: init.headers["stripe-version"] });
    const id = new URL(String(url)).pathname.split("/").at(-1);
    return Response.json({ id, active: true, livemode: false, currency: "usd", unit_amount: 2900,
      recurring: { interval: "month", interval_count: 1 } });
  };
  try {
    const response = await onRequestGet({ env });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.plans.nexus_core.mode, "sandbox");
    assert.equal(body.plans.nexus_core.unit_amount, 2900);
    assert.equal(body.plans.nexus_core.price_id, "price_Core123");
    assert.equal(body.terms_version, "terms-v1");
    assert.equal(calls.length, 2);
    assert.ok(calls.every(call => call.version === "2025-03-31.basil"));
  } finally { globalThis.fetch = original; }
});

test("public origin aliases cannot expose sandbox prices", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error("fetch should not run"); };
  try {
    for (const origin of ["https://amohelix.com", "https://www.amohelix.com", "https://amohelix.com."]) {
      const response = await onRequestGet({ env: {
        SELF_SERVE_SIGNUP_ENABLED: "true", SIGNUP_SITE_ORIGIN: origin,
        STRIPE_SECRET_KEY: "sk_test_example",
        STRIPE_PRICE_ID_NEXUS_CORE: "price_Core123", STRIPE_PRICE_ID_NEXUS_PRO: "price_Pro123",
      } });
      assert.equal(response.status, 503);
    }
    assert.equal(calls, 0);
  } finally { globalThis.fetch = original; }
});

test("preview origin cannot expose live prices", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error("fetch should not run"); };
  try {
    const response = await onRequestGet({ env: {
      SELF_SERVE_SIGNUP_ENABLED: "true", SIGNUP_SITE_ORIGIN: "https://preview.amohelix.example",
      STRIPE_SECRET_KEY: "sk_live_example",
      STRIPE_PRICE_ID_NEXUS_CORE: "price_Core123", STRIPE_PRICE_ID_NEXUS_PRO: "price_Pro123",
    } });
    assert.equal(response.status, 503);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = original; }
});

test("public origin can expose verified live prices", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async url => {
    const id = new URL(String(url)).pathname.split("/").at(-1);
    return Response.json({ id, active: true, livemode: true, currency: "usd", unit_amount: 3900,
      recurring: { interval: "month", interval_count: 1 } });
  };
  try {
    const response = await onRequestGet({ env: {
      SELF_SERVE_SIGNUP_ENABLED: "true", SIGNUP_SITE_ORIGIN: "https://amohelix.com",
      STRIPE_SECRET_KEY: "sk_live_example",
      STRIPE_PRICE_ID_NEXUS_CORE: "price_Core123", STRIPE_PRICE_ID_NEXUS_PRO: "price_Pro123",
      SIGNUP_TERMS_VERSION: "terms-v1",
    } });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).plans.nexus_core.mode, "live");
  } finally { globalThis.fetch = original; }
});
