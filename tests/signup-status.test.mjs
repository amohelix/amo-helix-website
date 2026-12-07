import assert from "node:assert/strict";
import test from "node:test";
import { onRequestGet } from "../functions/api/signup-status.js";

const sessionId = "cs_test_abcdefgh";
const reference = `ref_${"a".repeat(48)}`;
const request = new Request(`https://amohelix.example/api/signup-status?session_id=${sessionId}`);
const env = row => ({
  STRIPE_SECRET_KEY: "sk_test_example",
  SIGNUP_SITE_ORIGIN: "https://amo-helix-trial-test.pages.dev",
  SIGNUP_WORK_PORTAL_URL: "https://work-trial.amohelix.com/",
  NEXUS_SELF_SERVE_DELIVERY_URL: "https://portal.example/v1/platform/self-serve/events",
  NEXUS_SELF_SERVE_STATUS_URL: "https://status.example/v1/platform/self-serve/signups",
  NEXUS_SELF_SERVE_HMAC_KEY_ID: "test-key",
  NEXUS_SELF_SERVE_HMAC_SECRET_HEX: "ab".repeat(32),
  SIGNUP_DB: { prepare: () => ({ bind: () => ({ first: async () => row }) }) },
});

test("status does not claim invitation before portal acceptance", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async url => {
    assert.match(String(url), /api\.stripe\.com/);
    return Response.json({ id: sessionId, mode: "subscription", status: "complete" });
  };
  try {
    const response = await onRequestGet({ request, env: env(null) });
    assert.deepEqual(await response.json(), { status: "processing" });
  } finally { globalThis.fetch = original; }
});

test("a temporary signup database failure asks the manager to retry status", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ id: sessionId, mode: "subscription", status: "complete" });
  try {
    const broken = env(null);
    broken.SIGNUP_DB.prepare = () => { throw new Error("database unavailable"); };
    const response = await onRequestGet({ request, env: broken });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { message: "Signup status is temporarily unavailable." });
  } finally { globalThis.fetch = original; }
});

test("rejected delivery gives support the exact opaque operator queue reference", async () => {
  const messageId = "4511e24a-e99a-4c70-93f4-c7b309842710";
  const original = globalThis.fetch;
  globalThis.fetch = async url => {
    assert.match(String(url), /api\.stripe\.com/);
    return Response.json({ id: sessionId, mode: "subscription", status: "complete" });
  };
  try {
    const response = await onRequestGet({ request, env: env({
      state: "rejected", reference_id: null, message_id: messageId,
      manager_email: "hidden@example.com",
    }) });
    assert.deepEqual(await response.json(), {
      status: "needs_attention", support_reference: `WEB-${messageId}`,
    });
  } finally { globalThis.fetch = original; }
});

test("status relays only the portal's coarse verified state", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("api.stripe.com")) return Response.json({ id: sessionId, mode: "subscription", status: "complete" });
    assert.equal(new URL(String(url)).origin, "https://status.example");
    assert.equal(new URL(String(url)).pathname, `/v1/platform/self-serve/signups/${reference}`);
    assert.equal(init.headers["idempotency-key"], undefined);
    assert.match(init.headers["x-nexus-signature"], /^v1=[a-f0-9]{64}$/);
    return Response.json({ schema_version: 1, reference_id: reference, support_reference: "SUP-123",
      status: "invitation_sent", plan: "nexus_core", trial_end_epoch: 1792592000,
      tenant_activation_status: "pending",
      manager_email: "hidden@example.com" });
  };
  try {
    const response = await onRequestGet({ request, env: env({ state: "delivered", reference_id: reference }) });
    assert.deepEqual(await response.json(), { status: "invitation_sent", support_reference: "SUP-123",
      plan: "nexus_core", trial_end_epoch: 1792592000 });
  } finally { globalThis.fetch = original; }
});

test("manager identity is not treated as workspace readiness without an activation state", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async url => {
    if (String(url).includes("api.stripe.com")) return Response.json({ id: sessionId, mode: "subscription", status: "complete" });
    return Response.json({ schema_version: 1, reference_id: reference, support_reference: "SUP-123",
      status: "manager_active", plan: "nexus_pro", trial_end_epoch: 1792592000 });
  };
  try {
    const response = await onRequestGet({ request, env: env({ state: "delivered", reference_id: reference }) });
    assert.deepEqual(await response.json(), { status: "processing" });
  } finally { globalThis.fetch = original; }
});

