# AMO Helix Website

A responsive, dependency-free landing page for **Nexus by AMO Helix**.

## What is included

- Branded responsive homepage
- 15-second AMO Helix intro film
- Voice AI product demonstration
- Configurable industry examples
- Human-review and governance positioning
- Self-service Nexus Core and Pro trial entry
- Stripe-backed Core/Pro price display, technician-seat calculation, and Checkout session creation
- Durable Stripe subscription handoff, reconciliation, operator recovery, and customer billing recovery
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

The API Functions live in the repository-root `functions/` directory. A dashboard
drag-and-drop of this static folder omits them. From the repository root, use
Wrangler to deploy `amo-helix-nexus-landing/` as the asset directory so the
Functions are bundled with the site. Use a preview branch for the candidate;
do not publish the trial CTA until the launch gates below are met.

## Self-service trial and Work Portal handoff

The candidate signup page is `/start`. It collects the plan, technician seat count, company name, and manager name/email. `/api/plans` reads the configured active monthly Stripe Prices and returns their amount and test/live mode; the browser does not contain a hard-coded subscription amount. The homepage defaults to its working pilot request form; its trial pricing and signup links appear only after `/api/plans` returns both live plan prices. A sandbox preview can still be exercised directly at `/start` without advertising test checkout on the public homepage. Cloudflare Pages serves `/start` and `/started` from their HTML files using clean URLs; explicit redirects to `.html` create a loop and are not installed. `$29` Core and `$49` Pro are sandbox values from the internal trial spec, not approved live prices. No live Stripe prices could be verified from this workspace, which has no Stripe credentials. `/api/start-trial` creates a Stripe Checkout subscription with a 30-day trial and the configured monthly per-technician Price. Stripe Checkout collects the payment method; the website does not handle raw card details. Signup is closed by default unless `SELF_SERVE_SIGNUP_ENABLED=true`.

### Proposed feature matrix, checked against Portal entitlements

| Nexus Core | Nexus Pro |
| --- | --- |
| Nexus Talk for company questions | Everything in Core |
| Capture, categorize, approve, and retrieve organization knowledge | Dispatch and assigned work |
| Organization briefs | Ticket briefs and ticket-level memory retrieval |
|  | Work execution, evidence capture, submission, and manager work review |

This matches `product_entitlements.py` in the Portal candidate. Core's knowledge approval is separate from Pro's manager review of submitted field work. Keep the website wording explicit about that distinction. The proposed live price remains unverified; the only known `$29` Core and `$49` Pro values are sandbox test prices.

The candidate webhook persists verified checkout and initial subscription messages
to D1, then a scheduled Worker delivers them to the Work Portal using signed
requests. Subscription revisions are reconciled every 15 minutes. `/started`
displays a verified coarse setup status. An Access-protected operator page has
audited retry; a separate signed endpoint supports manager Billing Portal access;
verified-email recovery sends secure billing links. The Portal endpoint is not
yet available in its active hosted customer-work service, so the complete
signup-to-manager-review path remains unproven. See
`../docs/SELF_SERVE_WEBSITE_DELIVERY.md`.

Configure these Cloudflare Pages secrets/variables separately for test and live environments:

- `SIGNUP_SITE_ORIGIN`: exact HTTPS origin for that environment; production is `https://amohelix.com`.
- Stripe test keys require an explicit non-public preview origin. Both plan lookup and Checkout creation reject test keys on the public `amohelix.com` origin, including `www` and trailing-dot aliases. Live keys are accepted only with the exact `https://amohelix.com` origin.
- `STRIPE_SECRET_KEY`: Stripe secret key for the matching environment.
- `STRIPE_PRICE_ID_NEXUS_CORE`: recurring per-technician Core price.
- `STRIPE_PRICE_ID_NEXUS_PRO`: recurring per-technician Pro price.
- `STRIPE_WEBHOOK_SECRET`: endpoint signing secret for `/api/stripe-webhook`.
- `SIGNUP_TERMS_VERSION`: version string for the reviewed terms presented and accepted during signup.
- `SELF_SERVE_SIGNUP_ENABLED`: explicit feature flag; keep `false` until acceptance gates pass.
- `NEXUS_SELF_SERVE_DELIVERY_URL`: exact HTTPS Portal/API `/v1/platform/self-serve/events` endpoint.
- `NEXUS_SELF_SERVE_STATUS_URL`: separate HTTPS service prefix ending in `/v1/platform/self-serve/signups`; status lookup does not derive its host from the intake URL.
- `NEXUS_SELF_SERVE_HMAC_KEY_ID`: delivery key ID agreed with Nexus Tech.
- `NEXUS_SELF_SERVE_HMAC_SECRET_HEX`: at least 32 bytes of key material, lowercase hex.
- `SIGNUP_DB`: D1 binding shared with the scheduled delivery Worker.
- `SIGNUP_RECOVERY_EMAIL_HMAC_SECRET_HEX` and `SIGNUP_RECOVERY_CODE_HMAC_SECRET_HEX`: separate keyed digests for recovery identity and one-time codes.
- `NEXUS_BILLING_HMAC_KEY_ID` and `NEXUS_BILLING_HMAC_SECRET_HEX`: separate server-to-server signing identity for Portal manager billing handoff.
- `NEXUS_BILLING_HANDOFF_ENABLED`: keep `false` until Portal-side manager and tenant authorization, the saved-binding check, and signed request/replay contract are verified.
- `NEXUS_WORK_PORTAL_RETURN_URL`: exact HTTPS manager return route after Stripe Billing Portal.
- `STRIPE_BILLING_PORTAL_PERIOD_END_CONFIGURATION_ID` and `STRIPE_BILLING_PORTAL_IMMEDIATE_CONFIGURATION_ID`: distinct `bpc_...` configurations for the current test or live Stripe mode. Verify each cancellation mode, other enabled features, and customer-facing copy in Stripe before enabling the scoped cancellation links. Plan, seat, and payment changes remain a separate release gate.
- `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`: Cloudflare Access identity validation for the internal billing operations page and APIs.
- `RESEND_API_KEY` and `PILOT_REQUEST_FROM`: transactional email configuration used by verified-email billing recovery.

