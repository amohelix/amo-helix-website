import { signedHeaders } from "../lib/self-serve-delivery.js";

const SESSION = /^cs_(?:test_|live_)?[A-Za-z0-9]{8,200}$/;
const REFERENCE = /^ref_[a-f0-9]{48}$/;
const MESSAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PORTAL_STATUS = new Set(["accepted", "organization_pending", "invitation_pending",
  "invitation_sent", "manager_active", "needs_attention"]);
const STATUS_PATH = "/v1/platform/self-serve/signups";
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" },
});

function verifiedPortalUrl(env) {
  const key = env.STRIPE_SECRET_KEY;
  const test = typeof key === "string" && (key.startsWith("sk_test_") || key.startsWith("rk_test_"));
  const live = typeof key === "string" && key.startsWith("sk_live_");
  if (test && ["https://amo-helix-trial-test.pages.dev",
    "https://trial-e2e.amo-helix-trial-test.pages.dev"].includes(env.SIGNUP_SITE_ORIGIN)
      && env.SIGNUP_WORK_PORTAL_URL === "https://work-trial.amohelix.com/") {
    return env.SIGNUP_WORK_PORTAL_URL;
  }
  if (live && env.SIGNUP_SITE_ORIGIN === "https://amohelix.com"
      && env.SIGNUP_WORK_PORTAL_URL === "https://work.amohelix.com/") {
    return env.SIGNUP_WORK_PORTAL_URL;
  }
  return null;
}

function statusServiceConfig(env) {
  const url = new URL(env.NEXUS_SELF_SERVE_STATUS_URL);
  const keyId = env.NEXUS_SELF_SERVE_HMAC_KEY_ID;
  const secretHex = env.NEXUS_SELF_SERVE_HMAC_SECRET_HEX;
  if (url.protocol !== "https:" || url.pathname !== STATUS_PATH || url.search || url.hash
      || url.username || url.password || typeof keyId !== "string" || !/^[A-Za-z0-9_.-]{1,64}$/.test(keyId)
      || typeof secretHex !== "string" || !/^[a-f0-9]{64,}$/.test(secretHex) || secretHex.length % 2) {
    throw new Error("invalid status service configuration");
  }
  return { url: url.toString(), keyId, secretHex };
}

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const sessionId = url.searchParams.get("session_id");
  if (url.searchParams.size !== 1 || !SESSION.test(sessionId || "")) {
    return json({ message: "Invalid checkout reference." }, 400);
  }
  if (!env.SIGNUP_DB || typeof env.SIGNUP_DB.prepare !== "function"
      || typeof env.STRIPE_SECRET_KEY !== "string") {
    return json({ message: "Signup status is temporarily unavailable." }, 503);
  }
  let checkout;
  try {
    const response = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
      headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "stripe-version": "2025-03-31.basil" },
      redirect: "manual", signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return json({ message: "Checkout reference was not found." }, response.status === 404 ? 404 : 503);
    checkout = await response.json();
  } catch { return json({ message: "Signup status is temporarily unavailable." }, 503); }
  if (checkout?.id !== sessionId || checkout.mode !== "subscription" || checkout.status !== "complete") {
    return json({ status: "checkout_pending" });
  }
  let row;
  try {
    row = await env.SIGNUP_DB.prepare(`SELECT state, reference_id, message_id FROM portal_deliveries
      WHERE kind='signup.checkout_verified' AND checkout_session_id=?`).bind(sessionId).first();
  } catch {
    return json({ message: "Signup status is temporarily unavailable." }, 503);
  }
  if (!row) return json({ status: "processing" });
  if (row.state === "rejected") return json({ status: "needs_attention",
    ...(MESSAGE_ID.test(row.message_id || "") ? { support_reference: `WEB-${row.message_id.toLowerCase()}` } : {}) });
  if (row.state !== "delivered" || !REFERENCE.test(row.reference_id || "")) {
    return json({ status: "processing" });
  }
  try {
    const config = statusServiceConfig(env);
    const path = `/v1/platform/self-serve/signups/${row.reference_id}`;
    const portalUrl = new URL(`${config.url}/${row.reference_id}`);
    const response = await fetch(portalUrl, {
      headers: await signedHeaders("", null, config, Math.floor(Date.now() / 1000), "GET", path),
      redirect: "manual", signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) throw new Error("status_lookup_failed");
    const status = await response.json();
    if (status?.schema_version !== 1 || status.reference_id !== row.reference_id
        || !PORTAL_STATUS.has(status.status)
        || typeof status.support_reference !== "string"
        || !["nexus_core", "nexus_pro"].includes(status.plan)
        || !Number.isSafeInteger(status.trial_end_epoch)) throw new Error("invalid_status");
    const tenantActivation = status.tenant_activation_status;
    if (!["pending", "active", "needs_attention"].includes(tenantActivation)) throw new Error("invalid_activation_status");
    const customerStatus = status.status === "needs_attention" || tenantActivation === "needs_attention" ? "needs_attention"
      : status.status === "invitation_sent" ? "invitation_sent"
        : status.status === "manager_active" && tenantActivation === "active" ? "manager_active"
          : "pending_activation";
    const readyPortalUrl = customerStatus === "manager_active" ? verifiedPortalUrl(env) : null;
    if (customerStatus === "manager_active" && readyPortalUrl === null) return json({ status: "processing" });
    return json({ status: customerStatus, support_reference: status.support_reference,
      plan: status.plan, trial_end_epoch: status.trial_end_epoch,
      ...(readyPortalUrl ? { portal_url: readyPortalUrl } : {}) });
  } catch { return json({ status: "processing" }); }
}

export async function onRequest(context) {
  if (context.request.method !== "GET") return json({ message: "Method not allowed." }, 405);
  return onRequestGet(context);
}
