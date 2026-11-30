import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const html = readFileSync(new URL("../amo-helix-nexus-landing/started.html", import.meta.url), "utf8");

test("Work Portal link is hidden until the verified status adapter reports manager_active", () => {
  assert.match(html, /id="portal-link"[^>]*href="https:\/\/work\.amohelix\.com\/"[^>]*hidden/);
  assert.match(html, /portalLink\.hidden\s*=\s*data\.status\s*!==\s*"manager_active"/);
});

test("pending invitation copy does not claim the company workspace is ready", () => {
  assert.match(html, /invitation_sent:[^\n]*confirms invitation delivery only/);
  assert.match(html, /needs_attention:[^\n]*activation needs attention and is not complete/);
});
