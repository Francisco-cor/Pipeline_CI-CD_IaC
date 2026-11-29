<!--
  Title: type(scope): imperative summary (see CONTRIBUTING.md).
  One PR = one scope. If the change spans unrelated areas, split it.
-->

## What changed

<!-- 2-5 bullets. Link the issue or ADR if applicable. -->

-

## Why

<!-- Problem, incident or decision. Without this the reviewer cannot assess risk. -->

## How to test

<!-- Reproducible commands. If you did not run anything, say so explicitly. -->

```bash

```

## Definition of Done

- [ ] **Tests/coverage:** added or updated tests; `npm test` (or `make verify-full`)
      passes. If coverage dropped, explain why.
- [ ] **Migration/rollback:** if I touched `migrations/sql/*`, the migration is
      idempotent, ordered after the highest applied version, and I documented how
      to roll forward/back. Otherwise this box is checked as not applicable.
- [ ] **Dashboards/alerts:** if I added a new signal (endpoint, queue, metric), I
      updated `terraform/dashboard.tf`/`observability.tf` and
      `docs/observability.md`.
- [ ] **Security:** reviewed auth/RBAC (`packages/shared/src/auth.js`), added no
      secrets or PII to logs, and diagnostics stay disabled in production
      (`ENABLE_DIAGNOSTICS=false`). See `SECURITY.md`.
- [ ] **Documentation:** updated `README.md`/`docs/`/OpenAPI/ADR as needed.
      `scripts/check-docs-links.sh` passes.
- [ ] **CI required green:** the `CI required` check is green (individual jobs
      are aggregated; `ci-required` is the only required status check).

## Notes for the reviewer

<!-- Trade-offs, parts to look at first, residual risk. -->
