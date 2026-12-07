import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const html = readFileSync(new URL("../amo-helix-nexus-landing/start.html", import.meta.url), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
assert.ok(script, "signup form script is present");

async function submitWithPrice(priceId, amount, storage, nextUuid) {
  const listeners = {};
  const submitButton = { disabled: false, textContent: "" };
  const form = {
    querySelector(selector) {
      if (selector === 'button[type="submit"]') return submitButton;
      if (selector === 'input[name="plan"]:checked') return { value: "nexus_core" };
      return null;
    },
    querySelectorAll() { return [{ textContent: "" }]; },
    addEventListener(name, callback) { listeners[name] = callback; },
    reportValidity() { return true; },
  };
  const status = { textContent: "", className: "", classList: { add() {} } };
  const availability = { textContent: "", hidden: false };
  const total = { textContent: "" };
  const seats = { value: "2" };
  const termsLabel = { textContent: "" };
  const document = { querySelector(selector) {
    return ({ "#trial-form": form, "#signup-status": status,
      "#trial-availability": availability, "#monthly-total": total,
      "#technicians": seats, "#signup-terms-version": termsLabel })[selector] ?? null;
  } };
  let posted;
  const fetcher = async (url, init) => {
    if (url === "/api/plans") return { ok: true, json: async () => ({
      terms_version: "terms-v1", plans: {
        nexus_core: { price_id: priceId, unit_amount: amount, currency: "usd", interval: "month", interval_count: 1, mode: "sandbox" },
        nexus_pro: { price_id: "price_Pro123", unit_amount: 5900, currency: "usd", interval: "month", interval_count: 1, mode: "sandbox" },
      },
    }) };
    assert.equal(url, "/api/start-trial");
    posted = JSON.parse(init.body);
    return { ok: true, json: async () => ({ checkout_url: "https://checkout.stripe.com/test-session" }) };
  };
  const context = {
    document, fetch: fetcher, Intl, URLSearchParams,
    FormData: class { entries() { return [
      ["company_name", "Example Company"], ["manager_name", "Taylor Example"],
      ["manager_email", "taylor@example.test"], ["technicians", "2"],
      ["terms_accepted", "on"],
    ]; } },
    sessionStorage: { getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key) },
    crypto: { randomUUID: nextUuid },
    location: { search: "", assign() {} },
  };
  vm.runInNewContext(script, context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(submitButton.disabled, false);
  await listeners.submit({ preventDefault() {} });
  assert.ok(posted);
  return posted;
}

test("a changed displayed price gets a new checkout attempt and exact quote", async () => {
  const storage = new Map();
  let serial = 0;
  const nextUuid = () => `4511e24a-e99a-4c70-93f4-${String(++serial).padStart(12, "0")}`;
  const first = await submitWithPrice("price_CoreOld", 2900, storage, nextUuid);
  const second = await submitWithPrice("price_CoreNew", 3900, storage, nextUuid);
  assert.equal(first.quoted_price_id, "price_CoreOld");
  assert.equal(first.quoted_unit_amount, 2900);
  assert.equal(second.quoted_price_id, "price_CoreNew");
  assert.equal(second.quoted_unit_amount, 3900);
  assert.notEqual(first.signup_attempt_id, second.signup_attempt_id);
});
