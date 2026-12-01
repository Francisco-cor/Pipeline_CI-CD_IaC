# Roadmap

This roadmap describes direction, not commitments. Priorities are driven by
issues, security reports and real deployment needs.

## Recently landed

- Retention/archival for `audit_log`, `outbox_events` and `inbox_events` shipped
  as a batched, dry-run-by-default job
  ([runbook](docs/runbooks/retention.md), [ADR-009](docs/adr/ADR-009-retention.md)).
  Partitioning those tables remains deferred until volume makes batched deletes
  or VACUUM impractical.
- Workspace lockfiles are consolidated on the root `package-lock.json`; there is
  one npm install for the monorepo instead of one per service.
- CI gating is consistent: Terraform checks run on `main` pushes as well as
  pull requests, certificate-only changes count as code for the audit/build
  gates, and `ci-required` aggregates the jobs selected by each filter. The
  ruleset that enforces it is still pending (see Near term).
- OIDC is split and pinned: the deploy role no longer has Terraform state
  access, both roles pin the workflow file and `refs/heads/main`, and teardown
  validates its dispatch inputs before touching AWS.

## Near term

- Apply the documented `main` ruleset with an admin token and add a scoped
  bypass for the semantic-release push (or move the release to a PR). The
  artifact is ready (`.github/rulesets/main.json`); applying it is an operator
  step, not a repo control.
- Schedule the retention job (`node scripts/retention.js --apply`) with a
  dry-run check and failure alerting. It is manual today; the batching and
  archival flags are already implemented.
- Publish a reusable validation-only workflow for downstream forks.

## Production readiness

- Multi-tenant isolation is intentionally out of scope: the supported model is
  single-tenancy per deployment ([ADR-008](docs/adr/ADR-008-single-tenancy.md)).
  RLS, tenant columns and per-transaction `SET LOCAL` are the prerequisites if a
  superseding ADR ever adopts it.
- Attach a customer-managed mutation policy to the Terraform plan/teardown role
  (`terraform_mutation_policy_arn`) before enabling apply or destroy; the role is
  read-only by default.
- Automated secret rotation (Secrets Manager/Lambda) for RDS and JWT keys.
- Dedicated least-privilege database roles (`erp_app` / `erp_migrator`) instead
  of the master user.

## Explicit non-goals

- Multi-cloud Terraform in the core modules; AWS is the reference provider.
- Multi-tenant SaaS isolation in the core stack (see ADR-008).
- A full ERP domain (customers, suppliers, BOM, accounting). The three-service
  catalog/orders/stock domain is deliberately small.
- A Kubernetes deployment path in the core repo; ECS/Compose are the supported
  targets.

See [ADRs](docs/adr/README.md) for accepted decisions and
[`docs/security/rotation.md`](docs/security/rotation.md) for the security gaps.
