import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const html = readFileSync(new URL("../amo-helix-nexus-landing/index.html", import.meta.url), "utf8");
const script = readFileSync(new URL("../amo-helix-nexus-landing/script.js", import.meta.url), "utf8");
const redirects = readFileSync(new URL("../amo-helix-nexus-landing/_redirects", import.meta.url), "utf8");

function renderWithPlans(response) {
  const links = Array.from({ length: 3 }, () => ({
    dataset: { trialHref: "/start", trialLabel: "Start free trial" },
    href: "/founding-pilot/", textContent: "Request a pilot",
    setAttribute(name, value) { this[name] = value; },
  }));
  const trialOnly = Array.from({ length: 4 }, () => ({ hidden: true }));
  const price = { textContent: "Price unavailable", setAttribute() {} };
  const inert = { classList: { toggle() {}, remove() {}, add() {} }, addEventListener() {},
    setAttribute() {} };
  const lists = {
    "[data-trial-cta]": links, "[data-trial-only]": trialOnly,
    "[data-plan-price]": [price],
    '[data-plan-price="nexus_core"]': [price],
    '[data-plan-price="nexus_pro"]': [price],
  };
  const document = {
    querySelector(selector) { return selector === "[data-plan-price]" ? price
      : selector === "#year" ? null : inert; },
    querySelectorAll(selector) { return lists[selector] || []; },
  };
  vm.runInNewContext(script, {
    document, window: { addEventListener() {}, scrollY: 0 },
    IntersectionObserver: class { observe() {} unobserve() {} },
    fetch: async () => response,
    Intl, Date, setTimeout() {},
  });
  return new Promise(resolve => setImmediate(() => resolve({ links, trialOnly })));
}

test("homepage defaults to pilot request with trial pricing hidden", () => {
  assert.match(html, /href="\/founding-pilot\/"[^>]*data-trial-cta[^>]*>Request a pilot<\/a>/);
  assert.match(html, /id="plans" data-trial-only hidden/);
  assert.match(html, /class="section self-service-section" data-trial-only hidden/);
  assert.match(html, /id="pilot"/);
  assert.match(html, /id="pilot-form" action="\/api\/pilot-request"/);
  assert.match(redirects, /^\/founding-pilot\/ \/#pilot 301$/m);
  assert.doesNotMatch(redirects, /^\/(start|started)(?:\/)?\s/m);
});

test("unavailable or sandbox pricing cannot publish the trial call to action", async () => {
  for (const response of [
    { ok: false },
    { ok: true, json: async () => ({ plans: {
      nexus_core: { mode: "sandbox", unit_amount: 2900, currency: "usd" },
      nexus_pro: { mode: "sandbox", unit_amount: 4900, currency: "usd" },
    } }) },
  ]) {
    const { links, trialOnly } = await renderWithPlans(response);
    assert.ok(links.every(link => link.href === "/founding-pilot/" && link.textContent === "Request a pilot"));
    assert.ok(trialOnly.every(element => element.hidden));
  }
});

test("verified live prices reveal the trial call to action", async () => {
  const response = { ok: true, json: async () => ({ plans: {
    nexus_core: { mode: "live", unit_amount: 2900, currency: "usd" },
    nexus_pro: { mode: "live", unit_amount: 4900, currency: "usd" },
  } }) };
  const { links, trialOnly } = await renderWithPlans(response);
  assert.ok(links.every(link => link.href === "/start" && link.textContent === "Start free trial"));
  assert.ok(trialOnly.every(element => !element.hidden));
});
