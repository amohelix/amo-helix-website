# Website signup delivery candidate

This SSD branch is a test candidate. The public signup CTA remains off. Nexus Tech reports a new isolated candidate for checked per-company Work target routing and a separate activation role, but it is disabled and has not been deployed. No migration or live tenant service is deployed, and new-tenant Work runtime and manager onboarding remain unproven. The active customer-work service does not yet expose the self-service intake route. Keep `tenant_activation_status` pending until the separately verified tenant-runtime activation receipt exists; do not infer it from intake acceptance, provider binding, or manager membership. No live signup or live onboarding is claimed.

## What is implemented

- Stripe checkout and subscription reads use pinned Stripe API version `2025-03-31.basil`; the subscription period end comes from its single item.
- The signed `checkout.session.completed` handler validates the live/test mode, trial, Price, quantity, and terms, then commits the exact v1 signup and first subscription snapshot to D1 before returning success to Stripe. Both messages have deterministic IDs. An exact duplicate cannot create another delivery.
- Signed `customer.subscription.created`, `updated`, `deleted`, `paused`, and `resumed`, plus `invoice.payment_failed`, `invoice.paid`, and `invoice.payment_succeeded` events fetch the current subscription, compare it with the durable last snapshot, and commit a strictly increasing per-subscription revision when its state changes. A pre-checkout event is acknowledged because the later verified checkout fetches the current state. The outbox chains revisions so the portal sees them in order.
- The webhook opportunistically starts delivery after the commit. A separate every-minute Worker drains pending rows and recovers expired leases after crashes. Each attempt signs the exact stored body with a fresh HMAC timestamp. A snapshot waits for its signup receipt. Portal 429/5xx and network failures retry with backoff; terminal 400/401/409/422 responses stay in the operator queue as `rejected`.
- The post-checkout page queries a server-side status adapter. It verifies the Stripe Checkout Session, reads only a coarse portal status, and never exposes the delivery key or invitation token. It requires `tenant_activation_status` (`pending` or `active`) in the v1 status response. Missing/invalid activation state stays in processing; signup receipt or manager identity alone never displays an active workspace. The page keeps invitation-sent distinct and says tenant activation is still underway.
- A 15-minute scheduled reconciliation reads current Stripe subscription state and creates a new snapshot when it differs from the durable revision; the worker also drains the outbox every minute. A snapshot lookup is available to the Portal over the existing website-to-Portal HMAC identity.
- An Access-protected operations page lists rejected or overdue deliveries without customer PII. Retry is same-origin, controlled, and recorded in a D1 audit table.
- A separate Portal-to-website HMAC endpoint is provisionally implemented for an authorized manager billing handoff. It verifies the delivered Portal reference and Stripe binding, checks the current Stripe subscription, rejects replayed nonces, then creates a Stripe Billing Portal session. The request/signature/replay contract is not frozen with Portal yet.
- Verified-email billing recovery uses keyed email digests, one-time codes, rate limits, and emails temporary Billing Portal links without returning them to the browser. Retention and support operations still require approval.
- Customer privacy and subscription terms are present as visibly marked prelaunch drafts. Their processor, retention, region, cancellation, and payment-failure statements still require owner/legal approval.
- Checkout explicitly collects a payment method for the 30-day trial and adds no onboarding fee, matching the internal trial spec. After a durable portal receipt, the delivery worker scrubs the stored message body, including the manager and company fields; it retains event identifiers and hashes for idempotency and status lookup. Pending and rejected bodies remain available for controlled recovery.

## Required setup before a test deploy

