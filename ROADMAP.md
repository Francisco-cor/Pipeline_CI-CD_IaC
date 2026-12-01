# Roadmap

This roadmap describes direction, not commitments. Priorities are driven by
issues, security reports and real deployment needs.

## Near term

- Publish a reusable validation-only workflow for downstream forks.

Retention/archival for `audit_log`, `outbox_events` and `inbox_events` shipped
as a batched, dry-run-by-default job
([runbook](docs/runbooks/retention.md), [ADR-009](docs/adr/ADR-009-retention.md)).
Partitioning those tables remains deferred until volume makes batched deletes
or VACUUM impractical.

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
