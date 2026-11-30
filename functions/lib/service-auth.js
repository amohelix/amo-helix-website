const KEY_ID = /^[A-Za-z0-9_.-]{1,64}$/;
const HEX = /^[a-f0-9]{64,}$/;

function hex(bytes) {
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, "0")).join("");
}

function equal(left, right) {
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return mismatch === 0;
}

export async function readSignedServiceRequest(request, {
  keyId, secretHex, path, maxBytes = 12_000, nowEpoch = Math.floor(Date.now() / 1000),
}) {
  const url = new URL(request.url);
  if (url.pathname !== path || url.search || url.hash || url.username || url.password
      || typeof keyId !== "string" || !KEY_ID.test(keyId)
      || typeof secretHex !== "string" || !HEX.test(secretHex) || secretHex.length % 2
      || secretHex.length < 64) throw new Error("service_auth_configuration_invalid");
  if ((request.headers.get("x-nexus-key-id") || "") !== keyId) throw new Error("service_auth_failed");
  const timestamp = request.headers.get("x-nexus-timestamp") || "";
  const signature = request.headers.get("x-nexus-signature") || "";
  if (!/^\d{1,12}$/.test(timestamp) || Math.abs(Number(timestamp) - nowEpoch) > 300
      || !/^v1=[a-f0-9]{64}$/.test(signature)) throw new Error("service_auth_failed");
  const body = await request.text();
  if (new TextEncoder().encode(body).length > maxBytes) throw new Error("service_body_too_large");
  const digest = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)));
  const signed = `v1\n${request.method.toUpperCase()}\n${path}\n${timestamp}\n${digest}`;
  const key = await crypto.subtle.importKey("raw",
    Uint8Array.from(secretHex.match(/../g), pair => Number.parseInt(pair, 16)),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = `v1=${hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signed)))}`;
  if (!equal(signature, expected)) throw new Error("service_auth_failed");
  return body;
}

export async function hmacHex(secretHex, value) {
  if (typeof secretHex !== "string" || !HEX.test(secretHex) || secretHex.length % 2
      || secretHex.length < 64) throw new Error("service_auth_configuration_invalid");
  const key = await crypto.subtle.importKey("raw",
    Uint8Array.from(secretHex.match(/../g), pair => Number.parseInt(pair, 16)),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
}

