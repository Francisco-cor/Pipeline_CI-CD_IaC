# API

Base URL through the edge: `http://localhost:80` in compose. Direct service
ports are `3001`–`3004`. OpenAPI 3.1: [`openapi.yaml`](openapi.yaml).

## Versioning

- **Recommended:** `/api/v1/productos`, `/api/v1/ordenes`, `/api/v1/stock`,
  `/api/v1/bff/...`.
- **Compatibility aliases:** `/api/productos`, `/api/ordenes`, `/api/stock`
  (same router).
- Services also expose the bare `/productos`, `/ordenes`, `/stock` paths when
  called directly; use the edge for normal traffic.

## Health

| Endpoint                                       | Meaning                                                                     |
| ---------------------------------------------- | --------------------------------------------------------------------------- |
| `GET /health` (nginx)                          | edge liveness, no upstream call                                             |
| `GET /health/live` (through the edge)          | productos liveness, no DB                                                   |
| `GET /health/ready`                            | readiness: 200 when the DB is reachable, **503** when not or while draining |
| `GET /api/v1/{productos,ordenes,stock}/health` | per-service readiness                                                       |
| `GET /health/details`                          | diagnostics: pool, memory, uptime; 404 in production                        |

ECS uses `/health/live` for container health so a database failover does not
restart the task in a loop, and the nginx container keeps its static `/health`.
The ALB target group uses `/health/ready`, which nginx proxies to the productos
readiness check (DB reachable, **503** otherwise), so a task with a broken
database leaves rotation instead of serving errors.

## Cache

`GET /productos` (list) and `GET /productos/:id` (detail) are cached for
`CACHE_TTL` seconds (default 30) and report `X-Cache: HIT` or `MISS`. Mutations
invalidate the list and the affected detail key before responding:
`POST`/`PUT`/`DELETE /productos`, `POST /ordenes` and `POST /stock`.

Invalidation is only effective when every writer shares the same `REDIS_URL`:

- compose injects `REDIS_URL=redis://redis:6379` into `productos`, `ordenes` and
  `stock`, so a write on any replica is visible to the next read.
- in ECS both the ElastiCache secret and `CACHE_ENABLED` derive from
  `enable_redis`; with Redis disabled, `productos` starts with
  `CACHE_ENABLED=false` and reads PostgreSQL instead of keeping a per-task
  memory cache that no other task can invalidate.
- if Redis is down at runtime, each process falls back to its in-memory mirror.
  Until the TTL expires a cached read can then lag the committed stock by up to
  `CACHE_TTL` seconds. Reservations are not affected: orders revalidate stock
  under `SELECT ... FOR UPDATE` inside the transaction.

## Pagination

```http
GET /api/v1/productos?page=1&limit=20&sort=created_at_desc
```

- `page` 1..10000, default 1; `limit` 1..100, default 20.
- `sort`: `created_at_desc` (default) or `created_at_asc`. The SQL order is
  `(created_at, id)`, deterministic and backed by composite indexes.
- Headers: `X-Total-Count`, `X-Page`, `X-Limit`, `X-Total-Pages`, and RFC5988
  `Link` with `self`, `first`, `prev`, `next`, `last`. Link targets are relative
  and preserve `sort` and future filters, so they survive a TLS-terminating
  proxy.
- Body: `{ data: [], count, total, page, limit }`. `count` is the current page
  size and is kept for compatibility.

## Validation

Zod schemas live in `packages/shared/src/validate.js`.

- `POST /productos`: `nombre` 1–255, `precio` 0..99999999.99, optional initial
  `stock` (0..2147483647). Opening stock is written as a ledger movement.
- `PUT /productos/:id`: only `nombre` and `precio`. Stock is never editable here.
- `POST /ordenes`: send `items: [{ producto_id, cantidad }]` (preferred) or the
  legacy `producto_id` + `cantidad` pair; `cantidad` is 1..2147483647 and
  duplicate products are merged. `total` is advisory and ignored: the server
  locks each product, snapshots its unit price into `orden_items`, computes each
  subtotal and reserves stock in the same transaction. The database rejects any
  later total/item edit that does not match `SUM(subtotal)`.
- `POST /stock`: `producto_id`, `cantidad`, `tipo` in `entrada|salida`.

A validation failure returns `400 VALIDATION_ERROR` with
`details: [{ path, message, code }]`. Other operational errors may attach an
object instead (for example `503` uses `details: { upstream, requestId }` and
database conflicts use `details: { pgCode }`).