Stripe must send `checkout.session.completed` events to `https://amohelix.com/api/stripe-webhook` in production. Keep test and live keys, Price IDs, D1 databases, webhook secrets, and delivery keys separated. The website acknowledges Stripe only after it commits the verified messages to D1. Portal outages are retried by the scheduled Worker.

The `/started` page polls a server-side adapter that verifies the Checkout Session
and returns only a coarse setup state. Recovery endpoints are implemented in
the candidate but require configuration, retention/privacy review, and end-to-end
testing before launch.

After Portal intake acceptance, `/started` shows a separate pending-activation
state until the signed Portal status reports `tenant_activation_status: "active"`.
That field is mandatory; missing or unknown values stay in processing. An
invitation being sent or a manager's identity becoming active does not mean the
tenant work runtime is ready.

`tenant_activation_status: "needs_attention"` is surfaced as a support state
with explicit copy that workspace activation is incomplete.

The latest Portal routing/activation work is an isolated disabled candidate.
Company Cloud SQL Client IAM and `RestrictedTenantProvisioner` are source-only;
there is no hosted activation job or fresh tenant Work runtime/manager onboarding
proof. Keep `tenant_activation_status` pending and do not enable signup.
The Portal onboarding GET returns a subscription-derived `technician_seat_limit`,
nullable company profile, plan, access/runtime state, and saved checks. Its
`checks_passed` state means the applicable access/work checks pass. For Core,
those checks are company profile, `active_technician`, and `field_app`; knowledge
setup is still separate, so `checks_passed` is not full onboarding. Portal's
manager-confirmed, tenant-scoped, audited profile-save action exists in source
but is not hosted/proven. Further typed audited Agent actions and a separate
completion receipt are still missing.

`tests/fixtures/SELF_SERVE_SIGNATURE_VECTOR_V1.json` is a frozen copy of the
Portal team's synthetic v1 wire fixture. Its test checks the website's
`signedHeaders` output at the fixture timestamp. This verifies only signature
and header compatibility; it does not prove the Portal endpoint is deployed.

The older pilot-request API and private request inbox are retained for access to historical inquiries. They are not linked from the public customer journey.

### Pilot form abuse protection

The retained `/api/pilot-request` endpoint sends internal notifications. Before
enabling it, configure Cloudflare Turnstile for the exact site hostnames and set
`PILOT_TURNSTILE_SITE_KEY` (public Pages variable) and
`PILOT_TURNSTILE_SECRET_KEY` (Pages secret). Bind a dedicated D1 database as
`PILOT_REQUESTS_DB`; it is required for the five-submissions-per-IP-per-UTC-hour
limit and lead storage. The endpoint fails closed when verification or rate-limit
storage is unavailable. It sends no confirmation email to the submitter and
quarantines high-scoring spam without sending notifications. These controls are
source changes only until configured and deployed in the Cloudflare Pages
project.

### Launch gates

- Confirm approved live monthly prices and create matching Stripe live Prices; keep test and live configuration separate. The currently documented `$29`/`$49` prices are sandbox values only.
- Configure and verify Stripe test-mode Prices, trial behavior, and no onboarding fee.
- Deploy the signed intake and independently configured read-only status services; the current Portal versions remain source-only candidates.
- Freeze and test the separate manager billing handoff request/signature/replay contract with Nexus Tech.
- Complete fresh Core and Pro website trials, WorkOS manager invitations, tenant-runtime activation, and plan-specific Nexus Agent onboarding before changing the live website's Request a pilot path. For Pro, prove dispatch, technician completion, sync, and manager review of a stop. Repeat tenant-isolation and plan-boundary checks. A signed intake receipt or active manager identity alone is not acceptance.
- Review and approve the customer signup privacy notice and subscription terms; both are prelaunch drafts. Verify cancellation configuration in Stripe Dashboard against the terms.

See `../docs/SELF_SERVE_WEBSITE_DELIVERY.md` for the implementation and
external-dependency checklist, and `../docs/SELF_SERVE_ACCEPTANCE_PLAN.md` for
the step-by-step hosted Core/Pro test plan.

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
