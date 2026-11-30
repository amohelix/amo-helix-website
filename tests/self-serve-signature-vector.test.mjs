import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { signedHeaders } from "../functions/lib/self-serve-delivery.js";

const vector = JSON.parse(readFileSync(new URL("./fixtures/SELF_SERVE_SIGNATURE_VECTOR_V1.json", import.meta.url), "utf8"));

test("website signedHeaders matches the frozen Portal v1 HMAC vector", async () => {
  const messageId = JSON.parse(vector.body).message_id;
  const actual = await signedHeaders(vector.body, messageId, {
    keyId: vector.headers["x-nexus-key-id"],
    secretHex: vector.key_hex,
  }, vector.timestamp, vector.method, vector.path);
  assert.deepEqual(actual, vector.headers);
});
