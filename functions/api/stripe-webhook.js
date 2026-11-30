import { deliverOne, drainDue, storeVerifiedCheckout } from "../lib/self-serve-delivery.js";

const PLANS = Object.freeze({
  nexus_core: "STRIPE_PRICE_ID_NEXUS_CORE",
  nexus_pro: "STRIPE_PRICE_ID_NEXUS_PRO",
});
const STRIPE_API_VERSION = "2025-03-31.basil";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STRIPE_ID = /^(?:evt|cs|cus|sub|price)_[A-Za-z0-9]+$/;
const TERMS_VERSION = /^[A-Za-z0-9._-]{1,80}$/;
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});

function hex(bytes) {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(left, right) {
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return mismatch === 0;
}

async function verifiedEvent(request, secret) {
  const raw = await request.text();
  if (raw.length > 1_000_000) return null;
  const signature = request.headers.get("stripe-signature") || "";
  const values = signature.split(",").map((part) => part.split("=", 2));
  const timestamp = values.find(([key]) => key === "t")?.[1];
  const signatures = values.filter(([key]) => key === "v1").map(([, value]) => value);
  if (!timestamp || !/^\d{1,12}$/.test(timestamp) || !signatures.length
      || Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) return null;

  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const digest = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${raw}`)));
  if (!signatures.some((candidate) => /^[a-f0-9]{64}$/i.test(candidate) && constantTimeEqual(candidate.toLowerCase(), digest))) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

async function stripeSubscription(env, subscriptionId) {
  const url = new URL(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(subscriptionId)}`);
  url.searchParams.append("expand[]", "items.data.price");
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "stripe-version": STRIPE_API_VERSION },
    redirect: "error",
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error("subscription_lookup_failed");
  return response.json();
}

export function normalizedSignup(session, subscription, env) {
  const metadata = session.metadata;
  if (typeof metadata !== "object" || metadata === null) return null;
  const plan = metadata.plan;
  const expectedPlan = PLANS[plan];
  const quantity = Number(metadata.technician_count);
  const managerEmail = typeof metadata.manager_email === "string" ? metadata.manager_email.toLowerCase() : "";
  const itemList = subscription.items?.data;
  const item = Array.isArray(itemList) && itemList.length === 1 ? itemList[0] : null;
  const price = typeof item?.price === "object" && item.price !== null ? item.price : null;
  const priceId = price?.id;
  const periodEnd = item?.current_period_end;
  const pause = subscription.pause_collection;
  const pauseCollection = pause === null ? null : pause && typeof pause === "object"
    && ["keep_as_draft", "mark_uncollectible", "void"].includes(pause.behavior)
    && (pause.resumes_at === null || Number.isSafeInteger(pause.resumes_at))
    ? { behavior: pause.behavior, resumes_at_epoch: pause.resumes_at } : undefined;
  const cancelAt = subscription.cancel_at_period_end === true ? periodEnd : subscription.cancel_at;
  const customerId = typeof session.customer === "object" && session.customer !== null ? session.customer.id : session.customer;
  const subscriptionId = typeof session.subscription === "object" && session.subscription !== null ? session.subscription.id : session.subscription;
  if (!Object.hasOwn(PLANS, plan) || typeof metadata.signup_attempt_id !== "string" || !UUID.test(metadata.signup_attempt_id)
      || session.client_reference_id !== metadata.signup_attempt_id
      || typeof metadata.company_name !== "string" || metadata.company_name.length < 2 || metadata.company_name.length > 200
      || typeof metadata.manager_name !== "string" || metadata.manager_name.length < 1 || metadata.manager_name.length > 100
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(managerEmail) || managerEmail.length > 254
      || typeof metadata.terms_acceptance_version !== "string" || !TERMS_VERSION.test(metadata.terms_acceptance_version)
      || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 99
      || typeof customerId !== "string" || !STRIPE_ID.test(customerId)
      || typeof subscriptionId !== "string" || !STRIPE_ID.test(subscriptionId)
      || typeof priceId !== "string" || priceId !== env[expectedPlan]
      || price.active !== true || price.livemode !== env.STRIPE_SECRET_KEY.startsWith("sk_live_") || price.currency !== "usd"
      || price.recurring?.interval !== "month" || price.recurring?.interval_count !== 1
      || item.quantity !== quantity
      || !Number.isSafeInteger(periodEnd) || periodEnd <= 0
      || typeof subscription.cancel_at_period_end !== "boolean"
      || cancelAt !== null && (!Number.isSafeInteger(cancelAt) || cancelAt <= 0)
      || pauseCollection === undefined
      || subscription.customer !== customerId
      || subscription.status !== "trialing"
      || !Number.isSafeInteger(subscription.trial_start) || !Number.isSafeInteger(subscription.trial_end)
      || periodEnd < subscription.trial_end
      || Math.abs((subscription.trial_end - subscription.trial_start) - 30 * 24 * 60 * 60) > 300) return null;
  return Object.freeze({
    signup_attempt_id: metadata.signup_attempt_id,
    company_name: metadata.company_name,
    manager_name: metadata.manager_name,
    manager_email: managerEmail,
    plan,
    technician_count: quantity,
    terms_acceptance_version: metadata.terms_acceptance_version,
    stripe_checkout_session_id: session.id,
    stripe_customer_id: customerId,
    stripe_subscription_id: subscriptionId,
    stripe_price_id: priceId,
    subscription_status: subscription.status,
    trial_start_epoch: subscription.trial_start,
    trial_end_epoch: subscription.trial_end,
    current_period_end_epoch: periodEnd,
    cancel_at_period_end: subscription.cancel_at_period_end,
    cancel_at_epoch: cancelAt,
    pause_collection: pauseCollection,
  });
}

