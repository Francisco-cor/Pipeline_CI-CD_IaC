# Contributing

Thanks for taking the time to contribute. This project is a reference stack:
changes should keep it runnable for someone who has never seen it before, not
just for the environment where it was written.

## Before you start

- **Node.js 24.15+** (`.nvmrc`, `.tool-versions`).
- **Docker Engine + Compose v2** for the integration stack.
- **Terraform 1.7+** only if you change `terraform/`.
- **AWS CLI v2** only for manual deploys; CI uses OIDC and no long-lived keys.
- An editor that respects `.editorconfig` and Prettier.

If you prefer a container, open the repository with the included devcontainer
(`.devcontainer/devcontainer.json`, Node 24 + Docker-in-Docker + Terraform) and
run `make doctor` after `npm ci`.

## Setup

```bash
git clone <your-fork-url> microservices-stack
cd microservices-stack
cp .env.example .env
make doctor         # node/docker/.env/RDS CA/ports/disk preflight
make setup          # npm ci + postgres healthy + migrations
make hooks          # enable .githooks/pre-commit
```

`make setup` prepares the database; it does not start the app. Use `make dev`
for the hot-reload stack, `make prod` for a production-like compose run, and
`make test-unit` for the tests that do not need PostgreSQL.

## Run the stack

```bash
make dev                    # compose + nodemon (hot reload)
make logs                   # follow logs
make down                   # stop
docker compose --profile frontend up --build   # optional dashboard
bash scripts/e2e.sh         # end-to-end smoke against http://localhost:80
```

The API is exposed through NGINX at `http://localhost:80`; direct service ports
are `3001`–`3004`. Local auth is off by default; see `.env.example` and
`docs/api.md` to enable it.

## Verify before opening a PR

```bash
make verify        # lint + format + compose config + terraform + RDS CA check
make verify-full   # verify + docs links + tests against real PostgreSQL + ledger
```

If Docker is unavailable, the minimum is:

```bash
make lint
make format-check
make docs-links
node scripts/check-workflows.js # workflow policy invariants
make test-unit
```

## Tests

- Each workspace runs Jest with a coverage ratchet in its `package.json`.
- `packages/shared` and `svc-gateway` run without a database; the shared
  idempotency suite needs PostgreSQL.
- Service suites use a real PostgreSQL instance. Each Jest worker gets its own
  schema (`test_<service>_w<N>`, recreated per test file by
  `packages/test-helpers/src/schema.js`), so parallel files cannot truncate each
  other's tables and the developer's `public` schema is never written. Stock is
  always seeded through the ledger (`packages/test-helpers`); tests must not
  write `productos.stock` directly. When the Jest run ends, `globalTeardown`
  drops every `test_<service>_w<N>` schema; set `TEST_KEEP_SCHEMA=true` to keep
  them for debugging.
- End-to-end: `docker compose -f docker-compose.yml up -d --build --wait` then
  `bash scripts/e2e.sh`. Down with `docker compose -f docker-compose.yml down -v`.
- Dashboard: `npx playwright install chromium` once, then `make test-e2e-ui`
  (starts the `frontend` compose profile). The suite creates a uniquely named
  product and fails on serious/critical WCAG A/AA axe violations or horizontal
  overflow at 360 px.
- If you touch `migrations/sql/*`, the migration must be idempotent, checksum
  safe, and ordered after the highest applied migration. CI applies it twice and
  reconciles the stock ledger.

## Style

- Prettier for JS/JSON/Markdown/YAML; ESLint for JS.
- One logical change per commit. Conventional Commits:
  `type(scope): imperative summary` with `feat`, `fix`, `docs`, `ci`, `chore`,
  `refactor`, `test`, `perf`, `build`, `style`, `revert`, `sec` or `infra`.
- Subject in the imperative, no trailing period, header ≤ 100 characters.
- The pre-commit hook runs Prettier, ESLint and `terraform fmt -check` on staged
  files. A missing tool is skipped with a message; a failing installed tool
  blocks the commit.
- Do not add secrets, personal access tokens, account IDs, email addresses or
  environment-specific ARNs to tracked files.

## Branches and pull requests

- Branch from `main`: `feat/<scope>`, `fix/<scope>`, `docs/<scope>`,
  `chore/<scope>`.
- One PR = one scope. Architecture or cost/security trade-offs need an ADR in
  `docs/adr/`.
- Fill in the PR template, including how to reproduce the change and the
  residual risk.
- `CI required` is the only required check; it aggregates lint, format, tests,
  e2e, security scans, Terraform checks, workflow policy and docs links.
- Release is automated from `main` by semantic-release after a successful
  pipeline run; do not edit `CHANGELOG.md` by hand.

## Database and API changes

- Schema changes: new numbered file in `migrations/sql/`; never edit an applied
  file (the checksum gate will reject it). Use expand/contract for destructive
  changes.
- API changes: update `docs/openapi.yaml`, `docs/api.md`, and the examples in
  `docs/requests.http` in the same PR.
- Error shape: `{ "error": { "code", "message", "details?", "requestId" } }`.
  Do not return a raw stack trace or a database error to a client.
- Idempotency: unsafe POSTs that accept `Idempotency-Key` must stay replayable
  and must not cache 4xx/5xx responses.

## Terraform

```bash
terraform -chdir=terraform fmt -recursive
terraform -chdir=terraform init -backend=false
terraform -chdir=terraform validate
```

- Never commit state, plans or `*.tfvars` with secrets.
- A new variable needs a description, a type, a safe default (or a clear
  required marker) and validation when a bad value would reach AWS.
- Names and tags come from `project_name`/`environment`; avoid author-specific
  defaults so forks are safe.

## Security

- Report vulnerabilities privately (see [`SECURITY.md`](SECURITY.md)), never in a
  public issue or PR.
- Keep auth and RBAC fail closed; diagnostics disabled in production.
- No secrets in logs. Use `DB_SSL_MODE=verify-full` for production PostgreSQL.
- New dependencies need a reason and must pass `npm audit --omit=dev --audit-level=high`.

## Documentation

- English is the primary language. Spanish is kept for the translation and for
  operational history where it adds context.
- Relative links are checked in CI (`scripts/check-docs-links.sh`).
- Start from [`docs/README.md`](docs/README.md); keep the docs index current.

## Questions

Open a discussion or an issue using the templates in `.github/ISSUE_TEMPLATE/`.
For anything security-related, use the private channel in `SECURITY.md`.
