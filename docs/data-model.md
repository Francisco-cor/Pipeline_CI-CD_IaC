# Data model

PostgreSQL 15. The schema is versioned by `migrations/run.js` with a
`schema_migrations` table, SHA-256 checksums, `pg_advisory_lock` and per-file
transactions (or an explicit `-- migrate:no-transaction` opt-out for concurrent
index builds).

## ER diagram

```mermaid
erDiagram
    productos ||--o{ ordenes : "producto_id"
    productos ||--o{ orden_items : "producto_id"
    ordenes ||--o{ orden_items : "orden_id"
    productos ||--o{ movimientos_stock : "producto_id"
    productos {
        int id PK
        varchar nombre
        numeric precio
        int stock
        timestamptz created_at
        timestamptz updated_at
    }
    ordenes {
        int id PK
        int producto_id FK
        int cantidad
        numeric total
        varchar estado
        timestamptz created_at
        timestamptz updated_at
    }
    orden_items {
        bigint id PK
        int orden_id FK
        int producto_id FK
        int cantidad
        numeric precio_unitario
        numeric subtotal
        timestamptz created_at
    }
    movimientos_stock {
        int id PK
        int producto_id FK
        int cantidad
        varchar tipo
        timestamptz created_at
        timestamptz updated_at
    }
    outbox_events {
        uuid event_id PK
        varchar event_type
        varchar aggregate_type
        bigint aggregate_id
        varchar dedupe_key
        jsonb payload
        int attempts
        timestamptz available_at
        timestamptz locked_at
        timestamptz published_at
        text last_error
        timestamptz created_at
        timestamptz dead_at
    }
    inbox_events {
        uuid event_id PK
        varchar event_type
        timestamptz received_at
        timestamptz processed_at
        text last_error
    }
    idempotency_keys {
        bigint id PK
        varchar scope
        varchar key
        char request_hash
        varchar status
        int response_status
        jsonb response_json
        timestamptz created_at
        timestamptz updated_at
        text actor_sub
        text tenant_id
        timestamptz claimed_at
        timestamptz expires_at
    }
    audit_log {
        bigint id PK
        timestamptz occurred_at
        text actor_sub
        text actor_role
        text tenant_id
        varchar action
        varchar resource
        text resource_id
        int status
        varchar request_id
        jsonb metadata
    }
    schema_migrations {
        text version PK
        text checksum
        timestamptz applied_at
    }
```

## Tables

### productos

- `id SERIAL PK`, `nombre VARCHAR(255) NOT NULL`, `precio NUMERIC(10,2) CHECK >=0`,
  `stock INTEGER DEFAULT 0 CHECK >=0`, `created_at`, `updated_at`.
- Indexes: GIN trigram on `nombre` (`006`), `precio`, `stock`, unique `nombre`
  when the existing data has no duplicates, and `(created_at, id)` for
  deterministic pagination (`010`).
- `stock` is a **projection** of `movimientos_stock`, not a free-form field. The
  trigger in `005` is the only writer; `POST /productos` records opening stock as
  an `entrada` movement in the same transaction.

### ordenes

- `producto_id INTEGER FK productos(id)`, `cantidad CHECK >0`,
  `total NUMERIC(10,2) CHECK >=0`, `estado IN ('pendiente','procesada','cancelada')`
  default `pendiente`, `created_at`, `updated_at` (`004`).
- Indexes: `producto_id`, `estado`, `(created_at, id)`.
- `producto_id` and `cantidad` are the legacy first-line summary kept for the
  BFF and older clients. The authoritative contents are in
  `orden_items` (`018`); `POST /ordenes` accepts `items[]` or the legacy pair.
- The server locks each product, snapshots its price, computes the subtotals and
  inserts `estado='procesada'` in one transaction. The client `total` is
  advisory and ignored.

### orden_items (`018`)

- `orden_id FK ordenes(id) ON DELETE CASCADE`, `producto_id FK productos(id)`,
  `cantidad CHECK >0`, `precio_unitario NUMERIC(10,2)` (snapshot at order time),
  `subtotal NUMERIC(12,2)`, `created_at`.
- Unique `(orden_id, producto_id)`: the API merges duplicate products into one
  line; indexes on `orden_id` and `producto_id`.
- Backfill for orders created before `018` derives the unit price from the stored
  total (`ROUND(total / cantidad, 2)`) and keeps `subtotal = total`, so existing
  totals remain exact even when the division has rounding.
- Totals are enforced in the database: a deferred constraint trigger rejects any
  item insert/update/delete that leaves `SUM(subtotal) <> ordenes.total`, and a
  `BEFORE UPDATE OF total` trigger rejects a direct total edit that does not
  match the items.

### movimientos_stock

- `producto_id FK`, `cantidad INTEGER CHECK >0`,
  `tipo IN ('entrada','salida')`, `created_at`, `updated_at` (`004`).
