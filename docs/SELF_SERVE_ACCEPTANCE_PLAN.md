# Nexus self-service hosted acceptance plan

Status: **blocked pending Portal deployment and fresh-tenant proof**. This plan is for isolated Stripe test mode and fresh test tenants only. It is not evidence of a live customer journey.

## Preconditions

- [ ] Deploy the website candidate to a private/test Cloudflare Pages environment with migrations `0001`–`0003`, a test D1 database, scheduled delivery/reconciliation Worker, and `SELF_SERVE_SIGNUP_ENABLED=true` only in that preview.
- [ ] Configure Stripe test Prices and webhook for checkout completion, subscription lifecycle, and invoice payment events. Confirm payment-method collection, 30-day trial, monthly per-technician billing, and no onboarding fee.
- [ ] Configure separate test `NEXUS_SELF_SERVE_DELIVERY_URL` and `NEXUS_SELF_SERVE_STATUS_URL`; the latter targets the separate read-only status service. Confirm the same frozen v1 HMAC headers and status GET path.
- [ ] Deploy the Portal test intake, status, WorkOS invitation, checked per-company runtime routing, manager onboarding panel/route, Nexus Agent actions, technician seat enforcement, and Pro work routes. The onboarding route and panel are source-composed but not hosted/proven; typed audited Agent actions are still missing. Use a test WorkOS org and invitation mail sink.
- [ ] Record website, Portal, and control-plane build IDs; Stripe test Price IDs; and a sanitized test run identifier. Use unique manager and technician identities for each fresh tenant.

## Portal onboarding contract under test

The Portal candidate's authenticated `GET /v1/manager/nexus-onboarding` response is:

```json
{
  "version": 1,
  "organization_id": "org_<48 lowercase hex>",
  "plan": "core",
  "technician_seat_limit": 2,
  "access_state": "active",
  "runtime_state": "active",
  "checks": {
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

The seven `checks` are strict booleans. `plan` is `core|pro`; `technician_seat_limit` is an integer read from the current subscription at the same entitlement revision; `access_state` is `active|suspended|expired`; `runtime_state` is `pending|active|needs_attention`. The request requires verified manager membership and a signed tenant route; the strict parser rejects extra or malformed fields. Core Agent guidance uses `active_technician` and `field_app`; Pro additionally uses `customer_site`, `field_policy`, `published_template`, `first_dispatch`, and `synced_reviewed_stop`. The Portal reports `checks_passed` when those applicable access/work checks pass. For Core, that covers only technician and field-app checks; it does not mean company onboarding is complete. Verified company profile, service area, timezone, and knowledge setup remain required. No independent onboarding completion receipt exists yet, and typed audited Agent write actions are not implemented/proven. This exact shape is from Portal source, not a hosted contract test.

## Core fresh-tenant run

1. From the website preview, select Core, set a known seat count (for example two), and submit synthetic company and manager details. Complete Stripe Checkout with a test payment method.
2. Confirm the Stripe subscription is `trialing` for 30 days, has the selected monthly Core Price and exact seat quantity, and has no onboarding fee. Confirm the success redirect alone does not mark the company active.
3. Deliver `checkout.session.completed` to the website. Verify it stores the signed v1 signup plus revision-1 subscription snapshot before acknowledging Stripe. Replay the same event; Portal must return its original receipt and create no duplicate tenant or invitation.
4. On `/started`, verify delivery-in-progress first, then `pending_activation` after Portal intake. Confirm an absent/invalid activation value stays in processing, and manager/provider acceptance alone never says workspace ready. Test `needs_attention` and confirm support guidance appears without the Work Portal link.
5. Verify Portal creates exactly one tenant and WorkOS organization and sends one manager invitation. Accept it and sign in as that manager. The Portal status must stay pending until the matching checked tenant route and routed setup receipt make `tenant_activation_status=active`.
6. Confirm the website shows the **Open Work Portal** link only after both manager identity is active and the signed tenant activation status is active. Its destination must be `https://work.amohelix.com/`.
7. Sign in with the manager identity. Confirm authenticated `GET /v1/manager/nexus-onboarding` returns the matching `organization_id`, current subscription `plan=core`, matching `technician_seat_limit`, `access_state=active`, `runtime_state=active`, and exactly seven boolean checks. Confirm Core guidance uses only `active_technician` and `field_app`; completion remains accurate after refresh. The current route has no separate onboarding-completion receipt.
8. Use typed audited Agent actions to configure company profile, service area/timezone, and organization knowledge. Confirm each write is tenant-scoped, persisted, and reflected after refresh. These actions are a current implementation blocker; do not accept Core `checks_passed` as full company onboarding.
9. Try Pro-only dispatch/assigned-work actions in the Core tenant. They must be denied without creating work or leaking other tenant data.

