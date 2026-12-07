# Website signup delivery candidate

This SSD branch is a test candidate. The public signup CTA remains off. Nexus Tech reports a new isolated candidate for checked per-company Work target routing and a separate activation role, but it is disabled and has not been deployed. No migration or live tenant service is deployed, and new-tenant Work runtime and manager onboarding remain unproven. The active customer-work service does not yet expose the self-service intake route. Keep `tenant_activation_status` pending until the separately verified tenant-runtime activation receipt exists; do not infer it from intake acceptance, provider binding, or manager membership. No live signup or live onboarding is claimed.

## Hosted preview checkpoint, 2026-11-30

- Draft website PR #7 at `d41828c` passed its read-only GitHub Actions signup-contract job (46 tests) and Cloudflare Pages preview deployment.
- The exact preview `https://f557c566.amo-helix-website.pages.dev` served `/` and `/start` as HTML 200. Its `/api/plans` returned JSON 503, `Online trial signup is not available yet.` An invalid checkout reference returned JSON 400 from `/api/signup-status`. These checks prove that the preview runs Pages Functions and keeps trial signup closed; they do not exercise Stripe Checkout, D1 delivery, or a Portal tenant.
- `api-staging.amohelix.com/v1/session` still returned HTML 500. The company Google Cloud CLI identity required reauthentication, and the Cloudflare CLI was not authenticated in this workspace. No preview secrets, D1 binding, staging migration, or tenant activation were changed for this checkpoint.

Later on November 30, Nexus Tech identified the deleted staging VPC from Cloud
Run logs, restored the network and affected default revisions, and verified
`api-staging.amohelix.com/v1/session` returned application JSON 401. This
clears the earlier HTTP 500 gate only. The separate self-service intake/status
services, tenant activation job, and fresh-company Work runtime are still not
hosted; the website preview keeps signup closed. Cloudflare Wrangler is not
authenticated in the current workspace.

## What is implemented

- Stripe checkout and subscription reads use pinned Stripe API version `2025-03-31.basil`; the subscription period end comes from its single item.
- The signed `checkout.session.completed` handler validates the live/test mode, trial, Price, quantity, and terms, then commits the exact v1 signup and first subscription snapshot to D1 before returning success to Stripe. Both messages have deterministic IDs. An exact duplicate cannot create another delivery.
- Signed `customer.subscription.created`, `updated`, `deleted`, `paused`, and `resumed`, plus `invoice.payment_failed`, `invoice.paid`, and `invoice.payment_succeeded` events fetch the current subscription, compare it with the durable last snapshot, and commit a strictly increasing per-subscription revision when its state changes. A pre-checkout event is acknowledged because the later verified checkout fetches the current state. The outbox chains revisions so the portal sees them in order.
- The webhook opportunistically starts delivery after the commit. A separate every-minute Worker drains pending rows and recovers expired leases after crashes. Each attempt signs the exact stored body with a fresh HMAC timestamp. A snapshot waits for its signup receipt. Portal 429/5xx and network failures retry with backoff; terminal 400/401/409/422 responses stay in the operator queue as `rejected`.
- The post-checkout page queries a server-side status adapter. It verifies the Stripe Checkout Session, reads only a coarse portal status, and never exposes the delivery key or invitation token. It requires `tenant_activation_status` (`pending`, `active`, or `needs_attention`) in the v1 status response. Missing/invalid activation state stays in processing; signup receipt or manager identity alone never displays an active workspace. `needs_attention` displays support-needed and never implies readiness. The page keeps invitation-sent distinct and says tenant activation is still underway.
- A 15-minute scheduled reconciliation reads current Stripe subscription state and creates a new snapshot when it differs from the durable revision; the worker also drains the outbox every minute. A snapshot lookup is available to the Portal over the existing website-to-Portal HMAC identity.
- An Access-protected operations page lists rejected or overdue deliveries without customer PII. Retry is same-origin, controlled, and recorded in a D1 audit table.
- When the portal rejects a signup before issuing a receipt, the customer status page shows a `WEB-` support reference derived from the exact opaque delivery message ID listed in the operator queue. This lets support find the failed delivery without exposing manager or company details in the status response.
- A separate Portal-to-website HMAC endpoint is provisionally implemented for an authorized manager cancellation handoff. It verifies the delivered Portal reference and Stripe binding, checks the current Stripe subscription, rejects replayed nonces, then creates a Stripe `subscription_cancel` flow for that exact subscription with the selected end-of-period or immediate configuration. It checks the returned session's customer, configuration, live/test mode, flow type, and return route before exposing its short-lived URL. General plan, seat, and payment management remain unimplemented. The exact request signature bytes are frozen in `tests/fixtures/SELF_SERVE_BILLING_SIGNATURE_VECTOR_V1.json` and checked against the Portal producer. Nonce replay and response behavior still require hosted cross-service proof.
- Verified-email billing recovery uses keyed email digests, one-time codes, rate limits, and emails two scoped cancellation links per eligible subscription without returning them to the browser. Retention and support operations still require approval.
- Customer privacy and subscription terms are present as visibly marked prelaunch drafts. Their processor, retention, region, cancellation, and payment-failure statements still require owner/legal approval.
- Checkout explicitly collects a payment method for the 30-day trial and adds no onboarding fee, matching the internal trial spec. After a durable portal receipt, the delivery worker scrubs the stored message body, including the manager and company fields; it retains event identifiers and hashes for idempotency and status lookup. Pending and rejected bodies remain available for controlled recovery.

