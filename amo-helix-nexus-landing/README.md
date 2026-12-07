# AMO Helix Website

A responsive, dependency-free landing page for **Nexus by AMO Helix**.

## What is included

- Branded responsive homepage
- 15-second AMO Helix intro film
- Voice AI product demonstration
- Configurable industry examples
- Human-review and governance positioning
- Pilot inquiry form with a Cloudflare Pages Function endpoint
- Private pilot request inbox and CSV export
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

## Pilot request delivery

The pilot form posts to `/api/pilot-request`, implemented in the repository-level `functions/api/pilot-request.js`.

Configure at least one delivery path in Cloudflare Pages.

Recent requests can be reviewed at `/pilot-requests.html`. The private inbox calls `/api/pilot-requests`, which requires `PILOT_REQUESTS_ACCESS_TOKEN` as a runtime variable.

### Cloudflare D1 storage

- Create a D1 database for pilot requests.
- Add it to the Pages project as a D1 binding named `PILOT_REQUESTS_DB`.
- The function creates the `pilot_requests` table automatically on first successful submission.

### Private lead inbox

- `PILOT_REQUESTS_ACCESS_TOKEN`: access key for `/pilot-requests.html` and `/api/pilot-requests`.
- The inbox shows the latest 100 pilot requests.
- CSV export is available from the inbox after entering the access key.

### Webhook delivery

- `PILOT_REQUEST_WEBHOOK_URL`: HTTPS endpoint for Zapier, Make, Slack workflow, CRM, or an internal lead receiver.
- `PILOT_REQUEST_WEBHOOK_SECRET`: optional bearer token sent in the `Authorization` header.

### Email delivery with Resend

- `RESEND_API_KEY`: Resend API key.
- `PILOT_REQUEST_TO`: inbox that receives pilot requests. Defaults to `frameleads@gmail.com`.
- `PILOT_REQUEST_FROM`: verified sender, for example `AMO Helix <pilot@amohelix.com>`.

When Resend is configured, the function sends the internal lead notification to `PILOT_REQUEST_TO` and a confirmation email to the person who submitted the form. If Resend is not configured, the function falls back to FormSubmit server-side delivery to `PILOT_REQUEST_TO`. FormSubmit may send a first-use confirmation email to the recipient before live notifications are delivered.

- `PILOT_REQUEST_DISABLE_FORMSUBMIT`: set to `true` to disable the no-key FormSubmit fallback.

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

## Pilot form abuse protection

The `/api/pilot-request` endpoint requires Cloudflare Turnstile verification
and a `PILOT_REQUESTS_DB` D1 binding. Configure `PILOT_TURNSTILE_SITE_KEY` as a
text variable and `PILOT_TURNSTILE_SECRET_KEY` as a secret separately for the
Preview and Production environments, with each Turnstile widget restricted to
the matching site hostnames. The endpoint fails closed if verification or D1
rate-limit storage is unavailable, limits accepted submissions to five per IP
per UTC hour, quarantines high-scoring spam without email, and sends only an
internal alert for accepted requests. It does not send a confirmation email to
the address submitted in the form.
