# AMO Helix Website

A responsive, dependency-free landing page for **Nexus by AMO Helix**.

## What is included

- Branded responsive homepage
- 15-second AMO Helix intro film
- Voice AI product demonstration
- Configurable industry examples
- Human-review and governance positioning
- Self-service Nexus Core and Pro trial entry
- Technician-seat calculation and Stripe Checkout session creation
- Stripe webhook handoff for verified trial subscriptions and Work Portal invitations
- Mobile navigation
- Accessibility basics and reduced-motion support
- Public TestFlight synthetic-staging pilot privacy notice at `/privacy`
- Favicons and brand imagery

## Preview locally

Open `index.html` directly, or run a local server:

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080`.

## Deploy to Cloudflare Pages

Authoritative Cloudflare Pages project: **amo-helix-website**.

1. Upload this folder to a Git repository, or use Cloudflare Pages direct upload.
2. Framework preset: **None**.
3. Build command: leave blank.
4. Output directory: `/`.
5. Connect your domain after deployment.

## Self-service trial and Work Portal handoff

The public signup page is `/start`. It collects the plan, technician seat count, company name, and manager name/email. `/api/start-trial` creates a Stripe Checkout subscription with a 30-day trial and a monthly per-technician price. The site does not collect card details.

When Stripe reports `checkout.session.completed`, `/api/stripe-webhook` verifies the signature, looks up the subscription, and checks the selected price, technician quantity, and trial length. It then calls the configured Nexus Work Portal provisioning endpoint. The Portal service must create the company workspace and manager invitation idempotently before returning success. Nexus handles the rest of company setup in the Work Portal after the manager accepts the invitation.

Configure these Cloudflare Pages secrets/variables separately for test and live environments:

- `SIGNUP_SITE_ORIGIN`: exact HTTPS origin for that environment; production is `https://amohelix.com`.
- `STRIPE_SECRET_KEY`: Stripe secret key for the matching environment.
- `STRIPE_PRICE_ID_NEXUS_CORE`: recurring per-technician Core price.
- `STRIPE_PRICE_ID_NEXUS_PRO`: recurring per-technician Pro price.
- `STRIPE_WEBHOOK_SECRET`: endpoint signing secret for `/api/stripe-webhook`.
- `NEXUS_ONBOARDING_WEBHOOK_URL`: HTTPS Portal/API endpoint that consumes the verified signup handoff.
- `NEXUS_ONBOARDING_WEBHOOK_SECRET`: shared secret for that Portal endpoint.

Stripe must send `checkout.session.completed` events to `https://amohelix.com/api/stripe-webhook` in production. Keep test and live keys, Price IDs, and webhook secrets separated. The Portal endpoint must deduplicate the `Idempotency-Key` Stripe event ID and retry safely. If it returns a failure, the website webhook returns 503 so Stripe retries delivery.

The `/started` page tells the customer to watch for the Work Portal invitation. The page does not provision accounts itself; the verified webhook handoff does.

The older pilot-request API and private request inbox are retained for access to historical inquiries. They are not linked from the public customer journey.

### Launch gates

- Configure and verify Stripe test-mode Prices with the agreed monthly amounts, trial behavior, and no onboarding fee.
- Implement and configure the Work Portal provisioning endpoint and manager invitation lifecycle.
- Replace the existing TestFlight-only privacy notice with a customer signup/privacy notice and publish reviewed subscription terms.
- Verify checkout, webhook retry/idempotency, manager invitation, and Portal onboarding end to end before enabling the live CTA.

## Privacy notice route

The publication-ready source for the limited TestFlight synthetic-staging
pilot notice is the standalone `privacy.html` file. Cloudflare Pages serves
that file directly at the extensionless `/privacy` route. `_redirects`
canonicalizes `/privacy/` and both legacy `/privacy-policy` variants to
`/privacy` with permanent redirects.

Validate it before any deployment:

```bash
python3 scripts/validate_privacy_notice.py
python3 -m unittest tests/test_privacy_notice.py
```

Publishing the notice requires a separate release approval. The notice is not
a substitute for the broader legal/privacy review required before a real-data
customer pilot.

## Before public launch

- Complete the broader legal pages and review needed beyond the limited
  TestFlight synthetic-staging privacy notice.
- Confirm trademark and domain clearance.
- Replace any product statements that are not yet implemented with verified launch capabilities.
- Add analytics only after selecting a privacy approach.


## v4 — Locked approved AMO Helix brand assets

This release removes all improvised or regenerated logo substitutes.

Authoritative assets:
- `assets/amo-helix-approved-icon-v4-*.png`: exact crop of the approved dark AMO app icon from the user-supplied brand board.
- `assets/amo-helix-approved-long-logo-v4.png`: transparent derivative of the exact user-approved long AMO + mechanical helix + HELIX artwork.
- `assets/APPROVED-BRAND-BOARD-SOURCE.jpg`: untouched approved brand-board source.
- `assets/APPROVED-LONG-LOGO-SOURCE.jpg`: untouched approved long-logo source.

Do not replace these assets without explicit approval.
