import { hmacHex } from "../../../lib/service-auth.js";
import { sendTransactionalEmail } from "../../../lib/stripe-billing.js";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff" },
});
const message = "If the email matches an eligible Nexus subscription, a verification code will be sent.";

export async function onRequestPost({ request, env, fetcher = fetch, now = Date.now }) {
  if (!env.SIGNUP_DB || typeof env.SIGNUP_DB.prepare !== "function") {
    return json({ message: "Billing recovery is temporarily unavailable." }, 503);
  }
  let input;
  try { input = await request.json(); } catch { return json({ message }, 202); }
  if (!input || Array.isArray(input) || typeof input !== "object"
      || Object.keys(input).length !== 1 || typeof input.email !== "string") return json({ message }, 202);
  const email = input.email.normalize("NFC").trim().toLowerCase();
  const challengeId = crypto.randomUUID();
  if (email.length > 254 || !EMAIL.test(email)) return json({ message, challenge_id: challengeId }, 202);
  let emailHmac;
  try { emailHmac = await hmacHex(env.SIGNUP_RECOVERY_EMAIL_HMAC_SECRET_HEX, email); }
  catch { return json({ message: "Billing recovery is temporarily unavailable." }, 503); }
  const nowMs = now();
  try {
    const target = await env.SIGNUP_DB.prepare(`SELECT 1 AS eligible FROM portal_deliveries
      WHERE kind='signup.checkout_verified' AND state='delivered' AND manager_email_hmac=? LIMIT 1`)
      .bind(emailHmac).first();
    if (!target) return json({ message, challenge_id: challengeId }, 202);
    const rate = await env.SIGNUP_DB.prepare(`SELECT COUNT(*) AS total FROM billing_recovery_challenges
      WHERE manager_email_hmac=? AND created_at_ms>?`).bind(emailHmac, nowMs - 60 * 60_000).first();
    if ((rate?.total || 0) >= 3) return json({ message, challenge_id: challengeId }, 202);
    const random = new Uint32Array(1); crypto.getRandomValues(random);
    const code = String(random[0] % 100_000_000).padStart(8, "0");
    const codeHmac = await hmacHex(env.SIGNUP_RECOVERY_CODE_HMAC_SECRET_HEX,
      `${challengeId}|${emailHmac}|${code}`);
    await env.SIGNUP_DB.prepare(`DELETE FROM billing_recovery_challenges WHERE expires_at_ms<=? OR consumed_at_ms IS NOT NULL`)
      .bind(nowMs).run();
    await env.SIGNUP_DB.prepare(`INSERT INTO billing_recovery_challenges
      (challenge_id, manager_email_hmac, code_hmac, created_at_ms, expires_at_ms, attempts, consumed_at_ms)
      VALUES (?, ?, ?, ?, ?, 0, NULL)`).bind(challengeId, emailHmac, codeHmac, nowMs, nowMs + 10 * 60_000).run();
    try {
      await sendTransactionalEmail(env, { to: email, subject: "Your AMO Helix billing recovery code",
        text: `Your one-time AMO Helix billing recovery code is ${code}. It expires in 10 minutes and can be used once. If you did not request billing recovery, you can ignore this message.` }, fetcher);
    } catch {
      await env.SIGNUP_DB.prepare(`DELETE FROM billing_recovery_challenges WHERE challenge_id=?`).bind(challengeId).run();
      return json({ message: "Billing recovery is temporarily unavailable." }, 503);
    }
    return json({ message, challenge_id: challengeId }, 202);
  } catch { return json({ message: "Billing recovery is temporarily unavailable." }, 503); }
}

export async function onRequest(context) {
  if (context.request.method !== "POST") return json({ message: "Method not allowed." }, 405);
  return onRequestPost(context);
}
