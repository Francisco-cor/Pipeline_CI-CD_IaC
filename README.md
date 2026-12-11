<p align="center">
  <strong>Cloud-native microservices reference stack</strong><br />
  Express services · PostgreSQL · NGINX · Docker Compose · Terraform on AWS · GitHub Actions
</p>

<p align="center">
  <img alt="Node.js 24.15+" src="https://img.shields.io/badge/node-%3E%3D24.15-brightgreen" />
  <img alt="License MIT" src="https://img.shields.io/badge/license-MIT-blue" />
  <img alt="PostgreSQL 15" src="https://img.shields.io/badge/PostgreSQL-15-336791?logo=postgresql&logoColor=white" />
  <img alt="Terraform" src="https://img.shields.io/badge/Terraform-%3E%3D1.7-7B42BC?logo=terraform&logoColor=white" />
  <img alt="Docker Compose" src="https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white" />
</p>

## What this is

A small, production-shaped reference for running HTTP microservices with a
shared kernel, an NGINX edge, PostgreSQL, an optional cache/queue, and an
automated delivery path. It is intentionally small enough to read end to end and
complete enough to deploy: authentication, RBAC, audit logging, idempotency,
transactional stock, outbox/inbox events, health checks, metrics, CI gates and
Terraform for AWS ECS Fargate/RDS.

