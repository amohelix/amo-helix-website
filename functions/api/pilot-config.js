export async function onRequestGet({ env }) {
  const siteKey = typeof env.PILOT_TURNSTILE_SITE_KEY === "string"
    ? env.PILOT_TURNSTILE_SITE_KEY.trim()
    : "";
  const secretReady = typeof env.PILOT_TURNSTILE_SECRET_KEY === "string"
    && Boolean(env.PILOT_TURNSTILE_SECRET_KEY);
  return new Response(JSON.stringify({ enabled: Boolean(siteKey && secretReady), siteKey }), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