- Indexes: `producto_id`, `tipo`, `(created_at, id)`.
- Append-only: `012` adds a `BEFORE UPDATE` trigger that raises. Correction is a
  compensating movement, never an edit. `DELETE` remains available to a
  privileged operator for repair and is reversed by the `005` trigger.

### schema_migrations

- `version TEXT PK` (file name), `checksum TEXT`, `applied_at TIMESTAMPTZ`.
- The runner refuses an applied file whose content changed, refuses a pending
  file that sorts before the highest applied version unless
  `MIGRATIONS_ALLOW_OUT_OF_ORDER=true`, and moves the explicit 007→008 rename
  only when the content checksum matches.

### outbox_events / inbox_events (`008`, `015`)

- `outbox_events` stores the event (`event_type`, `aggregate_type`,
  `aggregate_id`, `payload`), a unique `dedupe_key`, and the delivery state
  (`attempts`, `available_at`, `locked_at`, `published_at`, `last_error`).
  `created_at` is the enqueue time and `dead_at` is terminal.
- The producer inserts the domain row and its outbox row in one transaction.
  `queue.js` claims pending rows with `FOR UPDATE SKIP LOCKED`, publishes to
  SQS, and sets `published_at`.
- Retries use exponential backoff. After `OUTBOX_MAX_ATTEMPTS` (default 10),
  `dead_at` marks a terminal failure so the relay stops claiming it; inspect and
  replay it manually.
- `inbox_events` records `event_id` and `event_type` with `received_at` before
  the handler commits, making redeliveries harmless; `processed_at` and
  `last_error` capture the outcome. It stores no payload; add one if you need
  replay evidence.
- Retention (`019`, `scripts/retention.js`): published outbox rows are removed
  after `RETENTION_OUTBOX_DAYS` (7), dead rows after
  `RETENTION_OUTBOX_DEAD_DAYS` (30) and inbox rows after
  `RETENTION_INBOX_DAYS` (30). A dead row follows the dead window even if
  `published_at` is also set, so the classes never overlap. Unpublished,
  non-dead outbox rows are skipped unless the operator opts in with
  `--include-pending`; with SQS disabled they are the only copy of the event.
  The job archives NDJSON before deleting when `--archive-dir` is given; see
  [the retention runbook](runbooks/retention.md) and
  [ADR-009](adr/ADR-009-retention.md).
- Indexes: `idx_outbox_dead` (`015`) and `idx_outbox_pending` (`008`) serve the
  relay/terminal checks; `019` adds `idx_outbox_published_at` (partial,
  published only), `idx_outbox_pending_created_at` (partial, live backlog) and
  `idx_inbox_received_at` for age-based cleanup.

### idempotency_keys (`009`, `014`)

- Unique `(scope, actor_sub, tenant_id, key)`; `request_hash` detects the same
  key with a different body and `status` is `in_progress` or `completed`.
- A completed row replays `response_status`/`response_json`; only 2xx responses
  are stored and 4xx/5xx release the key. `created_at`/`updated_at` track the
  row lifetime.
- `claimed_at`/`expires_at` form a lease. An expired `in_progress` row can be
  taken over by the next request. A cleanup timer deletes expired rows.
- The key is scoped by the JWT `sub`/`tenant_id`, so two callers cannot replay
  each other's response.

### audit_log (`011`)

- `actor_sub`, `actor_role`, `tenant_id`, `action`, `resource`, `resource_id`,
  `status`, `request_id`, `metadata JSONB`, `occurred_at`.
- Written best-effort on `res.finish` for mutating methods. It is **not**
  append-only at the database level. Rows older than `RETENTION_AUDIT_DAYS`
  (90 by default) are removed by `scripts/retention.js` after an optional
  NDJSON archive; see [the retention runbook](runbooks/retention.md) and
  [ADR-009](adr/ADR-009-retention.md).

## Triggers

### updated_at (`002`, `004`)

`set_updated_at()` sets `NEW.updated_at = NOW()` on `BEFORE UPDATE` for
`productos`, `ordenes` and `movimientos_stock`. `017` re-creates these triggers
with a `tgrelid` check for the same multi-schema reason as `016`.

### Stock invariant (`005`, `012`, `016`)

`check_and_update_stock()` runs `AFTER INSERT`/`AFTER DELETE` on
`movimientos_stock`:

- `entrada` adds `cantidad` to `productos.stock`;
- `salida` subtracts it and raises `stock insuficiente…` when the result would be
  negative;
- a row lock on `productos` serializes concurrent movements;
- `UPDATE` is rejected by `012` before it can reach this function.
- `005` checked only the trigger name when creating the insert/delete triggers;
  because `pg_trigger` is database-wide, a second schema (per-worker test
  schemas, preview branches) silently skipped them. `016` re-creates them with a
  `tgrelid` check, matching `012`.