The included domain — **products, orders and stock** — is an example. The
platform pieces (shared kernel, edge, CI/CD, Terraform) are what you reuse. See
[Use this as a template](#use-this-as-a-template).

## Architecture

```mermaid
graph TB
  B[Browser / API client] -->|HTTP| N[NGINX edge]
  N --> P[svc-productos :3001]
  N --> O[svc-ordenes :3002]
  N --> S[svc-stock :3003]
  N --> G[svc-gateway :3004]
  O -->|HTTP + circuit breaker| P
  G -->|BFF aggregation| O
  G -->|BFF aggregation| P
  P & O & S & G --> DB[(PostgreSQL 15)]
  P & S --> R[(Redis, optional)]
  O & S --> Q[[SQS + outbox/inbox, optional]]
  DB --> A[(audit_log, idempotency_keys, outbox_events)]
```

- **`packages/shared`** — auth/RBAC, errors, validation, pagination, DB pool,
  TLS policy, cache, circuit breaker, idempotency, outbox/queue, logger,
  tracing, health, metrics and lifecycle.
- **`services/*`** — four small Express services. `ordenes` reserves stock in
  the same transaction as the order; `stock` exposes manual movements; the
  gateway is a BFF; `productos` owns the catalog and cache.
- **`nginx/`** — production sidecar. `nginx.local.conf` resolves compose service
  names; `nginx.conf` is the ECS single-task configuration.
- **`migrations/`** — checksummed, advisory-locked SQL migrations. The kernel is
  migration 001–011 plus integrity and idempotency hardening in 012–015.
- **`terraform/`** — reusable modules for networking, database, secrets,
  compute, WAF, Redis, SQS, budgets and observability. The default dev mode is
  deliberately cheap (public subnets, no NAT/ALB); production guards require
  private subnets, NAT, ALB, ACM and WAF.

## Quick start (no AWS)

Prerequisites: **Node.js 24.15+**, **Docker Engine with Compose v2**, and
`make` (optional, but used below). On Windows, run the commands inside WSL2.

```bash
git clone <your-fork-url> microservices-stack
cd microservices-stack
cp .env.example .env
make setup          # npm ci + postgres healthy + migrations
make dev            # compose with hot reload (nodemon)
```

Then:

```bash
curl -s http://localhost:80/health
curl -s "http://localhost:80/api/v1/productos?limit=2" | jq
bash scripts/e2e.sh
```

The optional dashboard is a static page served by nginx:

```bash
docker compose --profile frontend up --build
# http://localhost:8080
```

Local development defaults to `AUTH_ENABLED=false` and
`ENABLE_DIAGNOSTICS=true`. Production-like mode is `make prod` or
`docker compose -f docker-compose.yml up --build`.

### Authenticate locally

```bash
export JWT_SECRET=dev-only-secret
export AUTH_ENABLED=true
TOKEN=$(node scripts/issue-token.js --sub alice --role operator --tenant acme)
curl -H "Authorization: Bearer $TOKEN" http://localhost:80/api/v1/productos
```

`AUTH_ENABLED` defaults to `true` for `prod`/`production` and `false` elsewhere.
With auth enabled and no verification key, the service refuses to boot.

## Tests and quality gates

```bash
make test           # requires the postgres service and migrations
make test-unit      # shared (except DB idempotency) + gateway, no DB
make test-e2e-ui    # Playwright + axe against the dashboard (compose profile)
make verify         # lint + format + migration lint + compose + terraform + CA check
make verify-full    # verify + docs links + tests + stock ledger + data-model check
```

The suite runs Jest per workspace with a coverage ratchet. Integration tests
run in a per-worker PostgreSQL schema, so parallel suites are isolated and the
developer's `public` data is never truncated. `migrations` applies the schema
and checks that `productos.stock` equals the `movimientos_stock` ledger;
`scripts/check-data-model.js` verifies that every table and column is
documented. The dashboard suite uses Playwright with axe-core (WCAG A/AA plus a
360 px overflow check). CI additionally runs ShellCheck, yamllint, actionlint,
Trivy, Checkov and TFLint.

## Configuration

The most useful variables are documented in [`.env.example`](.env.example) and
[`docs/local-dev.md`](docs/local-dev.md). Highlights:

| Variable                        | Purpose                                     | Default                      |
| ------------------------------- | ------------------------------------------- | ---------------------------- |
| `DATABASE_URL`                  | PostgreSQL connection string                | compose postgres             |
| `DB_SSL_MODE`                   | `disable`, `require`, `verify-full`         | derived from environment     |
| `DB_POOL_MAX`                   | pg pool per service                         | `3` default, `5` compose/ECS |
| `AUTH_ENABLED`                  | JWT authentication                          | `false` local, `true` prod   |
| `JWT_SECRET` / `JWT_PUBLIC_KEY` | HS256 secret or RS256 public key            | —                            |
| `JWT_ISSUER` / `JWT_AUDIENCE`   | optional claim enforcement                  | empty                        |
| `JWT_REQUIRE_EXP`               | reject JWTs without an `exp` claim          | `true`                       |
| `CORS_ORIGIN`                   | comma-separated allowlist                   | fail closed in prod          |
| `REDIS_URL`                     | cache; `rediss://` with AUTH in AWS         | memory fallback              |
| `SQS_QUEUE_URL`                 | outbox relay / consumer                     | disabled                     |
| `ENABLE_DIAGNOSTICS`            | `/metrics`, `/health/details`, `/_circuit`  | `false` prod                 |
| `OUTBOX_MAX_ATTEMPTS`           | terminal failure budget                     | `10`                         |
| `IDEMPOTENCY_TTL_HOURS`         | idempotency retention                       | `24`                         |
| `RETENTION_AUDIT_DAYS`          | `audit_log` retention window                | `90`                         |
| `RETENTION_OUTBOX_DAYS`         | published outbox retention                  | `7`                          |
| `RETENTION_OUTBOX_DEAD_DAYS`    | dead outbox retention                       | `30`                         |
| `RETENTION_OUTBOX_PENDING_DAYS` | pending outbox window (`--include-pending`) | `30`                         |
| `RETENTION_INBOX_DAYS`          | `inbox_events` retention                    | `30`                         |
| `TRUST_PROXY`                   | proxy hops or CIDR range                    | `1`                          |

No secret belongs in `.env` committed to git, a Terraform variable file, or the
task definition. In AWS, secrets live in SSM `SecureString` and are injected by
ECS; GitHub Actions authenticates with OIDC.

## API

Base URL through the edge: `http://localhost:80`. Versioned routes are
`/api/v1/...`; unversioned `/api/...` routes remain as compatibility aliases.

| Method           | Path                                       | Notes                                                       |
| ---------------- | ------------------------------------------ | ----------------------------------------------------------- |
| `GET`            | `/health`, `/health/live`, `/health/ready` | readiness is 503 when a dependency is down                  |
| `GET`            | `/api/v1/productos`                        | paginated, cached, RBAC-protected                           |
| `POST`           | `/api/v1/productos`                        | `operator`/`admin`; opening stock becomes a ledger movement |
| `GET/PUT/DELETE` | `/api/v1/productos/:id`                    | `PUT` never changes stock                                   |
| `GET/POST`       | `/api/v1/ordenes`                          | server-side total; atomic stock reservation                 |
| `GET`            | `/api/v1/ordenes/:id?include=producto`     | BFF aggregation with circuit-breaker fallback               |
| `GET/POST`       | `/api/v1/stock`                            | ledger movements; `Idempotency-Key` supported               |
| `GET`            | `/api/v1/bff/ordenes/:id`                  | gateway BFF route                                           |

See [`docs/api.md`](docs/api.md), [`docs/openapi.yaml`](docs/openapi.yaml) and
[`docs/requests.http`](docs/requests.http).

## Deployment (AWS, optional)

Terraform is split into a bootstrap stack (state bucket, GitHub OIDC identity)
and an application stack (VPC, RDS, ECR, ECS, SSM, alarms). The dev defaults are
cheap on purpose; production guards reject a configuration without NAT, ALB,
ACM and WAF.

```bash
./scripts/bootstrap-backend.sh my-project dev us-east-2
terraform -chdir=terraform init -backend-config=environments/backend-dev.hcl
terraform -chdir=terraform plan  -var-file=environments/dev.tfvars
terraform -chdir=terraform apply -var-file=environments/dev.tfvars
```

Before the first apply, set `project_name`, `owner`, `cost_center` and choose an
`environment`. Production needs `alert_email` and `acm_certificate_arn`, which
are intentionally absent from `prod.tfvars`: export them as
`TF_VAR_alert_email` / `TF_VAR_acm_certificate_arn` locally, or set them once in
CI. `terraform-plan.yml` reads `ALERT_EMAIL` / `ACM_CERTIFICATE_ARN` from the
`terraform-prod` Environment, exports the values as `TF_VAR_*`, and fails
before requesting AWS credentials if either is missing. The bootstrap stack's
`github_repo` is required and must be your `owner/repository`; it scopes the
OIDC trust policy so a fork cannot be assumed by another repository.

- CI/CD: [`.github/workflows/pipeline.yml`](.github/workflows/pipeline.yml)
- Deploy/rollback: [`docs/runbooks/deploy.md`](docs/runbooks/deploy.md),
  [`docs/runbooks/rollback.md`](docs/runbooks/rollback.md)
- Restore drill: [`docs/runbooks/restore.md`](docs/runbooks/restore.md)
- Drift and alerts: [`docs/runbooks/drift.md`](docs/runbooks/drift.md),
  [`docs/runbooks/alert.md`](docs/runbooks/alert.md)
- Security model: [`docs/security/threat-model.md`](docs/security/threat-model.md)
  and [`docs/adr/ADR-007-security-model.md`](docs/adr/ADR-007-security-model.md)

The pipeline deploys only after lint, tests, e2e, audit, secret scanning and
Trivy pass, and only when the repository variable `ENABLE_AWS_DEPLOY` is
`'true'`. Fork, local and pre-bootstrap repositories leave it unset: the build,
image-scan and deploy jobs are skipped with a summary while the rest of the
pipeline stays green. Images are immutable `sha-<commit>` tags resolved to
digests at deploy time. The ECS deployment circuit breaker rolls back unhealthy
revisions.

## Use this as a template

1. Change `project_name` in `terraform/environments/*.tfvars`; it prefixes every
   AWS resource. Update `package.json` names if you want your own workspace
   scope.
2. Set `github_repo` in the bootstrap stack and apply it once per environment.
   Store the deploy role ARN as `AWS_ROLE_ARN` on each GitHub Environment and
   the Terraform role ARN as `AWS_TERRAFORM_ROLE_ARN` on `terraform-<env>` and
   `destroy` (see `docs/runbooks/bootstrap.md`). Set the repository variable
   `ENABLE_AWS_DEPLOY=true` only after bootstrap: it enables `build`,
   `trivy-image` and `deploy` on `main` pushes.
3. Replace the example domain: `migrations/sql/003` and `007` contain demo
   catalog seeds. Remove them for a real deployment, or replace them with your
   own reference data. Keep schema migrations free of business data.
4. Choose an identity provider. The shipped HS256/RS256 verification is enough
   for a demo; for production, point `JWT_ISSUER`/`JWT_AUDIENCE` at your IdP and
   keep the private key outside this repository.
5. Decide whether you need Redis/SQS (`enable_redis`, `enable_sqs`). Both are
   optional and disabled by default in dev.
6. Review `docs/security/threat-model.md` and the residual risks before exposing
   real data. The reference is deliberately single-tenant per deployment
   ([ADR-008](docs/adr/ADR-008-single-tenancy.md)); tenant isolation remains
   future work.

The domain vocabulary is Spanish (`productos`, `ordenes`, `movimientos_stock`)
while the API/errors/docs are English. That is an intentional example; rename
consistently in one expand/contract migration if you need a different model.

## Security

- JWT Bearer + `reader`/`operator`/`admin` roles; fail closed when auth is
  enabled without a key.
- Audit log for every mutation; secrets in SSM; TLS to RDS with a validated CA
  bundle (`verify-full` in production).
- Edge rate limiting, helmet, strict CORS, diagnostics disabled in production.
- Supply chain: Gitleaks, Trivy, npm audit, immutable images, SBOM/provenance.
- Report vulnerabilities privately; see [`SECURITY.md`](SECURITY.md).

## Documentation

Start at [`docs/README.md`](docs/README.md). Useful entry points:

- [Architecture](docs/ARCHITECTURE.md) and [ADRs](docs/adr/README.md)
- [Local development](docs/local-dev.md)
- [API](docs/api.md) and [OpenAPI](docs/openapi.yaml)
- [Data model](docs/data-model.md)
- [Observability](docs/observability.md)
- [Design FAQ](docs/design-faq.md)
- [Contributing](CONTRIBUTING.md), [Governance](docs/GOVERNANCE.md),
  [Support](SUPPORT.md), [Roadmap](ROADMAP.md)

Spanish readers: see [`README.es.md`](README.es.md).

## License

MIT. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
