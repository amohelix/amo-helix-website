const PATH = "/v1/platform/self-serve/events";
const REFERENCE = /^ref_[a-f0-9]{48}$/;
const KEY_ID = /^[A-Za-z0-9_.-]{1,64}$/;
const SECRET_HEX = /^[a-f0-9]{64,}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function deliveryConfig(env) {
  const url = new URL(env.NEXUS_SELF_SERVE_DELIVERY_URL);
  const keyId = env.NEXUS_SELF_SERVE_HMAC_KEY_ID;
  const secretHex = env.NEXUS_SELF_SERVE_HMAC_SECRET_HEX;
  if (url.protocol !== "https:" || url.pathname !== PATH || url.search || url.hash
      || url.username || url.password || typeof keyId !== "string" || !KEY_ID.test(keyId)
      || typeof secretHex !== "string" || !SECRET_HEX.test(secretHex)
      || secretHex.length % 2 !== 0) throw new Error("invalid website delivery configuration");
  return { url: url.toString(), keyId, secretHex };
}

const hex = bytes => Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, "0")).join("");
const unhex = value => Uint8Array.from(value.match(/../g), pair => Number.parseInt(pair, 16));

export async function signedHeaders(body, messageId, config, nowEpoch = Math.floor(Date.now() / 1000),
  method = "POST", path = PATH) {
  if (typeof body !== "string" || new TextEncoder().encode(body).length > 32_768
      || method !== "POST" && method !== "GET"
      || typeof path !== "string" || !path.startsWith("/v1/platform/self-serve/")
      || method === "POST" && (typeof messageId !== "string" || !UUID.test(messageId))
      || !Number.isSafeInteger(nowEpoch) || nowEpoch <= 0) throw new Error("invalid delivery request");
  const digest = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)));
  const input = `v1\n${method}\n${path}\n${nowEpoch}\n${digest}`;
  const key = await crypto.subtle.importKey("raw", unhex(config.secretHex),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(input)));
  const headers = {
    "content-type": "application/json", "x-nexus-key-id": config.keyId,
    "x-nexus-timestamp": String(nowEpoch), "x-nexus-signature": `v1=${signature}`,
  };
  if (method === "POST") headers["idempotency-key"] = messageId;
  return headers;
}

