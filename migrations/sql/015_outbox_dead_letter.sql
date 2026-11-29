-- Terminal state for outbox events that cannot be published.
--
-- 008 gave outbox_events a retry backoff, but no maximum: a payload rejected
-- by SQS (or a permanently broken statement) was retried forever, keeping the
-- event pending and the backlog alarm ringing. dead_at makes the terminal
-- state explicit; the relay stops claiming those rows and operators can
-- inspect/replay them.

ALTER TABLE outbox_events
  ADD COLUMN IF NOT EXISTS dead_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_outbox_dead
  ON outbox_events (dead_at)
  WHERE dead_at IS NOT NULL;
