# Nexus self-service hosted acceptance plan

Status: **blocked pending Portal deployment and fresh-tenant proof**. The
staging API HTTP 500 was traced to a deleted VPC and recovered on November 30;
an unauthenticated `/v1/session` now returns the application's JSON 401.
Self-service intake, status, activation, and per-company Work runtime remain
undeployed. This plan is for isolated Stripe test mode and fresh test tenants
only. It is not evidence of a live customer journey.

## Preconditions

- [ ] Deploy the website candidate to a private/test Cloudflare Pages environment with migrations `0001`–`0003`, a test D1 database, scheduled delivery/reconciliation Worker, and `SELF_SERVE_SIGNUP_ENABLED=true` only in that preview.
  The isolated delivery Worker now has a separate `amo-helix-signup-delivery-trial`
  configuration bound to the trial D1. It is deliberately disabled with no
  scheduled triggers until the isolated intake/status origins have passed
  hosted tests. The scheduler also avoids two delivery drains at each
  15-minute reconciliation tick. Version
  `7f0bebd8-99e6-48fe-a5b4-0c17a1508705` is uploaded with no route or
  scheduled target. The same isolated Google Cloud HMAC secret version 1 was
  written to encrypted secrets in the test Pages project and delivery Worker;
  both names were read back without exposing their values. The key ID is
  `trial-staging-v1` is stored as a Pages encrypted binding, so the Pages
  config must not define that key a second time. Delivery and status URLs
  remain unconfigured.
  The isolated test configuration uses `draft-0.1-sandbox-e2e` solely for
  synthetic Checkout acceptance; the displayed terms are still a draft and
  cannot authorize real-customer signup.
- [ ] Configure Stripe test Prices and webhook for checkout completion, subscription lifecycle, and invoice payment events. Confirm payment-method collection, 30-day trial, monthly per-technician billing, and no onboarding fee.
- [ ] Configure separate test `NEXUS_SELF_SERVE_DELIVERY_URL` and `NEXUS_SELF_SERVE_STATUS_URL`; the latter targets the separate read-only status service. Confirm the same frozen v1 HMAC headers and status GET path.
- [ ] Deploy the Portal test intake, status, WorkOS invitation, checked per-company runtime routing, manager onboarding panel/route, Nexus Agent actions, technician seat enforcement, and Pro work routes. The onboarding route, panel, organization-guidance action, and technician-invitation action are source-composed but not hosted/proven. Use a test WorkOS org and invitation mail sink.
- [ ] Record website, Portal, and control-plane build IDs; Stripe test Price IDs; and a sanitized test run identifier. Use unique manager and technician identities for each fresh tenant.

## Portal onboarding contract under test

The Portal candidate's authenticated `GET /v1/manager/nexus-onboarding` response is:

```json
{
  "version": 1,
  "organization_id": "org_<48 lowercase hex>",
  "plan": "core",
  "technician_seat_limit": 2,
  "company_profile": null,
  "access_state": "active",
  "runtime_state": "active",
  "checks": {
    "company_profile": false,
    "organization_knowledge": false,
    "active_technician": false,
    "field_app": false,
    "customer_site": false,
    "field_policy": false,
    "published_template": false,
    "first_dispatch": false,
    "synced_reviewed_stop": false
  }
}
```

The nine `checks` are strict booleans. `plan` is `core|pro`; `technician_seat_limit` is an integer read from the current subscription at the same entitlement revision; `company_profile` is nullable and, when present, has `{version, service_area, timezone, operational_focus}`; `access_state` is `active|suspended|expired`; `runtime_state` is `pending|active|needs_attention`. The request requires verified manager membership and a signed tenant route; the strict parser rejects extra or malformed fields. `setup_ready` is a Portal UI decision derived from the applicable checks; it is not a response field. Core setup readiness requires `company_profile`, `organization_knowledge`, `active_technician`, and `field_app`. Pro adds `customer_site`, `field_policy`, and `published_template`. Portal SSD source commit `3b717bda` makes the Pro manager site form require a nonblank service address and valid timezone, matching the saved `customer_site` check requirements. `organization_knowledge` is true only after a manager-approved organization-category entry is saved. Portal source commit `cc0b2513` adds a manager-confirmed organization-guidance action in Nexus Agent onboarding, reuses the tenant-scoped audited manager-authored knowledge command, and reports the step complete only after the onboarding read confirms `organization_knowledge=true`. Portal source commit `e1d94a0d` adds a manager-confirmed technician invitation step that reuses the licensed, retry-safe manager invitation command. Sending an invitation does not satisfy `active_technician`; the Agent advances only when the saved onboarding check confirms an active technician. Portal SSD source commit `7899c112` adds a bounded, read-only “Ask Nexus about setup” path that answers setup/subscription navigation questions from the verified company snapshot, gates Pro controls for Core, and leaves writes to existing manager-confirmed controls. It is not a general AI manager assistant. These actions are source-only and not hosted/proven. `first_dispatch` and `synced_reviewed_stop` remain checks for the separate Pro workflow proof and do not block setup readiness. The profile save action is also manager-confirmed, tenant-scoped, and audited in source, but not hosted/proven. Other actions and the complete onboarding flow still require hosted validation. This exact shape is from Portal source, not a hosted contract test.

