import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { deliverOne, drainDue, storeVerifiedCheckout } from "../functions/lib/self-serve-delivery.js";

function database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../migrations/0001_self_serve_delivery.sql", import.meta.url), "utf8"));
  const db = {
    prepare(sql) {
      return {
        bind(...params) {
          return {
            all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
            first: async () => sqlite.prepare(sql).get(...params),
            run: async () => { const info = sqlite.prepare(sql).run(...params); return { meta: { changes: info.changes } }; },
          };
        },
      };
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) { sqlite.exec("ROLLBACK"); throw error; }
    },
  };
  return { db, sqlite };
}

const event = { id: "evt_Test123", type: "checkout.session.completed", livemode: false, data: { object: { id: "cs_Test123" } } };
const signup = {
  signup_attempt_id: "4511e24a-e99a-4c70-93f4-c7b309842711",
  company_name: "Example Company", manager_name: "Taylor Example", manager_email: "taylor@example.com",
  plan: "nexus_pro", technician_count: 3, terms_acceptance_version: "terms-v1",
  stripe_checkout_session_id: "cs_Test123", stripe_customer_id: "cus_Test123",
  stripe_subscription_id: "sub_Test123", stripe_price_id: "price_Pro123",
  subscription_status: "trialing", trial_start_epoch: 1790000000,
  trial_end_epoch: 1792592000, current_period_end_epoch: 1792592000,
  cancel_at_period_end: false, cancel_at_epoch: null, pause_collection: null,
};

test("verified checkout stores signup and first snapshot atomically, once", async () => {
  const { db, sqlite } = database();
  const first = await storeVerifiedCheckout(db, event, signup, 1000);
  assert.equal(first.duplicate, false);
  const second = await storeVerifiedCheckout(db, event, signup, 2000);
  assert.equal(second.duplicate, true);
  assert.equal(first.messageId, second.messageId);
  const rows = sqlite.prepare("SELECT * FROM portal_deliveries ORDER BY kind").all();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].message_id, first.messageId);
  assert.equal(JSON.parse(rows[1].message_json).subscription.source_revision, 1);
  assert.equal(rows[1].parent_message_id, first.messageId);
  assert.equal(sqlite.prepare("SELECT latest_revision FROM subscription_delivery_state").get().latest_revision, 1);
  await assert.rejects(storeVerifiedCheckout(db, { ...event, livemode: true }, signup, 3000), /stripe_event_conflict/);
});

test("outage retries the exact signup body, then unlocks its snapshot", async () => {
  const { db, sqlite } = database();
  const { messageId } = await storeVerifiedCheckout(db, event, signup, 1000);
  const env = { SIGNUP_DB: db, NEXUS_SELF_SERVE_DELIVERY_URL: "https://portal.example/v1/platform/self-serve/events",
    NEXUS_SELF_SERVE_HMAC_KEY_ID: "test-key", NEXUS_SELF_SERVE_HMAC_SECRET_HEX: "ab".repeat(32) };
  let bodyBeforeLostReceipt;
  const first = await deliverOne(env, messageId, { now: () => 1000, fetcher: async (_url, request) => {
    bodyBeforeLostReceipt = request.body;
    throw new Error("portal committed but receipt was lost");
  } });
  assert.equal(first.state, "pending");
  assert.equal(sqlite.prepare("SELECT attempts FROM portal_deliveries WHERE message_id=?").get(messageId).attempts, 1);
  assert.deepEqual(await drainDue(env, { now: () => 1001, fetcher: async () => { throw new Error("not due"); } }), []);
  const snapshotId = sqlite.prepare("SELECT message_id FROM portal_deliveries WHERE kind='subscription.snapshot'").get().message_id;
  assert.equal((await deliverOne(env, snapshotId, { now: () => 6000 })).state, "not_due");
  const deliveredBodies = [];
  const fetcher = async (_url, request) => {
    deliveredBodies.push(request.body);
    assert.equal(request.headers["idempotency-key"], JSON.parse(request.body).message_id);
    assert.match(request.headers["x-nexus-signature"], /^v1=[a-f0-9]{64}$/);
    return new Response(JSON.stringify({ schema_version: 1, status: "accepted", reference_id: `ref_${"a".repeat(48)}` }), { status: 202 });
  };
  const results = await drainDue(env, { now: () => 6000, fetcher });
  assert.equal(results[0].state, "delivered");
  assert.equal(results[1].state, "delivered");
  assert.equal(deliveredBodies.length, 2);
  assert.equal(deliveredBodies[0], bodyBeforeLostReceipt);
  assert.equal(JSON.parse(deliveredBodies[0]).kind, "signup.checkout_verified");
  assert.equal(JSON.parse(deliveredBodies[1]).kind, "subscription.snapshot");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM portal_deliveries WHERE state='delivered'").get().count, 2);
});
