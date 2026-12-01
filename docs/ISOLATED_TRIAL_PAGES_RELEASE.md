# Isolated trial Pages release

The `amo-helix-trial-test` Pages project is a separate test destination. The
public `amo-helix-website` project is outside this release. Its D1 binding is
the dedicated `amo-helix-trial-test` database. The committed example config
contains no credentials and keeps signup and billing handoff disabled.
The signup status API returns the exact `work-trial.amohelix.com` destination
only after verified manager and tenant activation. A missing or public Work
Portal destination keeps the trial continuation closed.

Copy `config/isolated-trial.pages.example.toml` to the repository root as
`wrangler.toml`. Before each deployment, verify the branch is the intended SSD
checkout, the tree is clean, the Cloudflare account and Pages project match the
example, and the exact source commit is recorded. Deploy with the isolated
project and branch only:

```sh
wrangler pages deploy amo-helix-nexus-landing \
  --project-name amo-helix-trial-test \
  --branch isolated-trial-test \
  --commit-hash "$(git rev-parse HEAD)" \
  --commit-dirty=false
```

Read back the deployment ID, source commit, D1 binding, and both disabled
switches. A healthy closed preview serves `/start` while `/api/plans` reports
that online trial signup is unavailable. Keep both production switches off until the
isolated Stripe, WorkOS, intake, status, Work Portal, onboarding, and field
workflow are hosted and their end-to-end tests pass.

## Owner-only sandbox run

The `trial-e2e` branch is a separate Pages preview, protected by Cloudflare
Access for the account owner. Its `env.preview` values enable signup against
Stripe test mode and the isolated trial services. The production Pages domain
stays closed with both feature switches set to `false`. Confirm the preview
redirects unauthenticated requests to Access and production `/api/plans`
returns `503` before starting a test checkout. Store the Stripe test key, the
delivery signing key, and distinct recovery HMAC keys in the Pages preview
secret environment. The production Stripe webhook receives signed test events
into the same isolated D1. Keep billing handoff disabled until its separate
configuration and recovery flow are verified. A successful preview deployment
does not establish customer readiness.

The Pages Functions use `redirect: "manual"` for outbound Stripe, Work Portal,
Resend, and Cloudflare Access requests, then reject non-success responses.
Cloudflare Pages rejects `redirect: "error"` without its optional compatibility
flag; this was verified in the preview runtime before the replacement was
deployed. The protected preview must return live sandbox prices before any
checkout attempt.

For a controlled synthetic checkout, `workers/signup-delivery/wrangler.isolated-trial-e2e.toml`
is the separate one-minute fallback drain configuration. Its dry run must
show the isolated D1, exact intake URL, and no route or workers.dev target.
Deploy it only when the downstream intake and SQL window are ready; a Stripe
webhook acknowledgment alone means the event was saved in D1, not that the
Work Portal company is active. Leave the public Pages signup switch off.