## Core fresh-tenant run

1. From the website preview, select Core, set a known seat count (for example two), and submit synthetic company and manager details. Complete Stripe Checkout with a test payment method.
2. Confirm the Stripe subscription is `trialing` for 30 days, has the selected monthly Core Price and exact seat quantity, and has no onboarding fee. Confirm the success redirect alone does not mark the company active.
3. Deliver `checkout.session.completed` to the website. Verify it stores the signed v1 signup plus revision-1 subscription snapshot before acknowledging Stripe. Replay the same event; Portal must return its original receipt and create no duplicate tenant or invitation.
4. On `/started`, verify delivery-in-progress first, then `pending_activation` after Portal intake. Confirm an absent/invalid activation value stays in processing, and manager/provider acceptance alone never says workspace ready. Test `needs_attention` and confirm support guidance appears without the Work Portal link.
5. Verify Portal creates exactly one tenant and WorkOS organization and sends one manager invitation. Confirm the hosted activation job uses the restricted per-company provisioning path and emits a routed setup receipt. Accept the invitation and sign in as that manager. The Portal status must stay pending until the matching checked tenant route and routed setup receipt make `tenant_activation_status=active`.
6. Confirm the isolated website shows the **Open Work Portal** link only after both manager identity is active and the signed tenant activation status is active. Its destination must be `https://work-trial.amohelix.com/`; the public `work.amohelix.com` destination must be rejected in this test environment.
7. Sign in with the manager identity. Confirm authenticated `GET /v1/manager/nexus-onboarding` returns matching organization, current `plan=core`, matching `technician_seat_limit`, nullable profile, active access/runtime, and exactly nine boolean checks. Confirm Core setup readiness requires company profile, manager-approved organization knowledge, an active technician, and field app.
8. Use the manager-confirmed company-profile action to save `service_area`, `timezone`, and `operational_focus`; verify the scoped audit record, persisted profile, `company_profile` check, and state after refresh. The action is source-only, so this hosted test remains blocked.
9. Complete the four Core setup checks, including the manager-confirmed organization-guidance action and technician invitation step. Verify the guidance step saves a manager-approved organization-category entry through the tenant-scoped audited command and reports complete only after a fresh onboarding read returns `organization_knowledge=true`. Verify the invitation uses the licensed, retry-safe command; sending it leaves `active_technician=false`, and the Agent advances only after the saved onboarding check confirms an active technician. Verify the Portal UI derives setup readiness only when all four applicable checks pass; `setup_ready` must not be treated as an API response field. These source actions and hosted tests remain unproven until deployed and exercised with a fresh tenant and accepted WorkOS invitation.
10. In both Core and Pro manager sessions, ask Nexus where to find a setup or subscription control. Verify answers use the correct verified company snapshot and stay within setup/navigation help; Core must not surface Pro controls, while Pro may surface its entitled controls. Confirm the path makes no writes and all changes still require existing manager-confirmed controls. This source feature is not a general AI assistant and remains unproven until hosted.
11. Try Pro-only dispatch/assigned-work actions in the Core tenant. They must be denied without creating work or leaking other tenant data.

## Pro fresh-tenant run

1. Repeat website signup with a different fresh company and identities, select Pro, and choose a known seat count (for example two). Complete Stripe Checkout.
2. Verify Stripe trial, Pro Price, exact quantity, no onboarding fee, signed durable intake, duplicate replay, one tenant, one WorkOS organization, and one manager invitation as in Core.
3. Keep `/started` pending until the Portal reports the Pro tenant’s verified runtime active. Accept the manager invitation, follow the website Work Portal link, and sign in; ensure the manager lands in the Pro tenant, not the Core tenant.
4. Verify the authenticated onboarding response binds the correct tenant and current Pro subscription, with `plan=pro`, matching `technician_seat_limit`, nullable company profile, active access/runtime, and all nine boolean checks. Confirm Pro setup readiness requires the four Core checks plus customer/site, policy, and published template. `first_dispatch` and `synced_reviewed_stop` are tracked separately for the workflow proof below and do not block setup readiness. Use the manager-confirmed profile action and deployed, audited actions for knowledge and remaining Pro setup before inviting a technician. Verify the Pro customer/site form rejects a blank service address and invalid timezone, accepts a nonblank address and valid timezone, and the saved onboarding read changes `customer_site` only after valid data is persisted. Verify an extra invite is denied or requires an approved seat change and current Stripe snapshot.
5. Sign in as the invited technician. Confirm only work assigned to the Pro tenant is visible. As manager, create/configure a customer stop and dispatch it to that technician.
6. Have the technician open the assigned stop, complete the required fields/evidence, and sync it. Verify one durable submitted result with tenant, work-order, technician, and evidence bindings.
7. As the Pro manager, review the exact submitted stop and approve or reject it. Confirm the review is visible in the correct tenant and a repeated command does not duplicate the review.

