# Roadmap

This roadmap describes direction, not commitments. Priorities are driven by
issues, security reports and real deployment needs.

## Near term

- Raise gateway/BFF coverage (currently the lowest workspace) and add a
  contract test against `docs/openapi.yaml`.
- Add frontend end-to-end/accessibility checks (Playwright + axe) to CI.
- Replace the shared test database with per-worker schemas or Testcontainers so
  test suites cannot interfere with a developer database.
- Add retention/partitioning for `audit_log`, `outbox_events` and
  `inbox_events`, with an archival path.
- Add a migration lint (squawk/sqlfluff) and a schema-vs-data-model doc check.

## Production readiness

- Multi-tenant isolation is intentionally out of scope: the supported model is
  single-tenancy per deployment ([ADR-008](docs/adr/ADR-008-single-tenancy.md)).
  RLS, tenant columns and per-transaction `SET LOCAL` are the prerequisites if a
  superseding ADR ever adopts it.
- Order line items with unit-price snapshots and enforced totals.
- A dedicated teardown/apply IAM role for the trusted Terraform plan, separate
  from the deploy role.
- Automated secret rotation (Secrets Manager/Lambda) for RDS and JWT keys.

## Platform and developer experience

- Consolidate the remaining per-workspace lockfiles if Docker and CI no longer
  need them.
- Add a devcontainer and a `make doctor` preflight.
- Publish a reusable workflow for downstream forks (validation-only mode).
- Optional OpenTelemetry collector/Jaeger compose profile.

## Explicit non-goals

- Multi-cloud Terraform in the core modules; AWS is the reference provider.
- A full ERP domain (customers, suppliers, BOM, accounting). The three-service
  catalog/orders/stock domain is deliberately small.
- A Kubernetes deployment path in the core repo; ECS/Compose are the supported
  targets.

See [issues](https://github.com/your-org/your-repo/issues) and [ADRs](docs/adr/README.md) for the current work.
