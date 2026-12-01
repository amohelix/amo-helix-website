import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const html = readFileSync(new URL("../amo-helix-nexus-landing/started.html", import.meta.url), "utf8");

test("Work Portal link is hidden until the verified status adapter reports manager_active", () => {
  assert.match(html, /id="portal-link"[^>]*hidden/);
  assert.doesNotMatch(html, /id="portal-link"[^>]*href="https:\/\/work\.amohelix\.com\/"/);
  assert.match(html, /portalLink\.hidden\s*=\s*!portalReady/);
});

test("pending invitation copy does not claim the company workspace is ready", () => {
  assert.match(html, /invitation_sent:[^\n]*confirms invitation delivery only/);
  assert.match(html, /needs_attention:[^\n]*couldn’t finish setting up your company workspace/);
});

test("support-needed status keeps billing recovery and manual recovery checks available", async () => {
  assert.match(html, /id="signup-help"[^>]*>[\s\S]*?href="\/billing-recovery\.html"/);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script);
  const help = { innerHTML: '<a href="/billing-recovery.html">billing recovery</a>' };
  Object.defineProperty(help, "textContent", { set() { this.innerHTML = ""; } });
  const elements = {
    "signup-heading": { textContent: "" },
    "signup-status": { textContent: "" },
    "signup-help": help,
    "signup-support-reference": { textContent: "", hidden: true },
    "portal-link": { hidden: true, removeAttribute(name) { delete this[name]; } },
    "signup-recheck": { hidden: true, disabled: false, addEventListener(_event, action) { this.click = action; } },
  };
  let attempts = 0;
  vm.runInNewContext(script, {
    document: { getElementById: id => elements[id] },
    location: { search: "?session_id=cs_test_12345678" },
    URLSearchParams,
    fetch: async () => {
      attempts += 1;
      return { ok: true, json: async () => attempts === 1
        ? { status: "needs_attention", support_reference: "SUP-123" }
        : { status: "manager_active", portal_url: "https://work-trial.amohelix.com/" } };
    },
    setTimeout() {},
    clearTimeout() {},
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(help.innerHTML, /billing-recovery\.html/);
  assert.equal(elements["signup-support-reference"].hidden, false);
  assert.match(elements["signup-support-reference"].textContent, /SUP-123/);
  assert.equal(elements["portal-link"].hidden, true);
  assert.equal(elements["signup-recheck"].hidden, false);
  elements["signup-recheck"].click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(attempts, 2);
  assert.equal(elements["signup-support-reference"].hidden, true);
  assert.equal(elements["portal-link"].hidden, false);
  assert.equal(elements["portal-link"].href, "https://work-trial.amohelix.com/");
  assert.equal(elements["signup-recheck"].hidden, true);
});

test("a manager can recheck after a temporary status failure", async () => {
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script);
  const recheck = { hidden: true, disabled: false, addEventListener(_event, action) { this.click = action; } };
  const elements = {
    "signup-heading": { textContent: "" },
    "signup-status": { textContent: "" },
    "signup-support-reference": { textContent: "", hidden: true },
    "portal-link": { hidden: true, removeAttribute(name) { delete this[name]; } },
    "signup-recheck": recheck,
  };
  let attempts = 0;
  let cleared = false;
  vm.runInNewContext(script, {
    document: { getElementById: id => elements[id] },
    location: { search: "?session_id=cs_test_12345678" },
    URLSearchParams,
    fetch: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("temporary status outage");
      return { ok: true, json: async () => ({ status: "manager_active", portal_url: "https://work-trial.amohelix.com/" }) };
    },
    setTimeout() { return 1; },
    clearTimeout() { cleared = true; },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(recheck.hidden, false);
  assert.match(elements["signup-status"].textContent, /can’t check setup right now/);
  recheck.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(attempts, 2);
  assert.equal(cleared, true);
  assert.equal(elements["portal-link"].hidden, false);
  assert.equal(elements["portal-link"].href, "https://work-trial.amohelix.com/");
  assert.equal(recheck.hidden, true);
});