1. Create a dedicated **test** D1 database. Apply migrations `0001_self_serve_delivery.sql`, `0002_subscription_revisions.sql`, and `0003_billing_operations.sql` in order. Use a separate database for live mode.
2. Bind that database as `SIGNUP_DB` in the Cloudflare Pages project hosting the website Functions. Bind the same database to the scheduled Worker using a copy of `workers/signup-delivery/wrangler.example.toml` with the real database ID. Do not commit the ID or secrets to this repository.
3. Set matching test-only `NEXUS_SELF_SERVE_DELIVERY_URL` (the full HTTPS `/v1/platform/self-serve/events` URL), `NEXUS_SELF_SERVE_HMAC_KEY_ID`, and `NEXUS_SELF_SERVE_HMAC_SECRET_HEX` secrets on **both** Pages and the scheduled Worker. Match the portal's configured key and test Price IDs. The secret must be at least 32 bytes in lowercase hex.
4. Keep the portal's self-serve API and bridge feature flags off until the portal migration, release proof, and customer terms are approved. Enabling the website alone cannot complete signup.
5. Set `SELF_SERVE_SIGNUP_ENABLED=false` in both environments until the release gates pass. It must remain false in production while the active Portal service lacks the route and the signed end-to-end check has not passed.
6. Configure Cloudflare Access for `/billing-ops.html` and `/api/operator/*`; set `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`. Access JWTs are verified by the Functions as well as the route policy.
7. Configure `SIGNUP_RECOVERY_EMAIL_HMAC_SECRET_HEX`, `SIGNUP_RECOVERY_CODE_HMAC_SECRET_HEX`, and `NEXUS_BILLING_HMAC_KEY_ID`/`NEXUS_BILLING_HMAC_SECRET_HEX` as separate high-entropy secrets. Set `NEXUS_BILLING_HANDOFF_ENABLED=false` until Portal manager authentication, tenant authorization, the website's saved-binding comparison, and the frozen signature/replay contract all pass. Set `NEXUS_WORK_PORTAL_RETURN_URL` to the exact HTTPS Portal route. Configure Resend `RESEND_API_KEY` and `PILOT_REQUEST_FROM` for verified-email recovery. Keep all secrets distinct by environment and signing purpose.
8. Set and monitor `subscription_delivery_state.next_reconcile_at_ms` and `last_reconciliation_error`; alert on `portal_deliveries.state='rejected'`, oldest pending age, reconciliation errors, and Worker failures. A rejected row requires an operator to inspect the reason, fix the cause, and deliberately retry it; the transition is audited.

For a test preview, run Wrangler from this repository root so it sees the
root `functions/` folder: `npx wrangler pages deploy amo-helix-nexus-landing --project-name amo-helix-website --branch=self-serve-test`.
Cloudflare's dashboard drag-and-drop of the static folder omits Pages Functions.

## Remaining gates before public signup

- Nexus Tech must publish the self-service endpoint into the active customer-work service and provide the tested endpoint contract. The older staging intake/verifier is not evidence that the current hosted service accepts signup.
- Freeze and test the Portal-to-website Manage subscription request signature, body, and replay behavior with Nexus Tech. The implementation in this candidate is provisional.
- Run an actual website-generated signed message against the active Portal endpoint and verify durable acceptance, exact replay, tenant/workspace creation, manager invitation, and first manager review. Include outage, cancellation, payment-failure, seat-change, and recovery cases from the Portal acceptance plan.
- The Portal status response must provide `tenant_activation_status: "pending" | "active"`; `active` must be backed by a separate verified tenant-runtime activation receipt, never inferred from WorkOS membership. The website parser intentionally fails closed when this field is absent or invalid.
- Configure Stripe test webhook events, then run checkout-to-manager-review in test mode. Verify Dashboard Billing Portal cancellation settings match the customer terms, including trial cancellation timing.
- Approve live prices, feature matrix, customer terms, privacy notice, processor/region/retention facts, and support operations. The public CTA remains disabled until these gates pass.

## Local proof

Run `node --test tests/*.test.mjs`. Tests use an in-memory SQLite adapter with the website migrations to prove atomic storage, exact duplicate handling, retry after outage, parent-before-snapshot delivery, revision chaining, a signed subscription webhook, default-closed signup, and Access-protected operator retry/audit. This is local proof only; it is not a live Stripe, D1, active Portal endpoint, WorkOS, or customer onboarding test.
