# Website signup delivery candidate

This SSD branch is a test candidate. The public signup CTA remains off. The New COO website source was not changed.

## What is implemented

- Stripe checkout and subscription reads use pinned Stripe API version `2025-03-31.basil`; the subscription period end comes from its single item.
- The signed `checkout.session.completed` handler validates the live/test mode, trial, Price, quantity, and terms, then commits the exact v1 signup and first subscription snapshot to D1 before returning success to Stripe. Both messages have deterministic IDs. An exact duplicate cannot create another delivery.
- The webhook opportunistically starts delivery after the commit. A separate every-minute Worker drains pending rows and recovers expired leases after crashes. Each attempt signs the exact stored body with a fresh HMAC timestamp. A snapshot waits for its signup receipt. Portal 429/5xx and network failures retry with backoff; terminal 400/401/409/422 responses stay in the operator queue as `rejected`.
- The post-checkout page queries a server-side status adapter. It verifies the Stripe Checkout Session, reads only a coarse portal status, and never exposes the delivery key or invitation token.

## Required setup before a test deploy

1. Create a dedicated **test** D1 database. Apply `migrations/0001_self_serve_delivery.sql` to it. Use a separate database for live mode.
2. Bind that database as `SIGNUP_DB` in the Cloudflare Pages project hosting the website Functions. Bind the same database to the scheduled Worker using a copy of `workers/signup-delivery/wrangler.example.toml` with the real database ID. Do not commit the ID or secrets to this repository.
3. Set matching test-only `NEXUS_SELF_SERVE_DELIVERY_URL` (the full HTTPS `/v1/platform/self-serve/events` URL), `NEXUS_SELF_SERVE_HMAC_KEY_ID`, and `NEXUS_SELF_SERVE_HMAC_SECRET_HEX` secrets on **both** Pages and the scheduled Worker. Match the portal's configured key and test Price IDs. The secret must be at least 32 bytes in lowercase hex.
4. Keep the portal's self-serve API and bridge feature flags off until the portal migration, release proof, and customer terms are approved. Enabling the website alone cannot complete signup.
5. Alert on `portal_deliveries.state='rejected'`, on oldest pending age, and on Worker errors. A rejected row requires an operator to inspect the reason, fix the cause, and deliberately reset it to `pending`; never silently drop it. Record the reset in the operations log.

For a test preview, run Wrangler from this repository root so it sees the
root `functions/` folder: `npx wrangler pages deploy amo-helix-nexus-landing --project-name amo-helix-website --branch=self-serve-test`.
Cloudflare's dashboard drag-and-drop of the static folder omits Pages Functions.

## Gaps before public signup

- This branch only sends the initial snapshot. Later Stripe subscription, invoice, plan, quantity, cancellation, and payment-state changes still need a durable revisioned projector and reconciliation service.
- The website needs an authorized Manage subscription handoff and verified-email cancellation recovery for customers who cannot sign in.
- The portal WorkOS invitation, Nexus Agent onboarding, Core/Pro boundary, full first-stop workflow, and separate-tenant proof remain to be run end to end.
- The website's plan copy, terms, privacy text, and trial cancellation terms need a product and legal review. The current CTA must remain disabled.

## Local proof

Run `node --test tests/*.test.mjs`. Tests use an in-memory SQLite adapter with the actual migration SQL to prove atomic storage, exact duplicate handling, retry after outage, and parent-before-snapshot delivery. This is local proof only; it is not a live Stripe, D1, WorkOS, or customer onboarding test.
