const DOMAIN = /^[A-Za-z0-9.-]{1,253}$/;
let cachedJwks = null;

function decodePart(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return JSON.parse(atob(normalized));
}

function decodeSignature(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const raw = atob(normalized);
  return Uint8Array.from(raw, character => character.charCodeAt(0));
}

async function jwks(domain, fetcher) {
  const now = Date.now();
  if (cachedJwks?.domain === domain && cachedJwks.expiresAt > now) return cachedJwks.keys;
  const response = await fetcher(`https://${domain}/cdn-cgi/access/certs`, {
    redirect: "manual", signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error("access_keys_unavailable");
  const value = await response.json();
  if (!Array.isArray(value.keys)) throw new Error("access_keys_invalid");
  cachedJwks = { domain, keys: value.keys, expiresAt: now + 5 * 60_000 };
  return value.keys;
}

export async function requireAccessIdentity(request, env, fetcher = fetch, nowEpoch = Math.floor(Date.now() / 1000)) {
  const domain = env.CF_ACCESS_TEAM_DOMAIN;
  const audience = env.CF_ACCESS_AUD;
  const token = request.headers.get("cf-access-jwt-assertion") || "";
  if (typeof domain !== "string" || !DOMAIN.test(domain) || domain.startsWith(".") || domain.endsWith(".")
      || typeof audience !== "string" || audience.length < 8 || token.length > 16_384) {
    throw new Error("access_configuration_missing");
  }
  const pieces = token.split(".");
  if (pieces.length !== 3) throw new Error("access_identity_required");
  let header, claims;
  try { header = decodePart(pieces[0]); claims = decodePart(pieces[1]); }
  catch { throw new Error("access_identity_invalid"); }
  if (header.alg !== "RS256" || typeof header.kid !== "string"
      || claims.iss !== `https://${domain}`
      || !Array.isArray(claims.aud) || !claims.aud.includes(audience)
      || !Number.isSafeInteger(claims.exp) || claims.exp <= nowEpoch
      || Number.isSafeInteger(claims.nbf) && claims.nbf > nowEpoch
      || typeof claims.email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(claims.email)) {
    throw new Error("access_identity_invalid");
  }
  const key = (await jwks(domain, fetcher)).find(item => item.kid === header.kid && item.kty === "RSA");
  if (!key) throw new Error("access_identity_invalid");
  let publicKey;
  try {
    publicKey = await crypto.subtle.importKey("jwk", key,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  } catch { throw new Error("access_identity_invalid"); }
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey,
    decodeSignature(pieces[2]), new TextEncoder().encode(`${pieces[0]}.${pieces[1]}`));
  if (!valid) throw new Error("access_identity_invalid");
  return claims.email.toLowerCase();
}

export function clearAccessKeyCacheForTest() { cachedJwks = null; }