## Required setup before a test deploy

1. Create a dedicated **test** D1 database. Apply migrations `0001_self_serve_delivery.sql`, `0002_subscription_revisions.sql`, and `0003_billing_operations.sql` in order. Use a separate database for live mode.
2. Bind that database as `SIGNUP_DB` in the Cloudflare Pages project hosting the website Functions. Bind the same database to the scheduled Worker using a copy of `workers/signup-delivery/wrangler.example.toml` with the real database ID. Do not commit the ID or secrets to this repository.
3. Set matching test-only `NEXUS_SELF_SERVE_DELIVERY_URL` (the full HTTPS `/v1/platform/self-serve/events` URL), `NEXUS_SELF_SERVE_HMAC_KEY_ID`, and `NEXUS_SELF_SERVE_HMAC_SECRET_HEX` secrets on **both** Pages and the scheduled Worker. Match the portal's configured key and test Price IDs. The secret must be at least 32 bytes in lowercase hex.
4. Set `NEXUS_SELF_SERVE_STATUS_URL` independently to the HTTPS status endpoint prefix ending in `/v1/platform/self-serve/signups`. The website does not derive the status host from the intake URL; deploy the status duty separately with its read-only data access and v1 signed request verifier. Keep `tenant_activation_status` at `pending` until verified runtime activation proof.
5. Keep the portal's self-serve API and bridge feature flags off until the portal migration, release proof, and customer terms are approved. Enabling the website alone cannot complete signup.
6. Set `SELF_SERVE_SIGNUP_ENABLED=false` in both environments until the release gates pass. It must remain false in production while the active Portal service lacks the route and the signed end-to-end check has not passed.
7. Configure Cloudflare Access for `/billing-ops.html` and `/api/operator/*`; set `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`. Access JWTs are verified by the Functions as well as the route policy.
8. Configure `SIGNUP_RECOVERY_EMAIL_HMAC_SECRET_HEX`, `SIGNUP_RECOVERY_CODE_HMAC_SECRET_HEX`, and `NEXUS_BILLING_HMAC_KEY_ID`/`NEXUS_BILLING_HMAC_SECRET_HEX` as separate high-entropy secrets. Set `NEXUS_BILLING_HANDOFF_ENABLED=false` until Portal manager authentication, tenant authorization, the website's saved-binding comparison, and the frozen signature/replay contract all pass. Set `NEXUS_WORK_PORTAL_RETURN_URL` to the exact HTTPS Portal route. Set distinct `STRIPE_BILLING_PORTAL_PERIOD_END_CONFIGURATION_ID` and `STRIPE_BILLING_PORTAL_IMMEDIATE_CONFIGURATION_ID` values (`bpc_...`) in the same Stripe mode as the subscription. Inspect both configurations in Stripe: verify their `subscription_cancel.mode`, other enabled features, and customer-facing copy. Source validation of IDs does not verify configuration contents. Configure Resend `RESEND_API_KEY` and `PILOT_REQUEST_FROM` for verified-email recovery. Keep all secrets distinct by environment and signing purpose.
9. Set and monitor `subscription_delivery_state.next_reconcile_at_ms` and `last_reconciliation_error`; alert on `portal_deliveries.state='rejected'`, oldest pending age, reconciliation errors, and Worker failures. A rejected row requires an operator to inspect the reason, fix the cause, and deliberately retry it; the transition is audited.

## Public pilot-form abuse protection

The legacy public `/api/pilot-request` form must not send email until the
Cloudflare Pages project has a Turnstile site key and secret configured, and a
dedicated D1 binding named `PILOT_REQUESTS_DB`. Register each public hostname
used by the site in Turnstile; the server verifies the token's hostname and
`pilot_request` action. The route limits requests to five per source IP per UTC
hour, stores leads in D1, and fails closed if verification or the D1 binding is
unavailable. It sends one internal notification only after verification and no
longer emails the address typed into the form. Configure and verify these items
in the Pages test environment first, then schedule any production change
separately. Source edits do not change production settings.

For a test preview, run Wrangler from this repository root so it sees the
root `functions/` folder: `npx wrangler pages deploy amo-helix-nexus-landing --project-name amo-helix-website --branch=self-serve-test`.
Cloudflare's dashboard drag-and-drop of the static folder omits Pages Functions.

## Public signup acceptance checklist

### Implemented in the website candidate (source only)