test("manager identity stays pending until tenant runtime activation is explicitly pending or active", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async url => {
    if (String(url).includes("api.stripe.com")) return Response.json({ id: sessionId, mode: "subscription", status: "complete" });
    return Response.json({ schema_version: 1, reference_id: reference, support_reference: "SUP-123",
      status: "manager_active", tenant_activation_status: "pending", plan: "nexus_pro",
      trial_end_epoch: 1792592000 });
  };
  try {
    const response = await onRequestGet({ request, env: env({ state: "delivered", reference_id: reference }) });
    assert.deepEqual(await response.json(), { status: "pending_activation", support_reference: "SUP-123",
      plan: "nexus_pro", trial_end_epoch: 1792592000 });
  } finally { globalThis.fetch = original; }
});

test("Work Portal continuation appears only after tenant runtime activation is explicit", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async url => {
    if (String(url).includes("api.stripe.com")) return Response.json({ id: sessionId, mode: "subscription", status: "complete" });
    return Response.json({ schema_version: 1, reference_id: reference, support_reference: "SUP-123",
      status: "manager_active", tenant_activation_status: "active", plan: "nexus_pro",
      trial_end_epoch: 1792592000 });
  };
  try {
    const response = await onRequestGet({ request, env: env({ state: "delivered", reference_id: reference }) });
    assert.deepEqual(await response.json(), { status: "manager_active", support_reference: "SUP-123",
      plan: "nexus_pro", trial_end_epoch: 1792592000,
      portal_url: "https://work-trial.amohelix.com/" });
  } finally { globalThis.fetch = original; }
});

test("protected trial preview can continue to the isolated Work Portal", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async url => String(url).includes("api.stripe.com")
    ? Response.json({ id: sessionId, mode: "subscription", status: "complete" })
    : Response.json({ schema_version: 1, reference_id: reference, support_reference: "SUP-123",
      status: "manager_active", tenant_activation_status: "active", plan: "nexus_core",
      trial_end_epoch: 1792592000 });
  try {
    const preview = env({ state: "delivered", reference_id: reference });
    preview.SIGNUP_SITE_ORIGIN = "https://trial-e2e.amo-helix-trial-test.pages.dev";
    const response = await onRequestGet({ request, env: preview });
    assert.equal((await response.json()).portal_url, "https://work-trial.amohelix.com/");
  } finally { globalThis.fetch = original; }
});

test("a trial cannot send a ready manager to the public Work Portal", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async url => String(url).includes("api.stripe.com")
    ? Response.json({ id: sessionId, mode: "subscription", status: "complete" })
    : Response.json({ schema_version: 1, reference_id: reference, support_reference: "SUP-123",
      status: "manager_active", tenant_activation_status: "active", plan: "nexus_pro",
      trial_end_epoch: 1792592000 });
  try {
    const trial = env({ state: "delivered", reference_id: reference });
    trial.SIGNUP_WORK_PORTAL_URL = "https://work.amohelix.com/";
    const response = await onRequestGet({ request, env: trial });
    assert.deepEqual(await response.json(), { status: "processing" });
  } finally { globalThis.fetch = original; }
});

test("unknown tenant activation values remain in processing", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async url => {
    if (String(url).includes("api.stripe.com")) return Response.json({ id: sessionId, mode: "subscription", status: "complete" });
    return Response.json({ schema_version: 1, reference_id: reference, support_reference: "SUP-123",
      status: "manager_active", tenant_activation_status: "ready", plan: "nexus_pro",
      trial_end_epoch: 1792592000 });
  };
  try {
    const response = await onRequestGet({ request, env: env({ state: "delivered", reference_id: reference }) });
    assert.deepEqual(await response.json(), { status: "processing" });
  } finally { globalThis.fetch = original; }
});

test("tenant activation needs_attention is surfaced as support-needed without workspace-ready copy", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async url => {
    if (String(url).includes("api.stripe.com")) return Response.json({ id: sessionId, mode: "subscription", status: "complete" });
    return Response.json({ schema_version: 1, reference_id: reference, support_reference: "SUP-123",
      status: "manager_active", tenant_activation_status: "needs_attention", plan: "nexus_pro",
      trial_end_epoch: 1792592000 });
  };
  try {
    const response = await onRequestGet({ request, env: env({ state: "delivered", reference_id: reference }) });
    assert.deepEqual(await response.json(), { status: "needs_attention", support_reference: "SUP-123",
      plan: "nexus_pro", trial_end_epoch: 1792592000 });
  } finally { globalThis.fetch = original; }
});

test("live Checkout Session references are accepted", async () => {
  const liveId = "cs_live_abcdefgh";
  const original = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ id: liveId, mode: "subscription", status: "complete" });
  try {
    const liveRequest = new Request(`https://amohelix.example/api/signup-status?session_id=${liveId}`);
    const response = await onRequestGet({ request: liveRequest, env: env(null) });
    assert.deepEqual(await response.json(), { status: "processing" });
  } finally { globalThis.fetch = original; }
});
