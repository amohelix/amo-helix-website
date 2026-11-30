import { requireAccessIdentity } from "../../lib/cloudflare-access.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff" },
});

export async function onRequestPost({ request, env }) {
  const expectedOrigin = env.SIGNUP_SITE_ORIGIN || "https://amohelix.com";
  if (request.headers.get("origin") !== expectedOrigin
      || request.headers.get("sec-fetch-site") === "cross-site") {
    return json({ message: "Request origin could not be verified." }, 403);
  }
  let actor;
  try { actor = await requireAccessIdentity(request, env); }
  catch { return json({ message: "Sign in through the operator access gateway." }, 401); }
  if (!env.SIGNUP_DB || typeof env.SIGNUP_DB.batch !== "function") {
    return json({ message: "Delivery operations are temporarily unavailable." }, 503);
  }
  let input;
  try { input = await request.json(); }
  catch { return json({ message: "Request could not be read." }, 400); }
  if (!input || Array.isArray(input) || typeof input !== "object"
      || Object.keys(input).length !== 1 || !UUID.test(input.message_id || "")) {
    return json({ message: "A delivery ID is required." }, 400);
  }
  const auditId = crypto.randomUUID();
  const now = Date.now();
  try {
    const results = await env.SIGNUP_DB.batch([
      env.SIGNUP_DB.prepare(`UPDATE portal_deliveries SET state='pending', last_error=NULL,
        next_attempt_ms=?, lease_token=NULL, lease_until_ms=NULL, last_operator_audit_id=?
        WHERE message_id=? AND state='rejected' RETURNING message_id`)
        .bind(now, auditId, input.message_id),
      env.SIGNUP_DB.prepare(`INSERT INTO delivery_operations_audit
        (audit_id, message_id, actor_email, action, prior_state, resulting_state, created_at_ms)
        SELECT ?, ?, ?, 'retry_rejected_delivery', 'rejected', 'pending', ?
        WHERE EXISTS (SELECT 1 FROM portal_deliveries WHERE message_id=?
          AND state='pending' AND last_operator_audit_id=?)`)
        .bind(auditId, input.message_id, actor, now, input.message_id, auditId),
    ]);
    const updated = results[0]?.results?.[0]?.message_id === input.message_id;
    if (!updated) return json({ message: "This delivery is no longer waiting for operator retry." }, 409);
    return json({ message_id: input.message_id, state: "pending", audit_id: auditId }, 202);
  } catch { return json({ message: "Delivery retry could not be recorded." }, 503); }
}

export async function onRequest({ request, env }) {
  if (request.method !== "POST") return json({ message: "Method not allowed." }, 405);
  return onRequestPost({ request, env });
}
