const PLANS = Object.freeze({
  nexus_core: "STRIPE_PRICE_ID_NEXUS_CORE",
  nexus_pro: "STRIPE_PRICE_ID_NEXUS_PRO",
});
const PRICE_ID = /^price_[A-Za-z0-9]+$/;
const TERMS_VERSION = /^[A-Za-z0-9._-]{1,80}$/;
const STRIPE_API_VERSION = "2025-03-31.basil";

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  },
});

async function getPrice(env, priceId) {
  const response = await fetch(`https://api.stripe.com/v1/prices/${encodeURIComponent(priceId)}`, {
    headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "stripe-version": STRIPE_API_VERSION },
    redirect: "manual",
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error("stripe_price_unavailable");
  return response.json();
}

export async function onRequestGet({ env }) {
  if (env.SELF_SERVE_SIGNUP_ENABLED !== "true") {
    return json({ message: "Online trial signup is not available yet." }, 503);
  }
  const stripeSecret = env.STRIPE_SECRET_KEY;
  const liveKey = typeof stripeSecret === "string" && stripeSecret.startsWith("sk_live_");
  const testKey = typeof stripeSecret === "string"
    && (stripeSecret.startsWith("sk_test_") || stripeSecret.startsWith("rk_test_"));
  if (testKey) {
    try {
      const siteOrigin = new URL(env.SIGNUP_SITE_ORIGIN);
      if (siteOrigin.protocol !== "https:" || siteOrigin.origin !== env.SIGNUP_SITE_ORIGIN
          || ["amohelix.com", "www.amohelix.com"].includes(siteOrigin.hostname.replace(/\.$/, ""))) {
        throw new Error("test_origin_required");
      }
    } catch {
      return json({ message: "Test pricing is available only in the trial preview." }, 503);
    }
  }
  if (liveKey && env.SIGNUP_SITE_ORIGIN !== "https://amohelix.com") {
    return json({ message: "Live pricing is available only on the public website." }, 503);
  }
  if ((!liveKey && !testKey) || !env[PLANS.nexus_core] || !env[PLANS.nexus_pro]
      || typeof env.SIGNUP_TERMS_VERSION !== "string"
      || !TERMS_VERSION.test(env.SIGNUP_TERMS_VERSION)) {
    console.error("trial_plans_config_unavailable", {
      key_type_valid: liveKey || testKey,
      core_price_configured: Boolean(env[PLANS.nexus_core]),
      pro_price_configured: Boolean(env[PLANS.nexus_pro]),
      terms_valid: typeof env.SIGNUP_TERMS_VERSION === "string"
        && TERMS_VERSION.test(env.SIGNUP_TERMS_VERSION),
    });
    return json({ message: "Current plan pricing is unavailable." }, 503);
  }

  try {
    const records = await Promise.all(Object.entries(PLANS).map(async ([plan, variable]) => {
      const priceId = env[variable];
      if (typeof priceId !== "string" || !PRICE_ID.test(priceId)) throw new Error("price_id_unavailable");
      const price = await getPrice(env, priceId);
      if (price.id !== priceId || price.active !== true || price.livemode !== liveKey
          || price.currency !== "usd" || !Number.isSafeInteger(price.unit_amount) || price.unit_amount <= 0
          || price.recurring?.interval !== "month" || price.recurring?.interval_count !== 1) {
        throw new Error("price_not_monthly_or_environment_mismatch");
      }
      return [plan, {
        price_id: priceId,
        unit_amount: price.unit_amount,
        currency: price.currency,
        interval: price.recurring.interval,
        interval_count: price.recurring.interval_count,
        mode: price.livemode ? "live" : "sandbox",
      }];
    }));
    return json({ plans: Object.fromEntries(records), terms_version: env.SIGNUP_TERMS_VERSION });
  } catch (error) {
    console.error("trial_plans_lookup_unavailable", error instanceof Error ? error.message : "unknown_error");
    return json({ message: "Current plan pricing is unavailable." }, 503);
  }
}

export async function onRequest({ request, env }) {
  if (request.method !== "GET") return json({ message: "Method not allowed." }, 405);
  return onRequestGet({ env });
}