export async function onRequestPost({ request, env, waitUntil }) {
  if (typeof env.STRIPE_WEBHOOK_SECRET !== "string" || typeof env.STRIPE_SECRET_KEY !== "string") {
    return json({ message: "Webhook configuration unavailable." }, 503);
  }
  const event = await verifiedEvent(request, env.STRIPE_WEBHOOK_SECRET);
  if (event === null) {
    return json({ message: "Invalid Stripe signature." }, 400);
  }
  if (typeof event.id !== "string" || !STRIPE_ID.test(event.id) || typeof event.type !== "string") {
    return json({ message: "Stripe event could not be processed." }, 503);
  }
  if (event.type !== "checkout.session.completed") return json({ received: true });

  const session = event.data?.object;
  if (session?.object !== "checkout.session" || session.mode !== "subscription" || session.status !== "complete") {
    return json({ message: "Completed checkout details could not be verified." }, 503);
  }
  if (typeof session.id !== "string" || !STRIPE_ID.test(session.id)
      || typeof session.subscription !== "string" && typeof session.subscription?.id !== "string") {
    return json({ message: "Completed checkout is missing subscription details." }, 503);
  }
  const selectedPlan = PLANS[session.metadata?.plan];
  if (!selectedPlan || typeof env[selectedPlan] !== "string"
      || !env.SIGNUP_DB || typeof env.SIGNUP_DB.batch !== "function") {
    return json({ message: "Trial delivery is not configured." }, 503);
  }

  let subscription;
  try {
    const subscriptionId = typeof session.subscription === "string" ? session.subscription : session.subscription.id;
    subscription = await stripeSubscription(env, subscriptionId);
  } catch {
    return json({ message: "Subscription status is temporarily unavailable." }, 503);
  }
  const signup = normalizedSignup(session, subscription, env);
  if (signup === null) return json({ message: "Completed checkout did not match the accepted trial terms." }, 503);
  if (event.livemode !== env.STRIPE_SECRET_KEY.startsWith("sk_live_")) {
    return json({ message: "Stripe mode did not match the delivery environment." }, 503);
  }
  let stored;
  try {
    stored = await storeVerifiedCheckout(env.SIGNUP_DB, event, signup);
  } catch {
    return json({ message: "Verified checkout could not be durably saved. Stripe will retry." }, 503);
  }
  if (typeof waitUntil === "function") {
    waitUntil(deliverOne(env, stored.messageId).then(() => drainDue(env)).catch(() => {}));
  }
  return json({ received: true });
}

export async function onRequest(context) {
  if (context.request.method !== "POST") return json({ message: "Method not allowed." }, 405);
  return onRequestPost(context);
}