## Pro fresh-tenant run

1. Repeat website signup with a different fresh company and identities, select Pro, and choose a known seat count (for example two). Complete Stripe Checkout.
2. Verify Stripe trial, Pro Price, exact quantity, no onboarding fee, signed durable intake, duplicate replay, one tenant, one WorkOS organization, and one manager invitation as in Core.
3. Keep `/started` pending until the Portal reports the Pro tenant’s verified runtime active. Accept the manager invitation, follow the website Work Portal link, and sign in; ensure the manager lands in the Pro tenant, not the Core tenant.
4. Verify the authenticated onboarding response binds the correct tenant and current Pro subscription, with `plan=pro`, matching `technician_seat_limit`, active access/runtime, and all seven boolean checks. Confirm Pro guidance additionally uses `customer_site`, `field_policy`, `published_template`, `first_dispatch`, and `synced_reviewed_stop`. Use typed audited Agent actions to configure company profile, service area/timezone, knowledge, and remaining Pro setup before inviting a technician. Verify an extra invite is denied or requires an approved seat change and current Stripe snapshot.
5. Sign in as the invited technician. Confirm only work assigned to the Pro tenant is visible. As manager, create/configure a customer stop and dispatch it to that technician.
6. Have the technician open the assigned stop, complete the required fields/evidence, and sync it. Verify one durable submitted result with tenant, work-order, technician, and evidence bindings.
7. As the Pro manager, review the exact submitted stop and approve or reject it. Confirm the review is visible in the correct tenant and a repeated command does not duplicate the review.

## Cross-tenant and failure checks

- [ ] From the Core manager and technician sessions, attempt to read the Pro tenant, work order, invitation, and evidence IDs; all must fail without disclosing records. Repeat in reverse from Pro.
- [ ] For `GET /v1/manager/nexus-onboarding`, reject missing/invalid manager authentication, mismatched organization IDs, suspended/expired access, pending/needs-attention runtime, and seat overflow. Verify the plan-aware checks reflect saved state. Typed audited Nexus Agent actions remain a Portal implementation gap.
- [ ] Change Pro seats and plan in Stripe test mode; verify the newest signed snapshot updates entitlement and seat limits. Test failed payment/recovery, trial cancellation, end-of-trial cancellation, subscription management, and Billing Portal cancellation settings.
- [ ] Interrupt delivery before and after Portal commit; retry with the same message/body and verify exact replay. Test duplicate/out-of-order webhook events and confirm revisions are applied once and in order.
- [ ] Suspend the tenant route. Verify the signed status returns `tenant_activation_status=needs_attention`; `/started` shows support-needed, a support reference, and no ready-workspace/Portal-continuation claim.
- [ ] Fail the Portal status read and verify the website stays in processing. Restore it and verify state advances without exposing invitation tokens, WorkOS IDs, manager email, or signing secrets.

## Evidence and pass criteria

For each case record pass/fail, build IDs, test plan and seat counts, redacted Stripe test object IDs, opaque Portal reference, status transitions, invitation acceptance result, tenant-scoped action receipts, and sanitized screenshots/log excerpts. Do not record secrets, invite links, or unnecessary personal data.

Pass requires both fresh tenants to complete signup, invitation, tenant activation, sign-in, plan-specific onboarding, and entitlement checks; Pro additionally completes dispatch, technician work, sync, manager review, and reverse-direction tenant-isolation checks. A signed intake receipt, WorkOS membership activation, source tests, or a status-vector test alone does not pass.

## Current blockers

- Portal intake/status services and checked tenant-runtime routing remain candidate-only and undeployed.
- The manager onboarding route and Portal panel are source-composed but not hosted or fresh-tenant proven. Its response is `{version:1, organization_id, plan, technician_seat_limit, access_state, runtime_state, checks}`. Core `checks_passed` covers only technician and field-app checks, not company profile, service area/timezone, or knowledge setup. No separate completion receipt exists, and typed audited Nexus Agent actions are still missing.
- Portal technician seat enforcement (commit `09f4be37`) is source-only. Pro work workflow and cross-tenant isolation are not hosted/proven.
- Stripe test account prices/webhooks and Cloudflare preview infrastructure have not been configured or exercised from this workspace. Live prices are unverified.
- Company profile, service area/timezone, knowledge setup, subscription management, customer terms/privacy, and cancellation/payment-failure policies remain implementation or approval gates.

Keep production `SELF_SERVE_SIGNUP_ENABLED=false` and the public CTA on “Request a pilot” until every hosted acceptance case passes and legal, billing, and operations gates are approved.