## Errors

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "validation failed",
    "details": [{ "path": "precio", "message": "Expected number", "code": "invalid_type" }],
    "requestId": "..."
  }
}
```

| Code                                               | HTTP | When                                       |
| -------------------------------------------------- | ---- | ------------------------------------------ |
| `VALIDATION_ERROR`                                 | 400  | Zod, malformed JSON, invalid id, overflow  |
| `UNAUTHORIZED` / `INVALID_TOKEN` / `TOKEN_EXPIRED` | 401  | missing, invalid or expired JWT            |
| `FORBIDDEN`                                        | 403  | role/scope cannot perform the operation    |
| `NOT_FOUND`                                        | 404  | missing route/resource                     |
| `STOCK_CONFLICT`                                   | 409  | exit or order without enough stock         |
| `CONFLICT`                                         | 409  | unique/FK constraint                       |
| `IDEMPOTENCY_KEY_REUSED`                           | 409  | same key with a different body             |
| `IDEMPOTENCY_IN_PROGRESS`                          | 409  | original request is still in flight        |
| `UPSTREAM_UNAVAILABLE`                             | 503  | BFF cannot reach the orders service        |
| `RETRY_LATER`                                      | 503  | deadlock/serialization conflict; retry     |
| `DB_UNAVAILABLE`                                   | 503  | database at capacity; retry later          |
| `INTERNAL_ERROR`                                   | 500  | unexpected error; details are never leaked |

`RETRY_LATER` and `DB_UNAVAILABLE` are transient: the transaction was rolled
back, so the request can be retried with backoff (keep the same
`Idempotency-Key` for `POST` requests). Unmapped PostgreSQL errors are reported
as `INTERNAL_ERROR` and never expose the SQLSTATE or the database message.

Every response carries `X-Request-Id`; a client-supplied value is preserved only
if it is 1–128 safe characters.

## Authentication and RBAC

Data routes require `Authorization: Bearer <JWT>` when `AUTH_ENABLED=true`
(always true in deployed environments; false locally by default).

- HS256 with `JWT_SECRET`, or RS256 with `JWT_PUBLIC_KEY`; optional
  `JWT_ISSUER`/`JWT_AUDIENCE` claim checks.
- Roles: `reader` (GET), `operator` (GET + POST/PUT), `admin` (also DELETE).
- Scopes (`scopes` or `scope` claim) are additive and checked with
  `requireScope` on endpoints that need them.
- With auth enabled and no verification key the service refuses to boot; a
  running service returns `503 AUTH_NOT_CONFIGURED` instead of bypassing auth.
- Public routes: `GET /`, `/health`, `/health/live`, `/health/ready`.
  Diagnostics (`/metrics`, `/health/details`, `/_circuit`, `/bff/health`) return
  404 in production unless `ENABLE_DIAGNOSTICS=true`.

Local token:

```bash
export JWT_SECRET=dev-only-secret
TOKEN=$(node scripts/issue-token.js --sub alice --role admin --tenant acme)
curl -H "Authorization: Bearer $TOKEN" http://localhost:80/api/v1/productos
```

## Idempotency

`POST /api/v1/ordenes` and `POST /api/v1/stock` accept `Idempotency-Key`.

- Same key + same body + same principal → replays the original 2xx response
  with `Idempotent-Replayed: true`.
- Same key + different body → `409 IDEMPOTENCY_KEY_REUSED`.
- Identity includes `sub` and `tenant_id`; two users cannot replay each other's
  response.
- Only 2xx responses are cached. A 4xx/5xx releases the key so the client can
  retry (for example after stock is replenished).
- A crashed original leaves an `in_progress` lease that the next request can
  take over after it expires. A background timer deletes expired rows
  (`IDEMPOTENCY_TTL_HOURS`, default 24).

## Stock ledger

`productos.stock` is a projection of `movimientos_stock`:

- `POST /productos` with initial stock inserts an `entrada` and publishes
  `stock.actualizado` in the same transaction.
- `POST /ordenes` locks each product row (sorted by `producto_id`), checks
  availability, inserts the order, one `orden_items` line per product with the
  unit-price snapshot, one `salida` per line and the outbox events, then commits
  atomically. A 201 means stock was reserved once and the total matches the
  items.
- `POST /stock` is the manual adjustment path; it is idempotent and invalidates
  the product cache before returning the 201.
- `PUT /productos/:id` never changes stock. Editing a movement is rejected by a
  database trigger; use a compensating movement.

## Audit

Every mutation writes `audit_log` (`actor_sub`, `actor_role`, `tenant_id`,
`action`, `resource`, `resource_id`, `status`, `request_id`, `metadata`). The
insert is best-effort: an audit failure is logged as `audit_write_failed` and
does not change the response. `AUDIT_ENABLED=false` disables writes (not
recommended in production).

## Transport and edge

- PostgreSQL: `DB_SSL_MODE=verify-full` in production with the AWS RDS CA bundle
  in `certs/rds-ca-bundle.pem`; `rds.force_ssl=1` on the parameter group.
- Redis: `rediss://` + AUTH token, injected from SSM as an ECS secret.
- SQS: managed SSE and a queue policy that denies non-TLS transport.
- CORS: `CORS_ORIGIN` is a comma-separated allowlist. Production without an
  allowlist emits no CORS headers (fail closed); dev/test use `*`.
- Rate limit: NGINX `30r/s` with burst 60, and a per-process application limiter
  (100/min by default). `TRUST_PROXY` controls which `X-Forwarded-For` hops are
  trusted; the edge sets `X-Real-IP` and overwrites `X-Forwarded-For` on the BFF
  hop.

## Examples

```bash
# Health
curl -i http://localhost:80/health
curl -i http://localhost:80/api/v1/productos/health/ready

# Paginated products with cache
curl -i "http://localhost:80/api/v1/productos?page=2&limit=5&sort=created_at_asc"
curl -i "http://localhost:80/api/v1/productos?limit=1" | grep -i x-cache

# Create a product with opening stock
curl -X POST http://localhost:80/api/v1/productos \
  -H "Content-Type: application/json" \
  -d '{"nombre":"Bolt M8","precio":0.35,"stock":100}'

# Idempotent order
curl -X POST http://localhost:80/api/v1/ordenes \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: order-2026-0001" \
  -d '{"producto_id":1,"cantidad":2}'

# BFF through the gateway
curl "http://localhost:80/api/v1/bff/ordenes/1?include=producto" | jq

# Manual stock movement (409 when selling more than available)
curl -X POST http://localhost:80/api/v1/stock \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: stock-2026-0001" \
  -d '{"producto_id":1,"cantidad":5,"tipo":"entrada"}'
```

## Collections

- [`requests.http`](requests.http) for the VS Code REST Client.
- [`openapi.yaml`](openapi.yaml) imports into Insomnia/Postman.
- No Bruno collection is versioned; the old reference was never committed.
