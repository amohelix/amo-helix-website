const STRIPE_API_VERSION = "2025-03-31.basil";
const PORTAL_URL = /^https:\/\/billing\.stripe\.com\/p\/session\?secret=(?:test|live)_[A-Za-z0-9_-]{20,1024}$/;

export async function createStripeBillingPortalSession(env, customerId, {
  subscriptionId, returnUrl, idempotencyKey, cancellationMode, fetcher = fetch,
}) {
  const configuration = cancellationMode === "at_period_end"
    ? env.STRIPE_BILLING_PORTAL_PERIOD_END_CONFIGURATION_ID
    : cancellationMode === "immediately"
      ? env.STRIPE_BILLING_PORTAL_IMMEDIATE_CONFIGURATION_ID : null;
  if (typeof env.STRIPE_SECRET_KEY !== "string" || !/^(?:sk_(?:test|live)|rk_test)_/.test(env.STRIPE_SECRET_KEY)
      || typeof env.STRIPE_BILLING_PORTAL_PERIOD_END_CONFIGURATION_ID !== "string"
      || !/^bpc_[A-Za-z0-9]+$/.test(env.STRIPE_BILLING_PORTAL_PERIOD_END_CONFIGURATION_ID)
      || typeof env.STRIPE_BILLING_PORTAL_IMMEDIATE_CONFIGURATION_ID !== "string"
      || !/^bpc_[A-Za-z0-9]+$/.test(env.STRIPE_BILLING_PORTAL_IMMEDIATE_CONFIGURATION_ID)
      || typeof configuration !== "string"
      || env.STRIPE_BILLING_PORTAL_PERIOD_END_CONFIGURATION_ID === env.STRIPE_BILLING_PORTAL_IMMEDIATE_CONFIGURATION_ID
      || typeof customerId !== "string" || !/^cus_[A-Za-z0-9]+$/.test(customerId)
      || typeof subscriptionId !== "string" || !/^sub_[A-Za-z0-9]+$/.test(subscriptionId)
      || typeof returnUrl !== "string" || !returnUrl.startsWith("https://")
      || typeof idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{1,255}$/.test(idempotencyKey)) {
    throw new Error("billing_session_configuration_invalid");
  }
  const params = new URLSearchParams({ customer: customerId, return_url: returnUrl,
    configuration, "flow_data[type]": "subscription_cancel",
    "flow_data[subscription_cancel][subscription]": subscriptionId });
  const response = await fetcher("https://api.stripe.com/v1/billing_portal/sessions", {
    method: "POST",
    headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "stripe-version": STRIPE_API_VERSION,
      "content-type": "application/x-www-form-urlencoded", "idempotency-key": idempotencyKey },
    body: params, redirect: "manual", signal: AbortSignal.timeout(10_000),
  });
  const session = await response.json().catch(() => ({}));
  if (!response.ok || session.object !== "billing_portal.session"
      || session.configuration !== configuration || session.customer !== customerId
      || session.return_url !== returnUrl || session.livemode !== env.STRIPE_SECRET_KEY.startsWith("sk_live_")
      || session.flow?.type !== "subscription_cancel"
      || typeof session.url !== "string" || !PORTAL_URL.test(session.url)
      || !session.url.startsWith(`https://billing.stripe.com/p/session?secret=${env.STRIPE_SECRET_KEY.startsWith("sk_live_") ? "live" : "test"}_`)) {
    throw new Error("billing_session_create_failed");
  }
  return { url: session.url, expires_at_epoch: Number.isSafeInteger(session.expires_at) ? session.expires_at : null };
}

export async function sendTransactionalEmail(env, { to, subject, text }, fetcher = fetch) {
  if (typeof env.RESEND_API_KEY !== "string" || !env.RESEND_API_KEY.startsWith("re_")
      || typeof env.PILOT_REQUEST_FROM !== "string" || !env.PILOT_REQUEST_FROM.includes("<")) {
    throw new Error("email_delivery_not_configured");
  }
  const response = await fetcher("https://api.resend.com/emails", {
    method: "POST", headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ from: env.PILOT_REQUEST_FROM, to: [to], subject, text }),
    redirect: "manual", signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error("email_delivery_failed");
}