The application maps the trigger exception to `409 STOCK_CONFLICT`.

### Order totals (`018`)

`enforce_orden_items_total()` is a `DEFERRABLE INITIALLY DEFERRED` constraint
trigger on `orden_items`; at commit it compares `SUM(subtotal)` with the order
total and raises otherwise. `check_orden_total_matches_items()` is a
`BEFORE UPDATE OF total` trigger on `ordenes` for direct edits. The service
still computes the total from the locked prices; the triggers make the database
the final authority.

### Opening balances (`013`)

Products created before the invariant existed (the demo seeds) had stock without
a ledger row. `013` creates the missing opening `entrada`, restores the target
balance, and publishes the corresponding `stock.actualizado` outbox event. New
products go through `POST /productos`, which does the same in its transaction.

The reconciliation query is enforced by `scripts/check-stock-ledger.js` and by
CI after migrations:

```sql
SELECT p.id, p.nombre, p.stock,
       COALESCE(SUM(CASE WHEN m.tipo = 'entrada' THEN m.cantidad ELSE -m.cantidad END), 0) AS ledger
FROM productos p
LEFT JOIN movimientos_stock m ON m.producto_id = p.id
GROUP BY p.id, p.nombre, p.stock
HAVING p.stock <> COALESCE(SUM(CASE WHEN m.tipo = 'entrada' THEN m.cantidad ELSE -m.cantidad END), 0);
```

## Migrations

| File                                    | Description                                                        |
| --------------------------------------- | ------------------------------------------------------------------ |
| `001_initial.sql`                       | Core tables, FKs, CHECKs and basic indexes                         |
| `002_updated_at_trigger.sql`            | `set_updated_at()` + products trigger                              |
| `003_industrial_bom_seed.sql`           | Demo catalog seed (remove for a real deployment)                   |
| `004_updated_at_ordenes_stock.sql`      | `updated_at` + triggers on orders/stock                            |
| `005_stock_invariant.sql`               | Stock ledger trigger                                               |
| `006_trigram_search.sql`                | `pg_trgm`, GIN, price/stock/state indexes, conditional unique name |
| `007_additional_bom_seed.sql`           | Additional demo catalog rows                                       |
| `008_outbox_inbox.sql`                  | Transactional outbox/inbox                                         |
| `009_idempotency_keys.sql`              | Idempotency table and unique key                                   |
| `010_pagination_indexes.sql`            | Composite `(created_at, id)` indexes                               |
| `011_audit_log.sql`                     | Audit trail                                                        |
| `012_stock_append_only.sql`             | Reject `UPDATE movimientos_stock`                                  |
| `013_opening_stock_ledger.sql`          | Backfill opening balances + events                                 |
| `014_idempotency_principal.sql`         | Principal-scoped keys, leases                                      |
| `015_outbox_dead_letter.sql`            | Terminal `dead_at` state                                           |
| `016_stock_trigger_per_table.sql`       | Stock triggers scoped by table for multi-schema databases          |
| `017_updated_at_triggers_per_table.sql` | `updated_at` triggers scoped by table                              |
| `018_order_items.sql`                   | Line items, unit-price snapshots, enforced totals                  |
| `019_retention_indexes.sql`             | Indexes for age-based audit/outbox/inbox cleanup                   |

`migrations/run.js` is the only supported runner. It sets a connect timeout,
retries connection and advisory lock acquisition, pins `search_path`, applies
each file in a transaction, and records the checksum. It is not a full migration
platform: there are no down migrations and destructive DDL needs an
expand/contract plan.

## Seeds and test data

`003` and `007` run in every environment because they are ordinary migrations.
Remove them for a real deployment, or replace them with your own reference data;
do not put environment-specific or customer data in schema migrations. Tests
seed products through `@erp/test-helpers`, which writes the opening movement
instead of assigning `productos.stock` directly.

## Known gaps

- No `tenant_id` columns or row-level security. A tenant-scoped JWT currently
  sees every row; multi-tenancy is future work.
- No order line items or unit-price snapshot; one product per order.
- Retention is application-driven (`scripts/retention.js`); `audit_log`,
  `outbox_events` and `inbox_events` are not partitioned. Partition by month
  only if volume makes batched deletes or VACUUM impractical
  ([ADR-009](adr/ADR-009-retention.md)).
- All containers share the RDS master credential; a runtime role with narrower
  grants (and an append-only audit table) is future work.

## Local verification

```bash
docker compose up -d --wait postgres
DATABASE_URL=postgresql://erpadmin:test_password@localhost:5432/erpdb \
  node migrations/run.js
DATABASE_URL=postgresql://erpadmin:test_password@localhost:5432/erpdb \
  node scripts/check-stock-ledger.js
```
