# Operations dashboard

Static, dependency-free dashboard for the reference stack. It reads products,
orders and stock through the same-origin API facade and is served by nginx on
port 8080.

## Run it

```bash
# Preferred: same-origin API proxy, matching the container setup
docker compose --profile frontend up --build
# http://localhost:8080

# Without Docker, any static server works, but the default API base becomes
# location.origin; point it at the API explicitly:
npx serve frontend -l 8080
# http://localhost:8080/?api=http://localhost:80
```

The API origin must be same-origin or listed in `window.ERP_API_ALLOWLIST`.
The full origin (scheme + host + port) is compared, and invalid values are never
persisted. `API_BASE` is resolved from `?api=`, then localStorage, then
`location.origin` (or `http://localhost:80` for `file://`).

## Authentication

When the API runs with `AUTH_ENABLED=true`, paste a Bearer token into the header
input. It is kept in `sessionStorage` only, attached to API requests, and cleared
when the API returns 401. This is a demo convenience; a real deployment should
use the identity provider's SSO flow.

## CSP and proxy

`nginx.conf` serves one origin and proxies `/api/`, `/health` and `/metrics` to
the `nginx` edge service. The Content-Security-Policy allows only `connect-src
'self'`; if the API lives on a different origin, add that exact origin to the
policy and to `ERP_API_ALLOWLIST`. Do not restore `http://localhost:*` or a bare
`https:` wildcard.

## Accessibility and behaviour

- Semantic landmarks, labelled controls, table headings and one polite live
  region (the toast). Polled health/cache regions are not live, so a screen
  reader is not re-announced every 10 seconds.
- Keyboard focus is visible, external links use `rel="noopener noreferrer"`,
  and `prefers-reduced-motion` disables transitions.
- Polling pauses while the tab is hidden and refreshes when it returns.
- All API calls have a 5s timeout and network errors are surfaced in the toast
  instead of leaving an unhandled rejection.

## Tests

```bash
npx playwright install chromium   # once
make test-e2e-ui                  # starts the frontend profile and runs the suite
```

The Playwright suite (`frontend/e2e/dashboard.spec.js`) checks the health cards,
creates a product through the form and verifies the ledger-backed stock, scans
the first paint with axe-core (WCAG 2.0/2.1 A/AA, serious and critical
violations fail) and asserts no horizontal overflow at a 360 px viewport. CI runs
it in the `e2e smoke` job with Chromium installed via `--with-deps`.

## Budget

| Asset                         | Budget  |
| ----------------------------- | ------- |
| `app.js`, unminified          | ≤ 14 KB |
| `styles.css`, unminified      | ≤ 9 KB  |
| Polling requests while hidden | 0       |
