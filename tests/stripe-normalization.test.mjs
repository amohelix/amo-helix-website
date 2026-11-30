import assert from "node:assert/strict";
import test from "node:test";
import { normalizedSignup } from "../functions/api/stripe-webhook.js";

const env = { STRIPE_SECRET_KEY: "sk_test_example", STRIPE_PRICE_ID_NEXUS_PRO: "price_Pro123" };
const session = {
  id: "cs_Test123", client_reference_id: "4511e24a-e99a-4c70-93f4-c7b309842711",
  customer: "cus_Test123", subscription: "sub_Test123",
  metadata: {
    signup_attempt_id: "4511e24a-e99a-4c70-93f4-c7b309842711",
    company_name: "Example Company", manager_name: "Taylor Example",
    manager_email: "taylor@example.com", plan: "nexus_pro",
    technician_count: "3", terms_acceptance_version: "terms-v1",
  },
};
const subscription = {
  customer: "cus_Test123", status: "trialing", trial_start: 1790000000,
  trial_end: 1792592000, cancel_at_period_end: false, cancel_at: null,
  pause_collection: null,
  items: { data: [{ quantity: 3, current_period_end: 1792592000,
    price: { id: "price_Pro123", active: true, livemode: false,
      currency: "usd", recurring: { interval: "month", interval_count: 1 } } }] },
};

test("signup normalizes pinned item period and cancellation into portal v1", () => {
  const signup = normalizedSignup(session, subscription, env);
  assert.ok(signup);
  assert.equal(signup.current_period_end_epoch, 1792592000);
  assert.equal(signup.cancel_at_epoch, null);
  assert.equal(signup.pause_collection, null);
  assert.equal(signup.technician_count, 3);
  const ending = normalizedSignup(session, {
    ...subscription, cancel_at_period_end: true, cancel_at: 1792592000,
  }, env);
  assert.equal(ending.cancel_at_epoch, 1792592000);
  const pausedBilling = normalizedSignup(session, {
    ...subscription, pause_collection: { behavior: "void", resumes_at: null },
  }, env);
  assert.deepEqual(pausedBilling.pause_collection,
    { behavior: "void", resumes_at_epoch: null });
});

test("legacy subscription period and malformed pause state are rejected", () => {
  const legacy = structuredClone(subscription);
  delete legacy.items.data[0].current_period_end;
  legacy.current_period_end = 1792592000;
  assert.equal(normalizedSignup(session, legacy, env), null);
  assert.equal(normalizedSignup(session, {
    ...subscription, pause_collection: { behavior: "unknown", resumes_at: null },
  }, env), null);
});