- [x] Collect Core/Pro, technician seat count, company and manager details; create Stripe Checkout with a 30-day trial, monthly per-seat billing, and no onboarding fee.
- [x] Validate Stripe webhook signature, mode, plan/Price, trial, terms, and quantity. Persist the signed v1 signup and subscription snapshot in the durable outbox; retry safely and reconcile current Stripe state.
- [x] Carry `technician_count` as both the Stripe line-item quantity and Portal signup field. Portal enforces the purchased seat limit; that candidate is not deployed.
- [x] Keep signup closed by default. Verify the checkout reference before showing status; use a separately configured signed status URL. Show processing, pending activation, invitation-sent, active, or needs-attention accurately. Show the fixed Work Portal link only after manager activation and explicit `tenant_activation_status: "active"`.
- [x] Keep the Billing Portal handoff disabled by default; provide an authenticated operator queue and candidate verified-email recovery path.

### Still unproven in hosted acceptance

- [ ] Website-generated signed POST reaches the active Portal intake service, with durable acceptance, exact replay, and failure recovery.
- [ ] Fresh Core and Pro customers receive WorkOS invitations and enter their own verified tenant runtime. The signed-in Nexus Agent completes plan-specific onboarding from persistent saved state.
- [ ] Pro manager configures the company, invites a technician, dispatches a stop; technician completes and syncs it; manager reviews it. Verify seat enforcement, tenant isolation, and Core/Pro boundaries.
- [ ] Trial conversion/cancellation, payment failure/recovery, seat changes, and Billing Portal behavior pass in Stripe test mode; live prices and Billing Portal cancellation configuration are verified.

### External dependencies and launch blockers

- [ ] Nexus Tech: compose and deploy the signed intake and separate read-only status services; the status response must use the v1 signed GET path and `tenant_activation_status: "pending" | "active" | "needs_attention"`. Emit `active` only with a matching checked tenant route and routed setup receipt; suspended routes return `needs_attention`.
- [ ] Nexus Tech: investigate and resolve the Portal staging API `/health` HTTP 500 before hosted signup acceptance. Root cause is currently unestablished; local Portal tests and a Cloudflare preview check do not establish service health or tenant activation.
- [ ] Nexus Tech: deploy and prove the hosted activation job using the source-only company Cloud SQL Client IAM and `RestrictedTenantProvisioner` (commits `611d3b3a`, `184c9953`), then verify WorkOS invitation, per-company runtime/route activation, the source-composed manager onboarding route/panel, Nexus Agent plan-aware setup, and technician seat enforcement. These IAM/provisioning sources do not count as tenant creation or activation evidence. Verify `technician_seat_limit` comes from the same current-subscription entitlement revision. The source profile-save action is manager-confirmed, tenant-scoped, and audited; it is not hosted/proven. Portal source commit `cc0b2513` adds a manager-confirmed organization-guidance action that uses the tenant-scoped audited knowledge command and confirms completion only after the onboarding read reports `organization_knowledge=true`. Portal source commit `e1d94a0d` adds a manager-confirmed technician invitation step using the licensed, retry-safe manager invitation command; sending the invite leaves `active_technician` pending until the saved onboarding check confirms an active technician. Portal SSD source commit `3b717bda` makes the Pro manager site form require a nonblank service address and valid timezone, matching the saved `customer_site` check. Portal SSD source commit `7899c112` adds a bounded, read-only “Ask Nexus about setup” path using the verified company snapshot; it gates Pro controls for Core and leaves writes to manager-confirmed controls. It is not a general AI manager assistant. These actions/forms are source-only and not hosted/proven. The manager onboarding response has nine checks: Core setup readiness uses company profile, manager-approved organization knowledge, active technician, and field app; Pro adds customer/site, policy, and published template. Portal UI derives setup readiness; it is not an API response field. Dispatch and synced/reviewed-stop checks are separate Pro workflow evidence, not setup-readiness prerequisites. No separate onboarding receipt exists; other Agent actions still need implementation/proof. Source-only Portal candidates do not count as hosted acceptance.
- [ ] Stripe/AMO Helix: configure separate test/live webhooks and prices, confirm live pricing, and verify cancellation/payment-failure settings.
- [ ] AMO Helix/Cloudflare: configure D1 migrations, delivery Worker, separate `NEXUS_SELF_SERVE_STATUS_URL`, secrets, Access policy, monitoring, and reviewed legal/privacy/support policies.

The public CTA stays disabled until every hosted Core and Pro acceptance item passes. Local tests and signed-vector compatibility are code-level checks only; they do not establish a live customer journey.

## Local proof

Run `node --test tests/*.test.mjs`. Tests use an in-memory SQLite adapter with the website migrations to prove atomic storage, exact duplicate handling, retry after outage, parent-before-snapshot delivery, revision chaining, a signed subscription webhook, default-closed signup, and Access-protected operator retry/audit. This is local proof only; it is not a live Stripe, D1, active Portal endpoint, WorkOS, or customer onboarding test.
