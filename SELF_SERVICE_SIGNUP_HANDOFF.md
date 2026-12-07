# Website to Work Portal signup contract

Status: proposed v1 interface, coordinated with Nexus Tech. The Portal endpoint, website delivery worker, status adapter, Stripe live prices, and end-to-end flow are not yet production-ready. Keep PR #7 in draft and keep the live website on “Request a pilot” until the internal checkout-to-manager-review test passes.

The detailed Portal contract is maintained in Nexus Tech's `docs/SELF_SERVE_WORK_PORTAL_HANDOFF_V1.md`. This file records the website's responsibilities and the fields the website must send.

## Customer flow and ownership

1. Website collects Core or Pro, technician seats, company name, manager name, and manager work email.
2. Website creates Stripe Checkout server-side using an allowlisted recurring monthly Price, a 30-day trial, and the selected technician quantity. It creates no onboarding fee.
3. After checkout, the website verifies Stripe's signature, fetches current Stripe subscription state, validates the Price, quantity, environment, and trial terms, then durably records the event before acknowledging Stripe.
4. A website delivery worker sends the signed v1 message to the Portal. The Portal durably accepts the message, creates one tenant intent, and queues organization creation and the manager invitation.
5. After accepting the Work Portal invitation, the manager signs in and works with Nexus Agent to complete company setup within the plan and seat limit.

The website owns public signup, Stripe checkout, webhook intake, current subscription snapshots, retries, customer-safe setup status, and Stripe billing lifecycle. Nexus Tech owns the Portal endpoint, tenant provisioning, invitation lifecycle, plan/seat enforcement, Work Portal onboarding, and Nexus Agent.

## Server-authoritative feature matrix

Source: `commercial-nexus/src/commercial_nexus/product_entitlements.py`.

| Nexus Core | Nexus Pro adds |
|---|---|
| Nexus Talk | Work dispatch |
| Knowledge capture, categorization, and approval | Assigned work |
| Organization-wide memory retrieval and organization briefs | Ticket briefs and ticket-level memory retrieval |
|  | Work execution, evidence capture, submission, and manager work review |

Knowledge approval in Core and manager review of submitted field work in Pro are separate entitlements. Core copy must not promise dispatch, assigned work, work evidence/submission, or manager work review.

## Proposed v1 Portal messages

The exact signed schema and status lifecycle are defined in the Nexus Tech handoff contract. The initial signup message is:

```json
{
  "schema_version": 1,
  "kind": "signup.checkout_verified",
  "message_id": "UUID",
  "stripe_event_id": "evt_...",
  "stripe_event_type": "checkout.session.completed",
  "livemode": false,
  "signup": {
    "signup_attempt_id": "UUID",
    "company_name": "Example Service Company",
    "manager_name": "Taylor Example",
    "manager_email": "taylor@example.com",
    "plan": "nexus_core",
    "technician_count": 5,
    "terms_acceptance_version": "reviewed_terms_version",
    "stripe_checkout_session_id": "cs_...",
    "stripe_customer_id": "cus_...",
    "stripe_subscription_id": "sub_...",
    "stripe_price_id": "price_...",
    "subscription_status": "trialing",
    "trial_start_epoch": 1790000000,
    "trial_end_epoch": 1792592000
  }
}
```

No onboarding-fee field is sent. Follow-up `subscription.snapshot` messages carry current plan, seat count, subscription state, trial end, and a durable per-subscription source revision. The website must process state changes idempotently and not rely on Stripe event arrival order.

## Signed delivery and customer status

- Endpoint: `POST /v1/platform/self-serve/events`.
- Sign each delivery attempt with HMAC-SHA256 over the versioned method/path/timestamp/body-hash string specified in the Nexus Tech v1 contract. Keep a stable message ID and body across retries; refresh the timestamp and signature for each attempt.
- Authenticate with a dedicated key ID and secret for each environment. Keep both out of browser code and logs.
- Persist the Stripe event before acknowledging Stripe. Retry transient portal failures from a durable worker; expose permanent failures to an operator for recovery.
- Treat the Portal's `202 accepted` or exact-replay `200` response as durable receipt. Store its opaque `reference_id` against the Stripe Checkout Session.
- The success page must verify the Checkout Session server-side, then display only the Portal's coarse status and non-PII support reference. It must never display a manager email, WorkOS ID, invitation URL, service key, or Stripe secret.
- Customer-safe states are `accepted`, `organization_pending`, `invitation_pending`, `invitation_sent`, `manager_active`, and `needs_attention`. Provide a recovery/support path for `needs_attention`; do not leave an endless “setting up” message.

## Pricing and release gates

The `$29` Core and `$49` Pro amounts documented in the internal trial spec are sandbox values, not approved live prices. `/api/plans` reads the active configured Stripe Price records and labels test-mode amounts as sandbox. Confirm actual live Price IDs and amounts in Stripe before presenting them as live prices or enabling live Checkout.

Before the live CTA changes from “Request a pilot” to “Start free trial,” complete:

- Reconcile every plan description with the server feature matrix above.
- Confirm approved live Core and Pro prices, billing period, trial start/end, cancellation behavior, and seat-change behavior.
- Publish customer-ready privacy notice and subscription terms with an approved version recorded in checkout metadata.
- Implement the Portal v1 intake and status/recovery endpoints; implement durable website storage and retries.
- Exercise duplicate events, portal outages/timeouts, invitation failures, cancellations, payment failures/recovery, and seat/plan changes.
- Complete an internal checkout-to-manager-review flow and verify tenant, entitlement, and seat enforcement.
