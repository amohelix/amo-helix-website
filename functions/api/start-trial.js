const DEFAULT_SITE_ORIGIN = "https://amohelix.com";
const STRIPE_API_VERSION = "2025-03-31.basil";
const PLANS = Object.freeze({
  nexus_core: "STRIPE_PRICE_ID_NEXUS_CORE",
  nexus_pro: "STRIPE_PRICE_ID_NEXUS_PRO",
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PRICE_ID = /^price_[A-Za-z0-9]+$/;
const TERMS_VERSION = /^[A-Za-z0-9._-]{1,80}$/;

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  },
});

const clean = (value, max) => typeof value === "string"
  ? value.normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max)
  : "";

export async function onRequestPost({ request, env }) {
  if (env.SELF_SERVE_SIGNUP_ENABLED !== "true") {
    return json({ message: "Online trial signup is not available yet." }, 503);
  }
  let siteOrigin;
  try {
    if (typeof env.SIGNUP_SITE_ORIGIN !== "string") throw new Error("missing_site_origin");
    const configuredOrigin = new URL(env.SIGNUP_SITE_ORIGIN);
    if (configuredOrigin.protocol !== "https:" || configuredOrigin.origin !== env.SIGNUP_SITE_ORIGIN
        || configuredOrigin.username || configuredOrigin.password || configuredOrigin.pathname !== "/"
        || configuredOrigin.search || configuredOrigin.hash) throw new Error("invalid_site_origin");
    siteOrigin = configuredOrigin.origin;
  } catch {
    return json({ message: "Trial checkout is being prepared. Please try again later." }, 503);
  }
  if (request.headers.get("origin") !== siteOrigin) return json({ message: "Signup request could not be verified." }, 403);
  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
    return json({ message: "Use the signup form to continue." }, 415);
  }

  const length = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(length) && length > 12_000) return json({ message: "Signup details are too large." }, 413);

  let input;
  try {
    const raw = await request.text();
    if (raw.length > 12_000) return json({ message: "Signup details are too large." }, 413);
    input = JSON.parse(raw);
  } catch {
    return json({ message: "Signup details could not be read." }, 400);
  }
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return json({ message: "Signup details could not be read." }, 400);
  }

  const plan = input.plan;
  const technicianCount = Number(input.technicians);
  const companyName = clean(input.company_name, 200);
  const managerName = clean(input.manager_name, 100);
  const managerEmail = clean(input.manager_email, 254).toLowerCase();
  const attemptId = input.signup_attempt_id;
  const termsAccepted = input.terms_accepted === true;
  const termsVersion = env.SIGNUP_TERMS_VERSION;

  if (!Object.hasOwn(PLANS, plan) || !Number.isSafeInteger(technicianCount) || technicianCount < 1 || technicianCount > 99
      || companyName.length < 2 || managerName.length < 1
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(managerEmail)
      || managerEmail.length > 254 || !UUID.test(attemptId || "") || !termsAccepted) {
    return json({ message: "Check your company, manager, plan, seat count, and billing authorization." }, 422);
  }
  if (typeof termsVersion !== "string" || !TERMS_VERSION.test(termsVersion)) {
    return json({ message: "Customer subscription terms are not configured yet." }, 503);
  }
  if (input.terms_version !== termsVersion) {
    return json({ message: "Subscription terms changed. Refresh this page and review them before continuing." }, 409);
  }

  const stripeSecret = env.STRIPE_SECRET_KEY;
  const priceId = env[PLANS[plan]];
  const liveKey = typeof stripeSecret === "string" && stripeSecret.startsWith("sk_live_");
  const testKey = typeof stripeSecret === "string"
    && (stripeSecret.startsWith("sk_test_") || stripeSecret.startsWith("rk_test_"));
  if (testKey && ["amohelix.com", "www.amohelix.com"].includes(new URL(siteOrigin).hostname.replace(/\.$/, ""))) {
    return json({ message: "Test checkout is available only in the trial preview." }, 503);
  }
  if (liveKey && siteOrigin !== DEFAULT_SITE_ORIGIN) {
    return json({ message: "Live checkout is available only on the public website." }, 503);
  }
  if ((!liveKey && !testKey)
      || typeof priceId !== "string" || !PRICE_ID.test(priceId)) {
    return json({ message: "Trial checkout is being prepared. Please try again later." }, 503);
  }
  if (input.quoted_price_id !== priceId
      || !Number.isSafeInteger(input.quoted_unit_amount)
      || input.quoted_unit_amount <= 0) {
    return json({ message: "Plan pricing changed. Refresh this page and review the current amount before continuing." }, 409);
  }

  let price;
  try {
    const priceResponse = await fetch(`https://api.stripe.com/v1/prices/${encodeURIComponent(priceId)}`, {
      headers: { authorization: `Bearer ${stripeSecret}`, "stripe-version": STRIPE_API_VERSION },
      redirect: "manual",
      signal: AbortSignal.timeout(8_000),
    });
    if (!priceResponse.ok) throw new Error("price_lookup_failed");
    price = await priceResponse.json();
  } catch {
    return json({ message: "Secure checkout is temporarily unavailable. Please retry." }, 502);
  }
  if (price.id !== priceId || price.active !== true || price.livemode !== liveKey || price.currency !== "usd"
      || price.recurring?.interval !== "month" || price.recurring?.interval_count !== 1) {
    return json({ message: "This plan is temporarily unavailable. Please contact AMO Helix." }, 503);
  }
  if (price.unit_amount !== input.quoted_unit_amount) {
    return json({ message: "Plan pricing changed. Refresh this page and review the current amount before continuing." }, 409);
  }

  const metadata = {
    signup_attempt_id: attemptId,
    company_name: companyName,
    manager_name: managerName,
    manager_email: managerEmail,
    plan,
    technician_count: String(technicianCount),
    terms_acceptance_version: termsVersion,
  };
  const params = new URLSearchParams();
  params.set("mode", "subscription");
  params.set("payment_method_collection", "always");
  params.set("client_reference_id", attemptId);
  params.set("customer_email", managerEmail);
  params.set("line_items[0][price]", priceId);
  params.set("line_items[0][quantity]", String(technicianCount));
  params.set("subscription_data[trial_period_days]", "30");
  params.set("success_url", `${siteOrigin}/started?session_id={CHECKOUT_SESSION_ID}`);
  params.set("cancel_url", `${siteOrigin}/start?plan=${encodeURIComponent(plan)}&checkout=cancelled`);
  for (const [key, value] of Object.entries(metadata)) {
    params.set(`metadata[${key}]`, value);
    params.set(`subscription_data[metadata][${key}]`, value);
  }

  let response;
  try {
    response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${stripeSecret}`,
        "stripe-version": STRIPE_API_VERSION,
        "content-type": "application/x-www-form-urlencoded",
        "idempotency-key": `amo-signup-${attemptId}`,
      },
      body: params,
      redirect: "manual",
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    return json({ message: "Secure checkout is temporarily unavailable. Please retry." }, 502);
  }

  const checkout = await response.json().catch(() => ({}));
  if (!response.ok || typeof checkout.url !== "string"
      || !checkout.url.startsWith("https://checkout.stripe.com/")) {
    return json({ message: "Secure checkout could not be prepared. Please retry." }, 502);
  }
  return json({ checkout_url: checkout.url });
}

export async function onRequest(context) {
  if (context.request.method !== "POST") return json({ message: "Method not allowed." }, 405);
  return onRequestPost(context);
}