export async function sha256(value) {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

export async function stableMessageId(eventId, kind) {
  const digest = await sha256(`amo-helix-self-serve-v1:${kind}:${eventId}`);
  const bytes = Uint8Array.from(digest.slice(0, 32).match(/../g), pair => Number.parseInt(pair, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const value = hex(bytes);
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

export async function existingCheckout(db, eventId, eventHash) {
  const row = await db.prepare(`SELECT event_hash, message_id FROM portal_deliveries
      WHERE kind='signup.checkout_verified' AND stripe_event_id=?`).bind(eventId).first();
  if (!row) return null;
  if (row.event_hash !== eventHash) throw new Error("stripe_event_conflict");
  return row.message_id;
}

export async function storeVerifiedCheckout(db, event, signup, nowMs = Date.now(), managerEmailHmac = null) {
  if (!db || typeof db.batch !== "function") throw new Error("signup database unavailable");
  const eventHash = await sha256(JSON.stringify(event));
  const existing = await existingCheckout(db, event.id, eventHash);
  if (existing) return { messageId: existing, duplicate: true };
  const signupId = await stableMessageId(event.id, "signup.checkout_verified");
  const snapshotId = await stableMessageId(event.id, "subscription.snapshot");
  const live = event.livemode === true;
  const checkout = {
    schema_version: 1, kind: "signup.checkout_verified", message_id: signupId,
    stripe_event_id: event.id, stripe_event_type: "checkout.session.completed",
    livemode: live, signup,
  };
  const snapshot = {
    schema_version: 1, kind: "subscription.snapshot", message_id: snapshotId,
    stripe_event_id: event.id, livemode: live,
    subscription: {
      stripe_customer_id: signup.stripe_customer_id,
      stripe_subscription_id: signup.stripe_subscription_id,
      stripe_price_id: signup.stripe_price_id,
      status: signup.subscription_status,
      technician_count: signup.technician_count,
      trial_end_epoch: signup.trial_end_epoch,
      current_period_end_epoch: signup.current_period_end_epoch,
      cancel_at_period_end: signup.cancel_at_period_end,
      cancel_at_epoch: signup.cancel_at_epoch,
      pause_collection: signup.pause_collection,
      source_revision: 1,
    },
  };
  const insert = `INSERT OR IGNORE INTO portal_deliveries
    (message_id, kind, stripe_event_id, event_hash, checkout_session_id,
     subscription_id, parent_message_id, message_json, state, attempts,
     next_attempt_ms, created_at_ms, source_revision, manager_email_hmac)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?)`;
  await db.batch([
    db.prepare(insert).bind(signupId, checkout.kind, event.id, eventHash,
      signup.stripe_checkout_session_id, signup.stripe_subscription_id, null,
      JSON.stringify(checkout), nowMs, nowMs, null, managerEmailHmac),
    db.prepare(insert).bind(snapshotId, snapshot.kind, event.id, eventHash,
      null, signup.stripe_subscription_id, signupId,
      JSON.stringify(snapshot), nowMs, nowMs, 1, null),
    db.prepare(`INSERT OR IGNORE INTO subscription_delivery_state
      (subscription_id, latest_revision, latest_snapshot_json, updated_at_ms)
      VALUES (?, 1, ?, ?)`).bind(signup.stripe_subscription_id,
      JSON.stringify(snapshot.subscription), nowMs),
  ]);
  const stored = await existingCheckout(db, event.id, eventHash);
  if (stored !== signupId) throw new Error("checkout_not_persisted");
  const initial = await db.prepare(`SELECT message_id FROM portal_deliveries
    WHERE kind='subscription.snapshot' AND stripe_event_id=?`).bind(event.id).first();
  if (initial?.message_id !== snapshotId) throw new Error("initial_snapshot_not_persisted");
  return { messageId: signupId, duplicate: false };
}

export async function storeSubscriptionSnapshot(db, event, current, nowMs = Date.now()) {
  if (!db || typeof db.batch !== "function") throw new Error("signup database unavailable");
  const eventHash = await sha256(JSON.stringify(event));
  const messageId = await stableMessageId(event.id, "subscription.snapshot");
  const existing = async () => db.prepare(`SELECT message_id, event_hash FROM portal_deliveries
    WHERE kind='subscription.snapshot' AND stripe_event_id=?`).bind(event.id).first();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const seen = await existing();
    if (seen) {
      if (seen.event_hash !== eventHash || seen.message_id !== messageId) throw new Error("stripe_event_conflict");
      return { messageId, duplicate: true };
    }
    const state = await db.prepare(`SELECT latest_revision, latest_snapshot_json FROM subscription_delivery_state
      WHERE subscription_id=?`).bind(current.stripe_subscription_id).first();
    if (!state) return { untracked: true };
    const previous = JSON.parse(state.latest_snapshot_json);
    const { source_revision: _oldRevision, ...previousFields } = previous;
    if (JSON.stringify(previousFields) === JSON.stringify(current)) return { unchanged: true };
    const parent = await db.prepare(`SELECT message_id FROM portal_deliveries
      WHERE subscription_id=? AND source_revision=?`).bind(
      current.stripe_subscription_id, state.latest_revision,
    ).first();
    if (!parent) throw new Error("previous_snapshot_missing");
    const revision = state.latest_revision + 1;
    const subscription = { ...current, source_revision: revision };
    const snapshotJson = JSON.stringify(subscription);
    const body = JSON.stringify({ schema_version: 1, kind: "subscription.snapshot",
      message_id: messageId, stripe_event_id: event.id, livemode: event.livemode,
      subscription });
    try {
      await db.batch([
        db.prepare(`UPDATE subscription_delivery_state SET latest_revision=?,
          latest_snapshot_json=?, updated_at_ms=? WHERE subscription_id=?
          AND latest_revision=? AND latest_snapshot_json=?`).bind(
          revision, snapshotJson, nowMs, current.stripe_subscription_id,
          state.latest_revision, state.latest_snapshot_json,
        ),
        db.prepare(`INSERT INTO portal_deliveries
          (message_id, kind, stripe_event_id, event_hash, checkout_session_id,
           subscription_id, parent_message_id, message_json, state, attempts,
           next_attempt_ms, created_at_ms, source_revision)
          SELECT ?, 'subscription.snapshot', ?, ?, NULL, ?, ?, ?, 'pending', 0, ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM subscription_delivery_state WHERE subscription_id=?
            AND latest_revision=? AND latest_snapshot_json=?)`).bind(
          messageId, event.id, eventHash, current.stripe_subscription_id,
          parent.message_id, body, nowMs, nowMs, revision,
          current.stripe_subscription_id, revision, snapshotJson,
        ),
      ]);
    } catch { continue; }
    const stored = await existing();
    if (stored?.message_id === messageId && stored.event_hash === eventHash) {
      return { messageId, duplicate: false, revision };
    }
  }
  throw new Error("subscription_revision_conflict");
}

function retryDelay(attempts) {
  return Math.min(3_600_000, 5_000 * 2 ** Math.min(10, Math.max(0, attempts - 1)));
}

export async function deliverOne(env, messageId, { fetcher = fetch, now = Date.now } = {}) {
  const db = env.SIGNUP_DB, leaseToken = crypto.randomUUID(), started = now();
  if (!db || typeof db.prepare !== "function") throw new Error("signup database unavailable");
  const claimed = await db.prepare(`UPDATE portal_deliveries SET state='sending', lease_token=?,
      lease_until_ms=?, attempts=attempts+1 WHERE message_id=? AND
      (parent_message_id IS NULL OR EXISTS
        (SELECT 1 FROM portal_deliveries parent WHERE parent.message_id=portal_deliveries.parent_message_id
         AND parent.state='delivered')) AND
      ((state='pending' AND next_attempt_ms<=?) OR (state='sending' AND lease_until_ms<=?))
      RETURNING message_json, attempts`).bind(leaseToken, started + 60_000,
    messageId, started, started).all();
  const row = claimed.results?.[0];
  if (!row) return { state: "not_due" };
  let status = 503, referenceId = null, error = "portal_unavailable";
  try {
    const config = deliveryConfig(env);
    const response = await fetcher(config.url, {
      method: "POST", headers: await signedHeaders(row.message_json, messageId, config),
      body: row.message_json, redirect: "manual", signal: AbortSignal.timeout(15_000),
    });
    status = response.status;
    if (status === 200 || status === 202) {
      const receipt = await response.json();
      if (receipt?.schema_version === 1 && receipt.status === "accepted"
          && typeof receipt.reference_id === "string" && REFERENCE.test(receipt.reference_id)) {
        referenceId = receipt.reference_id;
        error = null;
      } else error = "invalid_portal_receipt";
    } else error = status === 409 ? "portal_conflict" : status === 400 || status === 401 || status === 422
      ? "portal_rejected" : "portal_unavailable";
  } catch { error = "portal_unavailable"; }
  const terminal = referenceId !== null || error === "portal_conflict" || error === "portal_rejected";
  const state = referenceId !== null ? "delivered" : terminal ? "rejected" : "pending";
  const nextAttempt = terminal ? 0 : now() + retryDelay(row.attempts);
  const result = await db.prepare(`UPDATE portal_deliveries SET state=?, reference_id=?,
      last_error=?, next_attempt_ms=?, lease_token=NULL, lease_until_ms=NULL,
      message_json=CASE WHEN ?='delivered' THEN '{}' ELSE message_json END
      WHERE message_id=? AND state='sending' AND lease_token=?`).bind(
    state, referenceId, error, nextAttempt, state, messageId, leaseToken,
  ).run();
  if (result.meta?.changes !== 1) return { state: "superseded" };
  return { state, status, referenceId, error };
}

export async function drainDue(env, { now = Date.now, fetcher = fetch, limit = 20 } = {}) {
  if (!env.SIGNUP_DB || typeof env.SIGNUP_DB.prepare !== "function") throw new Error("signup database unavailable");
  const results = [];
  while (results.length < limit) {
    const due = await env.SIGNUP_DB.prepare(`SELECT message_id FROM portal_deliveries WHERE
      (parent_message_id IS NULL OR EXISTS
        (SELECT 1 FROM portal_deliveries parent WHERE parent.message_id=portal_deliveries.parent_message_id
         AND parent.state='delivered')) AND
      ((state='pending' AND next_attempt_ms<=?) OR
      (state='sending' AND lease_until_ms<=?))
      ORDER BY created_at_ms LIMIT 1`).bind(now(), now()).all();
    const row = due.results?.[0];
    if (!row) break;
    const result = await deliverOne(env, row.message_id, { now, fetcher });
    results.push(result);
    if (result.state === "not_due" || result.state === "superseded") break;
  }
  return results;
}
