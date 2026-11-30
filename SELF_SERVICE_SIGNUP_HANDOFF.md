# Nexus self-service signup handoff

This contract connects the AMO Helix website signup and Stripe checkout to the Nexus Work Portal. The marketing site owns signup fields and Stripe Checkout. The Work Portal owns customer organization provisioning, manager invitation, and all remaining Nexus-assisted onboarding after the manager accepts the invitation.

This document records the website's proposed request shape. It is not yet the agreed production contract. Nexus Tech and the COO website task must confirm authenticated intake, durable delivery, lifecycle events, status lookup, and recovery behavior before the draft PR is made ready or merged.

## Customer sequence

1. Customer visits `amohelix.com` and chooses Start free trial.
2. Customer selects Nexus Core or Nexus Pro, enters technician seats, company name, manager name, and manager work email.
3. Website creates a Stripe subscription checkout with a 30-day trial, the selected per-technician Price, the exact seat quantity, and no onboarding fee.
4. After successful checkout, Stripe sends `checkout.session.completed` to the website webhook.
5. Website verifies the Stripe signature and retrieves the current subscription. It validates the selected plan Price ID, quantity, trial status, and 30-day trial duration.
6. Website sends an authenticated, idempotent signup event to the Work Portal provisioning endpoint.
7. Portal provisions the company workspace and queues the initial manager invitation. The website success page asks the customer to watch for that invitation.
8. After accepting the invitation, the manager enters the Work Portal. The Nexus agent completes the remaining company setup, including company workflow, work orders, inventory, technician invitations, and app access.

The customer authorizes the subscription through Stripe Checkout. The manager invitation arrives only after checkout completion has been verified and the Portal has accepted the provisioning event. The current website success page is provisional until the Portal reports a durable provisioning status and recovery path.

## Server-authoritative plan feature matrix

The website's plan descriptions must match `commercial-nexus/src/commercial_nexus/product_entitlements.py`:

| Nexus Core | Nexus Pro adds |
|---|---|
| Nexus Talk | Work dispatch |
| Knowledge capture, categorization, and approval | Assigned work |
| Organization-wide memory retrieval and organization briefs | Ticket briefs and ticket-level memory retrieval |
|  | Work execution, evidence capture, submission, and manager work review |

Knowledge approval in Core and manager review of submitted field work in Pro are separate entitlements. The website must not describe field-work capture, evidence, submission, or manager work review as Core features.

The `$29` Core and `$49` Pro amounts in the internal trial spec are sandbox values only. Production pricing must come from the configured live Stripe Price objects after approval; the website must not hard-code those sandbox amounts as live prices.

## Website to Portal request

The website sends a JSON `POST` to the configured `NEXUS_ONBOARDING_WEBHOOK_URL` with:

```json
{
  "event_id": "evt_...",
  "event_type": "checkout.session.completed",
  "signup": {
    "signup_attempt_id": "UUID",
    "company_name": "Example Service Company",
    "manager_name": "Taylor Example",
    "manager_email": "taylor@example.com",
    "plan": "nexus_core",
    "technician_count": 5,
    "onboarding_fee_cents": 0,
    "terms_acceptance_version": "website_self_service_v1",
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

Headers:

- `Authorization: Bearer <NEXUS_ONBOARDING_WEBHOOK_SECRET>`
- `Idempotency-Key: <Stripe event ID>`
- `Content-Type: application/json`

Portal should verify the shared secret, validate the fixed plan/price/seat schema, persist the event ID, and apply the operation idempotently. Return 2xx only after the organization and manager invitation are durably accepted/queued. Return 5xx for temporary failures so Stripe retries. Never create a second tenant or invitation when Stripe retries the same event.

Portal owns creating and binding the WorkOS organization, customer tenant, and initial manager membership/invitation. Portal onboarding should begin only when the manager accepts the invitation. The Work Portal agent then uses its authenticated, tenant-scoped tools for the remaining setup. The website never receives WorkOS tokens or Portal administrative credentials.

## Expected website configuration

- `SIGNUP_SITE_ORIGIN`
- `STRIPE_SECRET_KEY`
- `STRIPE_PRICE_ID_NEXUS_CORE`
- `STRIPE_PRICE_ID_NEXUS_PRO`
- `STRIPE_WEBHOOK_SECRET`
- `NEXUS_ONBOARDING_WEBHOOK_URL`
- `NEXUS_ONBOARDING_WEBHOOK_SECRET`

Use separate values for Stripe test and live mode. The production site should not enable signup until the customer privacy notice and reviewed subscription terms describe the fields, Stripe billing/trial, Portal invitation, and subsequent processing.