## Cross-tenant and failure checks

- [ ] From the Core manager and technician sessions, attempt to read the Pro tenant, work order, invitation, and evidence IDs; all must fail without disclosing records. Repeat in reverse from Pro.
- [ ] For `GET /v1/manager/nexus-onboarding`, reject missing/invalid manager authentication, mismatched organization IDs, suspended/expired access, pending/needs-attention runtime, and seat overflow. Verify all nine plan-aware checks reflect saved state and that Portal UI setup readiness derives from the applicable setup checks only. Typed audited Nexus Agent actions remain a Portal implementation gap.
- [ ] Change Pro seats and plan in Stripe test mode; verify the newest signed snapshot updates entitlement and seat limits. Test failed payment/recovery, trial cancellation, end-of-trial cancellation, subscription management, and Billing Portal cancellation settings.
- [ ] Interrupt delivery before and after Portal commit; retry with the same message/body and verify exact replay. Test duplicate/out-of-order webhook events and confirm revisions are applied once and in order.
- [ ] Suspend the tenant route. Verify the signed status returns `tenant_activation_status=needs_attention`; `/started` shows support-needed, a support reference, and no ready-workspace/Portal-continuation claim.
- [ ] Fail the Portal status read and verify the website stays in processing. Restore it and verify state advances without exposing invitation tokens, WorkOS IDs, manager email, or signing secrets.

## Evidence and pass criteria

For each case record pass/fail, build IDs, test plan and seat counts, redacted Stripe test object IDs, opaque Portal reference, status transitions, invitation acceptance result, tenant-scoped action receipts, and sanitized screenshots/log excerpts. Do not record secrets, invite links, or unnecessary personal data.

Pass requires both fresh tenants to complete signup, invitation, tenant activation, sign-in, plan-specific onboarding, and entitlement checks; Pro additionally completes dispatch, technician work, sync, manager review, and reverse-direction tenant-isolation checks. A signed intake receipt, WorkOS membership activation, source tests, or a status-vector test alone does not pass.

## Current blockers

- The staging edge 500 is recovered, but an application JSON 401 on `/v1/session` does not prove hosted signup or tenant activation. The self-service services and runtime are still absent.
- Portal intake/status services and checked tenant-runtime routing remain candidate-only and undeployed.
- Company Cloud SQL Client IAM and `RestrictedTenantProvisioner` (commits `611d3b3a`, `184c9953`) are source-only. No hosted activation job has run, so these pieces do not establish a created tenant database/runtime, route activation, or a successful invitation/login.
- The manager onboarding route, Portal panel, organization-guidance action (`cc0b2513`), technician-invitation action (`e1d94a0d`), and bounded read-only setup guide (`7899c112`) are source-composed but not hosted or fresh-tenant proven. The guide answers setup/subscription navigation questions from the verified company snapshot, gates Pro controls for Core, and performs no writes; updates remain manager-confirmed. It is not a general AI manager assistant. The guidance action reuses the tenant-scoped audited knowledge command and reports complete only after the onboarding read verifies `organization_knowledge=true`. The invitation action uses the licensed, retry-safe manager invitation command; sending an invitation leaves `active_technician` pending until an onboarding check confirms an active technician. The response is `{version:1, organization_id, plan, technician_seat_limit, company_profile, access_state, runtime_state, checks}` with nine strict boolean checks. `setup_ready` is derived by the Portal UI, not returned by the API. Core company-profile save and both Agent steps are source-only; the full flow still needs hosted proof, including invitation acceptance. No separate completion receipt exists.
- Portal technician seat enforcement (commit `09f4be37`) is source-only. Pro work workflow and cross-tenant isolation are not hosted/proven.
- Stripe test Prices, the disabled test webhook, trial Pages, D1, dormant delivery Worker, and isolated signing secret are staged. Hosted Checkout, signed delivery, and onboarding remain unproven.
- Hosted proof of organization-guidance setup, technician invitation/acceptance, remaining Agent actions, subscription management, customer terms/privacy, and cancellation/payment-failure policies remain implementation or approval gates.

Keep production `SELF_SERVE_SIGNUP_ENABLED=false` and the public CTA on “Request a pilot” until every hosted acceptance case passes and legal, billing, and operations gates are approved.
