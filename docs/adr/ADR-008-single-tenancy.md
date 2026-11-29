# ADR-008: Single-tenancy per deployment

## Status

Accepted

## Date

2026-11-29

## Context

The JWT carries a `tenant_id`, `audit_log` records it
(`migrations/sql/011_audit_log.sql`), and the idempotency key is scoped by
`(scope, actor_sub, tenant_id, key)` (`migrations/sql/014_idempotency_principal.sql`).
It is easy to read those columns as a multi-tenant isolation guarantee. They are
not one: no domain table (`productos`, `ordenes`, `movimientos_stock`,
`outbox_events`, `inbox_events`) has a tenant column, there are no row-level
security policies, and no query filters by tenant.

The roadmap offered two honest outcomes: build multi-tenant isolation, or state
explicitly that the reference stack is single-tenant. Shipping neither leaves
the security review and the README making different claims.

Forces:

- **Security clarity:** a reader must be able to tell whether two customers can
  share one deployment. Today they cannot safely do so.
- **Cost and complexity:** RLS needs `SET LOCAL app.tenant_id` on every
  transaction (including pool checkout, migrations and background consumers),
  tenant-aware cache keys and queue messages, and a cross-tenant test matrix.
  None of that is required to demonstrate the three-service reference domain.
- **Migration cost later:** adding tenant columns and policies is an expand /
  contract change, not a configuration flag. Pretending it is cheap hides risk.

## Decision

1. **One logical tenant per deployment.** The isolation boundary is the AWS
   account / VPC / RDS instance, not a row predicate. Deploying a second tenant
   means a second stack (or a separate database), not a new row.
2. **`tenant_id` is attribution, not authorization.** It is recorded in
   `audit_log` (`packages/shared/src/audit.js`) and includes the principal in the
   idempotency key so two callers cannot replay each other's response
   (`packages/shared/src/idempotency.js`). No read or write path filters on it.
3. **No RLS and no tenant columns in domain tables.** The schema stays a
   single-tenant model; `docs/data-model.md` is the source of truth.
4. **Do not advertise multi-tenancy.** `README.md`, this ADR and
   `docs/security/threat-model.md` must say single-tenant. Adding "multi-tenant"
   to the README without the work below is a documentation bug.
5. **Multi-tenancy requires a superseding ADR.** At minimum:
   - `tenant_id NOT NULL` on every domain, outbox and inbox table, with a
     backfill and a composite unique index where names are unique today;
   - `ENABLE ROW LEVEL SECURITY` + policies on every table, with a role that
     cannot bypass them;
   - `SET LOCAL app.tenant_id` in the same transaction as every query (services,
     migrations, consumers, cleanup jobs) or a pool-per-request design;
   - tenant-scoped cache keys, SQS message attributes and rate-limit keys;
   - an isolation test matrix that runs two tenants against the same deployment;
   - an updated threat model for the new cross-tenant boundary.

## Consequences

**Positive**

- Queries, indexes, caches and queues have no tenant predicate to forget; a new
  endpoint cannot leak another tenant's rows because there is no other tenant in
  the database.
- No RLS bypass footgun for the table owner or `BYPASSRLS` roles, and no
  per-transaction `SET LOCAL` requirement in background jobs.
- Honest security documentation: the threat model, README and ADR say the same
  thing.

**Negative / trade-offs accepted**

- Mutually untrusted customers cannot share one deployment. The supported scale
  unit is a stack (or a database) per tenant, which costs more at many small
  tenants.
- A token issued for one deployment grants access to every row of that
  deployment. Authorization is deployment-wide RBAC, not ownership.
- Adopting multi-tenancy later is a breaking schema and query change, not a
  toggle.

## Alternatives Considered

1. **Implement RLS now.** Correct for a SaaS product, but it multiplies the
   surface of a reference stack whose purpose is to show CI/CD and the
   operational model. Rejected until a real multi-tenant consumer exists.
2. **Schema-per-tenant.** Smaller blast radius than RLS, but migrations, pool
   routing, backups and restores become per-tenant operations. Rejected: the
   operational cost is higher than separate stacks for the intended audience.
3. **Leave it undocumented.** Rejected: `tenant_id` in the JWT is misleading,
   and the security review cannot tell whether isolation is a control or a label.

## References

- `packages/shared/src/auth.js` (`tenantId` claim normalization)
- `packages/shared/src/audit.js` (tenant attribution)
- `packages/shared/src/idempotency.js` (principal-scoped keys)
- `migrations/sql/011_audit_log.sql`, `migrations/sql/014_idempotency_principal.sql`
- `docs/security/rotation.md` §9 (pending product-security work)
- `docs/security/threat-model.md`, `docs/data-model.md`
- `ROADMAP.md` (explicit non-goals)
