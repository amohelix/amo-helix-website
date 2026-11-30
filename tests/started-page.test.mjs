import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const html = readFileSync(new URL("../amo-helix-nexus-landing/started.html", import.meta.url), "utf8");

test("Work Portal link is hidden until the verified status adapter reports manager_active", () => {
  assert.match(html, /id="portal-link"[^>]*href="https:\/\/work\.amohelix\.com\/"[^>]*hidden/);
  assert.match(html, /portalLink\.hidden\s*=\s*data\.status\s*!==\s*"manager_active"/);
});

test("pending invitation copy does not claim the company workspace is ready", () => {
  assert.match(html, /invitation_sent:[^\n]*confirms invitation delivery only/);
  assert.match(html, /needs_attention:[^\n]*activation needs attention and is not complete/);
});

test("support-needed status keeps billing recovery available", async () => {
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
    "portal-link": { hidden: true },
  };
  vm.runInNewContext(script, {
    document: { getElementById: id => elements[id] },
    location: { search: "?session_id=cs_test_12345678" },
    URLSearchParams,
    fetch: async () => ({ ok: true, json: async () => ({ status: "needs_attention", support_reference: "SUP-123" }) }),
    setTimeout() {},
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(help.innerHTML, /billing-recovery\.html/);
  assert.equal(elements["signup-support-reference"].hidden, false);
  assert.match(elements["signup-support-reference"].textContent, /SUP-123/);
  assert.equal(elements["portal-link"].hidden, true);
});
