-- Age-based retention for the event and audit tables.
--
-- scripts/retention.js deletes rows in small batches with a predicate such as
-- `occurred_at < cutoff` or `published_at < cutoff`. Without a matching index
-- every batch degrades to a sequential scan of the table that grows without
-- bound when SQS is disabled (the outbox is write-only in that mode).
--
-- The indexes are partial where it matters, so the cost on the write path is
-- proportional to the rows that can be retained, not to the whole table:
--   * idx_outbox_published_at indexes only rows that were delivered. Pending
--     backlog rows add no entries; the deletion scans just the published tail.
--   * idx_outbox_pending_created_at indexes only the live backlog (not
--     published and not dead). The relay keeps using idx_outbox_pending
--     (available_at, created_at) for claiming; this one serves the opt-in
--     pending cleanup ordered by age.
--   * idx_inbox_received_at indexes every inbox row because the table has no
--     terminal timestamp after which a row could be excluded; processed_at is
--     nullable independently of received_at.
--
-- Outbox dead rows are already covered by idx_outbox_dead (015), audit_log by
-- idx_audit_log_occurred_at (011) and idempotency_keys by
-- idx_idempotency_expires_at (014). Those indexes are reused as-is; this
-- migration does not duplicate them.
--
-- Plain (non-concurrent) builds keep the migration transactional. On a very
-- large production table, build the index manually with CREATE INDEX
-- CONCURRENTLY under `-- migrate:no-transaction` before applying this file.

CREATE INDEX IF NOT EXISTS idx_outbox_published_at
  ON outbox_events (published_at)
  WHERE published_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_outbox_pending_created_at
  ON outbox_events (created_at)
  WHERE published_at IS NULL AND dead_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_inbox_received_at
  ON inbox_events (received_at);
