import { requireAccessIdentity } from "../../lib/cloudflare-access.js";

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff" },
});

export async function onRequestGet({ request, env }) {
  let actor;
  try { actor = await requireAccessIdentity(request, env); }
  catch { return json({ message: "Sign in through the operator access gateway." }, 401); }
  if (!env.SIGNUP_DB || typeof env.SIGNUP_DB.prepare !== "function") {
    return json({ message: "Delivery operations are temporarily unavailable." }, 503);
  }
  const now = Date.now();
  try {
    const result = await env.SIGNUP_DB.prepare(`SELECT message_id, kind, stripe_event_id,
      state, attempts, next_attempt_ms, last_error, created_at_ms, reference_id
      FROM portal_deliveries WHERE state='rejected'
      OR (state='pending' AND next_attempt_ms<=?)
      OR (state='sending' AND lease_until_ms<=?)
      ORDER BY CASE state WHEN 'rejected' THEN 0 ELSE 1 END, created_at_ms LIMIT 100`)
      .bind(now - 60_000, now).all();
    return json({ actor_email: actor, deliveries: (result.results || []).map(row => ({
      message_id: row.message_id, kind: row.kind, stripe_event_id: row.stripe_event_id,
      state: row.state, attempts: row.attempts, next_attempt_ms: row.next_attempt_ms,
      last_error: row.last_error, created_at_ms: row.created_at_ms,
      portal_reference: row.reference_id || null,
    })) });
  } catch { return json({ message: "Delivery operations are temporarily unavailable." }, 503); }
}

export async function onRequest({ request, env }) {
  if (request.method !== "GET") return json({ message: "Method not allowed." }, 405);
  return onRequestGet({ request, env });
}
