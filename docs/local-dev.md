# Local development

Run the whole stack with Docker Compose. No AWS account is required.

## Prerequisites

- Node.js 24.15+ (`.nvmrc`, `.tool-versions`).
- Docker Engine with Compose v2.
- `make` (optional; every target has a script/command equivalent).

## First run

```bash
cp .env.example .env
make doctor      # node, Docker, .env, RDS CA, ports and disk preflight
make setup       # npm ci + postgres healthy + migrations
make dev         # compose with hot reload
```

`make doctor` exits non-zero when a hard requirement is missing (Node < 24.15,
Docker daemon down, incoherent auth configuration, invalid CA bundle). Busy
ports are warnings: the stack may already be running.

`make setup` installs the workspace, starts only PostgreSQL and applies the
migrations. `make dev` builds the services with `INSTALL_DEV=true` (so nodemon
and jest are present), mounts `services/*/src` and `packages/shared/src`, and
runs `npm run dev`. There is no `node_modules` volume: the rebuilt image is the
source of truth, so a stale volume cannot hide dev dependencies.

```bash
make logs        # follow all logs
make down        # stop
make nuke        # stop and delete the postgres volume
```

The API is at `http://localhost:80` through NGINX. Direct ports are `3001`–
`3004`. The optional dashboard is `http://localhost:8080`:

```bash
docker compose --profile frontend up -d --build
```

## Compose layout

- `docker-compose.yml` is the production-like base: PostgreSQL, the migrations
  init container (`service_completed_successfully`), the four services, NGINX
  and Redis. It does not publish Redis to the host.
- `docker-compose.override.yml` is applied automatically by `make dev`: source
  mounts, `npm run dev`, `INSTALL_DEV=true`, development environment.
- `make prod` (or `docker compose -f docker-compose.yml up --build`) runs
  without the override and therefore without hot reload.

PostgreSQL publishes `5432` so integration tests and `make test` can connect to
`localhost`. Override `POSTGRES_PORT` if it collides with a local database.
Redis is internal-only (`redis://redis:6379`); the app also has an in-memory
fallback when `REDIS_URL` is empty.

### Container hardening

Every stateless container (`migrations`, the four services, `nginx`, `frontend`)
runs with `no-new-privileges`, `cap_drop: [ALL]`, a read-only root filesystem
and a 16 MB `/tmp` tmpfs; limits and log rotation live in the `x-stateless`
anchor of `docker-compose.yml`. NGINX also keeps `/var/cache/nginx` and
`/var/run` on tmpfs and adds only `CHOWN`, `SETUID`, `SETGID` and
`NET_BIND_SERVICE` (the dashboard listens on 8080, so it omits the last one).
The official entrypoint detects the read-only root and skips its configuration
rewrite, so no Dockerfile override is needed.

`postgres`, `redis` and `jaeger` are the documented exception: they own data or
runtime state and keep a writable root and the default capabilities.

Integration tests never write the `public` schema: each Jest worker creates and
migrates `test_<service>_w<N>` before every test file (see
`packages/test-helpers/src/schema.js`). Re-running the suite therefore cannot
pollute the products, orders or stock rows you use in the dashboard. The
schemas are dropped and recreated on the next run; `make nuke` removes the whole
volume.

## Hot reload

Edit `services/*/src/**` or `packages/shared/src/**`; nodemon restarts the
affected service. The shared source is bind-mounted read-only, so a file created
by a tool must be readable by uid 1001 inside the container (normal `0644`).
If a service starts with `nodemon: not found`, rebuild without an old image
cache: `docker compose build --no-cache productos`.

## Services and data

- `@erp/shared` is linked by the root workspace; services import it by name.
- `POST /productos` writes opening stock as a ledger movement. Tests use
  `packages/test-helpers`, which does the same.
- The demo seeds from migrations 003/007 are for local exploration. Remove them
  before a real deployment.
- `scripts/e2e.sh` expects the base stack (no override) at `http://localhost:80`
  and creates uniquely named data, so it is safe to re-run.

## Verify

```bash
make test-unit    # shared (except DB idempotency) + gateway, no DB
make test         # all workspaces against local postgres
make test-e2e-ui  # Playwright + axe against the dashboard (frontend profile)
make verify       # lint, format, migration lint, compose, terraform, RDS CA check
make verify-full  # verify + docs links + tests + ledger + data-model check
```

`make test-e2e-ui` builds the `frontend` profile, runs Chromium from
`npx playwright install chromium`, checks the dashboard flows, fails on
serious/critical WCAG A/AA violations and asserts there is no horizontal
overflow at 360 px. Set `E2E_BASE_URL` to test another origin.

## Troubleshooting

| Symptom                                   | Likely cause                               | Fix                                                                          |
| ----------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------- |
| `migrations` exits 1                      | `DATABASE_URL` wrong or postgres unhealthy | `docker compose logs postgres migrations`                                    |
| service health 500/503 `db: disconnected` | wrong host/port or DB not ready            | inside compose use `postgres:5432`, not `localhost`                          |
| nginx 502 after a rebuild                 | stale upstream DNS                         | the local config re-resolves every 10s; recreate `nginx`                     |
| `nodemon: not found`                      | image built without dev deps               | `docker compose build --no-cache productos` (or all services)                |
| host port already allocated               | another postgres/redis/nginx               | set `POSTGRES_PORT`, `NGINX_PORT`, `FRONTEND_PORT` or stop the other process |
| `EACCES` on a mounted source file         | file mode too restrictive                  | `chmod 644 <file>`                                                           |
| `require('@erp/shared')` not found        | workspace not installed                    | `npm ci` at the repo root                                                    |
