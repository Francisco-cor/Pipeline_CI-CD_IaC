# ADR-009: Retention and archival for audit, outbox and inbox

## Status

Accepted

## Date

2026-12-01

## Context

`audit_log`, `outbox_events` and `inbox_events` grow for the lifetime of the
deployment. In the default production configuration `enable_sqs=false`
(`terraform/environments/prod.tfvars`), the relay never starts, so every domain
write leaves an unpublished outbox row and nothing drains it. The audit and
inbox tables have the same unbounded-growth problem without a queue at all.

The data model documented this as a known gap: no retention, no partitioning
and no archival path. Leaving it open means RDS storage and backups grow
linearly, the partial `idx_outbox_pending` index covers more rows every day and
`getOutboxStats()` gets slower. Deleting the rows is not free either: the audit
trail is security evidence, the outbox may be the only copy of an event when
SQS is off, and an accidental `DELETE` has no local undo.

Forces:

- **Correctness:** retention must not delete an event before its redelivery
  window or while it is the only copy.
- **Operational safety:** a cleanup job must not lock the tables or run twice
  concurrently, and it must be testable without touching `public`.
- **Cost:** batched deletes plus indexes are cheap at the current volume;
  partitioning is a larger migration and query change.
- **Security:** archives of payloads and audit rows are sensitive and the
  database remains the only writer; immutability is a separate control.

## Decision

1. **Age windows.** `scripts/retention.js` deletes rows older than these
   windows, configurable by flag and `RETENTION_*` environment variable:
   - `audit_log.occurred_at` — 90 days;
   - `outbox_events.published_at` (published, not dead) — 7 days;
   - `outbox_events.dead_at` — 30 days;
   - `inbox_events.received_at` — 30 days;
   - `outbox_events.created_at` for unpublished, non-dead rows — 30 days, but
     **only** with `--include-pending`.
2. **Dry-run by default.** The job only deletes with `--apply`. Every run
   acquires `pg_try_advisory_lock(727727729)` (a different key from the
   migration runner's `727727727`) and exits `1` without deleting if another
   retention run holds it.
3. **Batched, per-transaction deletes.** Each class selects at most `--batch`
   rows (default 1000) with `ORDER BY <age column> LIMIT n FOR UPDATE SKIP
LOCKED`, deletes them by `ctid` in the same transaction and repeats up to
   `--max-batches` (default 1000) per class. The cap is per class; a truncated
   run reports `truncated: true` and must be re-run.
4. **Optional NDJSON archive before delete.** With `--archive-dir`, each class
   writes one NDJSON file per run (one row per line, mode `0600`, no `ctid`),
   fsyncs the batch and only then runs the `DELETE`. If the archive write
   fails, the transaction rolls back and the run aborts; without `--archive-dir`
   the rows are deleted in place and are not recoverable. The archive is a
   plain export, not a WORM store.
5. **Pending outbox is opt-in.** With SQS disabled, unpublished rows are the
   only copy of the event. The job reports their count as `skippedPending` and
   leaves them untouched unless an operator explicitly passes
   `--include-pending`.
6. **Idempotency keys stay with the services.** `cleanupIdempotencyKeys()`
   already runs on a timer in `ordenes` and `stock`; the retention job does not
   duplicate it.
7. **Indexes now, partitioning later.** Migration `019_retention_indexes.sql`
   adds the narrow indexes the delete predicates need (published rows, live
   pending rows, inbox `received_at`) and reuses `idx_audit_log_occurred_at`,
   `idx_outbox_dead` and `idx_idempotency_expires_at`. The tables are not
   partitioned. Revisit partitioning when volume makes batched deletes or
   VACUUM impractical (for example, when a daily run cannot finish inside the
   maintenance window or table bloat dominates storage).
8. **Scheduling is external.** There is no in-process timer and no Terraform
   scheduled task yet. Run the same command from EventBridge Scheduler + ECS
   `RunTask` or from cron as described in `docs/runbooks/retention.md`.

## Consequences

**Positive**

- Storage growth is bounded and predictable; the partial outbox index covers
  only the rows that can still be claimed or cleaned.
- Deletes are short and lock only the selected batch, so producers, consumers
  and the relay keep working during a run.
- The advisory lock makes concurrent scheduled and manual runs safe, and the
  dry-run default makes the job safe to exercise in production.
- The archive gives a per-class, per-run copy before an irreversible delete and
  fits the existing backup/PITR model instead of replacing it.

**Negative / trade-offs accepted**

- Deletion is permanent unless `--archive-dir` is used; the archive is not
  tamper-evident and must be protected and rotated as sensitive data.
- The job needs database access and an operator/scheduler; no image or ECS
  scheduled task is provisioned by this change, so scheduling remains a
  follow-up.
- A run can be truncated at `--max-batches`; the next run continues, but space
  is not reclaimed until the backlog is gone and VACUUM runs.
- Audit rows older than 90 days are gone from the database. Deployments with a
  longer legal/contractual requirement must raise `RETENTION_AUDIT_DAYS` and
  export to an immutable store.
- Cutoffs are computed on the job host; host/DB clock skew can shift the
  effective window by the skew amount.

## Alternatives Considered

1. **Partition the three tables by month and drop partitions.** The cleanest
   long-term lifecycle tool and much cheaper than `DELETE` at high volume, but
   it requires a table rewrite/backfill, partition-aware queries and handling
   of the outbox primary key and unique indexes. Rejected for now: current
   volume does not justify it, and the ADR keeps it as the next step when
   batched deletes or VACUUM stop fitting the window.
2. **Run the cleanup from a timer inside `ordenes`/`stock`.** Rejected: every
   replica would schedule it, it couples data lifecycle to a service
   deployment, and a crashed/leaked connection changes the semantics. The
   advisory lock would mitigate double runs, but an external one-shot job is
   easier to observe and retry.
3. **Delete pending rows by default.** Rejected: with `enable_sqs=false` those
   rows are the only copy of the event and deleting them silently loses data.
4. **Archive everything permanently and never delete.** Rejected: it moves the
   growth problem to the database (or requires an external store) and keeps the
   outbox backlog and index bloat forever.
5. **Use `pg_cron` or a database TTL.** Rejected: `pg_cron` is not part of the
   supported PostgreSQL 15 RDS setup, and a trigger-based TTL would add write
   amplification to the hot path.
6. **Archive directly to S3 in the job.** Deferred: it adds AWS credentials and
   an SDK dependency to an otherwise local, testable script. Syncing the NDJSON
   directory to S3/Object Lock after the run is an operational choice and can
   become the default once a scheduled task exists.

## References

- `scripts/retention.js` — implementation, flags and JSON summary.
- `migrations/sql/019_retention_indexes.sql` — cleanup indexes.
- `migrations/sql/011_audit_log.sql`, `015_outbox_dead_letter.sql`,
  `014_idempotency_principal.sql` — reused indexes.
- `packages/shared/src/idempotency.js` — existing idempotency cleanup timer.
- `docs/runbooks/retention.md` — operation, scheduling and NDJSON restore.
- `docs/data-model.md`, `docs/security/rotation.md` §9.
- `ROADMAP.md` — partitioning note.
- `terraform/environments/prod.tfvars` — `enable_sqs=false` default.
