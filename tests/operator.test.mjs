import assert from "node:assert/strict";
import test from "node:test";
import { clearAccessKeyCacheForTest } from "../functions/lib/cloudflare-access.js";
import { onRequestGet } from "../functions/api/operator/deliveries.js";
import { onRequestPost } from "../functions/api/operator/retry.js";

const domain = "amo-helix.cloudflareaccess.com";
const audience = "nexus-operator-test-audience";
const b64 = value => Buffer.from(value).toString("base64url");

async function accessToken(privateKey, email = "operator@amohelix.com", expiration = Math.floor(Date.now()/1000)+300) {
  const header = { alg: "RS256", kid: "operator-test-key", typ: "JWT" };
  const claims = { iss: `https://${domain}`, aud: [audience], exp: expiration,
    iat: Math.floor(Date.now()/1000), email };
  const signingInput = `${b64(JSON.stringify(header))}.${b64(JSON.stringify(claims))}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey,
    new TextEncoder().encode(signingInput));
  return `${signingInput}.${b64(signature)}`;
}

async function accessKeys() {
  return crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
}

test("operator queue requires a valid Cloudflare Access identity", async () => {
  const keys = await accessKeys();
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  jwk.kid = "operator-test-key";
  const original = globalThis.fetch;
  globalThis.fetch = async url => {
    assert.equal(String(url), `https://${domain}/cdn-cgi/access/certs`);
    return Response.json({ keys: [jwk] });
  };
  clearAccessKeyCacheForTest();
  try {
    const token = await accessToken(keys.privateKey);
    const env = { CF_ACCESS_TEAM_DOMAIN: domain, CF_ACCESS_AUD: audience,
      SIGNUP_DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [
        { message_id: "4511e24a-e99a-4c70-93f4-c7b309842711", kind: "signup.checkout_verified",
          stripe_event_id: "evt_12345678", state: "rejected", attempts: 4,
          next_attempt_ms: 0, last_error: "portal_rejected", created_at_ms: 1, reference_id: "ref_"+"a".repeat(48) },
      ] }) }) }) } };
    const request = new Request("https://amohelix.com/api/operator/deliveries", {
      headers: { "cf-access-jwt-assertion": token },
    });
    const response = await onRequestGet({ request, env });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.actor_email, "operator@amohelix.com");
    assert.equal(body.deliveries[0].last_error, "portal_rejected");

    const badToken = await accessToken(keys.privateKey, "operator@amohelix.com", Math.floor(Date.now()/1000)-1);
    const badRequest = new Request("https://amohelix.com/api/operator/deliveries", {
      headers: { "cf-access-jwt-assertion": badToken },
    });
    assert.equal((await onRequestGet({ request: badRequest, env })).status, 401);
  } finally {
    globalThis.fetch = original;
    clearAccessKeyCacheForTest();
  }
});

test("operator retry is same-origin and records an audit state transition", async () => {
  const keys = await accessKeys();
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  jwk.kid = "operator-test-key";
  const original = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ keys: [jwk] });
  clearAccessKeyCacheForTest();
  const statements = [];
  const db = { prepare: sql => ({ bind: (...params) => ({ sql, params }) }),
    batch: async items => {
      statements.push(...items);
      return [{ results: [{ message_id: items[0].params[2] }] }, { results: [] }];
    } };
  try {
    const request = new Request("https://amohelix.com/api/operator/retry", { method: "POST",
      headers: { origin: "https://amohelix.com", "content-type": "application/json",
        "cf-access-jwt-assertion": await accessToken(keys.privateKey) },
      body: JSON.stringify({ message_id: "4511e24a-e99a-4c70-93f4-c7b309842711" }) });
    const response = await onRequestPost({ request, env: { CF_ACCESS_TEAM_DOMAIN: domain,
      CF_ACCESS_AUD: audience, SIGNUP_DB: db } });
    assert.equal(response.status, 202);
    assert.equal(statements.length, 2);
    assert.match(statements[0].sql, /state='rejected' RETURNING message_id/);
    assert.match(statements[1].sql, /delivery_operations_audit/);

    const crossOrigin = new Request("https://amohelix.com/api/operator/retry", { method: "POST",
      headers: { origin: "https://attacker.example", "cf-access-jwt-assertion": await accessToken(keys.privateKey) },
      body: JSON.stringify({ message_id: "4511e24a-e99a-4c70-93f4-c7b309842711" }) });
    assert.equal((await onRequestPost({ request: crossOrigin, env: { CF_ACCESS_TEAM_DOMAIN: domain,
      CF_ACCESS_AUD: audience, SIGNUP_DB: db } })).status, 403);
  } finally {
    globalThis.fetch = original;
    clearAccessKeyCacheForTest();
  }
});
