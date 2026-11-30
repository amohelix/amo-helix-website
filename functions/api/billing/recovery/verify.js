import { normalizedSubscription, stripeSubscription } from "../../stripe-webhook.js";
import { hmacHex } from "../../../lib/service-auth.js";
import { createStripeBillingPortalSession, sendTransactionalEmail } from "../../../lib/stripe-billing.js";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff" },
});

function siteReturnUrl(env) {
  const origin = new URL(env.SIGNUP_SITE_ORIGIN || "https://amohelix.com");
  if (origin.protocol !== "https:" || origin.pathname !== "/" || origin.search || origin.hash
      || origin.username || origin.password) throw new Error("invalid_signup_origin");
  return `${origin.origin}/billing-recovery.html?done=1`;
}

function constantTimeEqual(left, right) {
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return mismatch === 0;
}

export async function onRequestPost({ request, env, fetcher = fetch, now = Date.now }) {
  if (!env.SIGNUP_DB || typeof env.SIGNUP_DB.prepare !== "function"
      || typeof env.STRIPE_SECRET_KEY !== "string") return json({ message: "Code or billing link could not be verified." }, 400);
  let input;
  try { input = await request.json(); } catch { return json({ message: "Code or billing link could not be verified." }, 400); }
  if (!input || Array.isArray(input) || typeof input !== "object"
      || Object.keys(input).sort().join("|") !== ["challenge_id", "code", "email"].sort().join("|")
      || !/^[0-9a-f-]{36}$/i.test(input.challenge_id || "") || !/^\d{8}$/.test(input.code || "")
      || typeof input.email !== "string") return json({ message: "Code or billing link could not be verified." }, 400);
  const email = input.email.normalize("NFC").trim().toLowerCase();
  if (email.length > 254 || !EMAIL.test(email)) return json({ message: "Code or billing link could not be verified." }, 400);
  let emailHmac, codeHmac;
  try {
    emailHmac = await hmacHex(env.SIGNUP_RECOVERY_EMAIL_HMAC_SECRET_HEX, email);
    codeHmac = await hmacHex(env.SIGNUP_RECOVERY_CODE_HMAC_SECRET_HEX,
      `${input.challenge_id}|${emailHmac}|${input.code}`);
  } catch { return json({ message: "Code or billing link could not be verified." }, 400); }
  const nowMs = now();
  let challenge;
  try {
    challenge = await env.SIGNUP_DB.prepare(`SELECT code_hmac, attempts FROM billing_recovery_challenges
      WHERE challenge_id=? AND manager_email_hmac=? AND expires_at_ms>? AND consumed_at_ms IS NULL`)
      .bind(input.challenge_id, emailHmac, nowMs).first();
  } catch { return json({ message: "Code or billing link could not be verified." }, 400); }
  if (!challenge || challenge.attempts >= 5) return json({ message: "Code or billing link could not be verified." }, 400);
  if (!constantTimeEqual(challenge.code_hmac, codeHmac)) {
    await env.SIGNUP_DB.prepare(`UPDATE billing_recovery_challenges SET attempts=attempts+1
      WHERE challenge_id=? AND consumed_at_ms IS NULL AND attempts<5`).bind(input.challenge_id).run();
    return json({ message: "Code or billing link could not be verified." }, 400);
  }
  const used = await env.SIGNUP_DB.prepare(`UPDATE billing_recovery_challenges SET consumed_at_ms=?, attempts=attempts+1
    WHERE challenge_id=? AND manager_email_hmac=? AND expires_at_ms>? AND consumed_at_ms IS NULL AND attempts<5`)
    .bind(nowMs, input.challenge_id, emailHmac, nowMs).run();
  if (used.meta?.changes !== 1) return json({ message: "Code or billing link could not be verified." }, 400);

  try {
    const matches = await env.SIGNUP_DB.prepare(`SELECT DISTINCT d.subscription_id, s.latest_snapshot_json
      FROM portal_deliveries d JOIN subscription_delivery_state s ON s.subscription_id=d.subscription_id
      WHERE d.kind='signup.checkout_verified' AND d.state='delivered' AND d.manager_email_hmac=?
      ORDER BY d.created_at_ms DESC LIMIT 20`).bind(emailHmac).all();
    const subscriptions = new Map();
    for (const row of matches.results || []) {
      const prior = JSON.parse(row.latest_snapshot_json);
      if (["canceled", "incomplete_expired"].includes(prior.status)) continue;
      const stripe = await stripeSubscription(env, row.subscription_id, fetcher);
      const current = normalizedSubscription(stripe, env, prior.trial_end_epoch);
      if (current && current.stripe_subscription_id === row.subscription_id
          && current.stripe_customer_id === prior.stripe_customer_id
          && !["canceled", "incomplete_expired"].includes(current.status)) {
        subscriptions.set(current.stripe_subscription_id, current);
      }
    }
    const returnUrl = siteReturnUrl(env);
    const links = [];
    for (const [index, [subscriptionId, current]] of [...subscriptions].entries()) {
      const trialEndMatchesPeriodEnd = current.status !== "trialing"
        || current.current_period_end_epoch === current.trial_end_epoch;
      const periodEnd = trialEndMatchesPeriodEnd
        ? await createStripeBillingPortalSession(env, current.stripe_customer_id, {
          subscriptionId, returnUrl, idempotencyKey: `recovery-${input.challenge_id}-${index}-end`,
          cancellationMode: "at_period_end", fetcher,
        }) : null;
      const immediate = await createStripeBillingPortalSession(env, current.stripe_customer_id, {
        subscriptionId, returnUrl, idempotencyKey: `recovery-${input.challenge_id}-${index}-now`,
        cancellationMode: "immediately", fetcher,
      });
      const delayed = periodEnd
        ? `Review cancellation at ${current.status === "trialing" ? "trial end" : "period end"}:\n${periodEnd.url}\n\n`
        : "To schedule cancellation at trial end, contact kevin@amohelix.com.\n\n";
      links.push(`Nexus subscription ${index + 1}\n${delayed}Review immediate cancellation:\n${immediate.url}`);
    }
    const message = links.length
      ? `Use a secure Stripe link below to review cancellation of a Nexus subscription. Stripe asks you to confirm any cancellation; opening a link does not change your subscription. Each link expires shortly.\n\n${links.join("\n\n")}\n\nFor plan or payment changes, or if you cannot access the cancellation page, contact kevin@amohelix.com.`
      : "We could not find an active Nexus subscription for this email. If you need help with an invitation or billing, contact kevin@amohelix.com.";
    await sendTransactionalEmail(env, { to: email, subject: "Your AMO Helix billing recovery link", text: message }, fetcher);
    return json({ message: "If an eligible subscription is linked to this email, a billing link has been sent." }, 202);
  } catch { return json({ message: "Billing link delivery is temporarily unavailable. Request a new code or contact kevin@amohelix.com." }, 503); }
}

export async function onRequest(context) {
  if (context.request.method !== "POST") return json({ message: "Method not allowed." }, 405);
  return onRequestPost(context);
}
