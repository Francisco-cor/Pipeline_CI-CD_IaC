-- Scope idempotency keys to the authenticated principal and give them a lease.
--
-- Before this migration the unique key was (scope, key): two callers that
-- happened to use the same client-chosen key replayed each other's response.
-- Keys also had no lease, so a crash between the domain COMMIT and the
-- idempotency UPDATE stranded the row as in_progress forever, and the cleanup
-- helper had no expires_at to work with.

ALTER TABLE idempotency_keys
  ADD COLUMN IF NOT EXISTS actor_sub TEXT,
  ADD COLUMN IF NOT EXISTS tenant_id TEXT,
  ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

-- Backfill old rows. They were created without a principal; a null actor is
-- treated as the anonymous principal and expires with the normal TTL.
UPDATE idempotency_keys
SET claimed_at = COALESCE(claimed_at, created_at),
    expires_at = COALESCE(expires_at, created_at + INTERVAL '24 hours')
WHERE claimed_at IS NULL OR expires_at IS NULL;

ALTER TABLE idempotency_keys
  ALTER COLUMN claimed_at SET DEFAULT NOW(),
  ALTER COLUMN expires_at SET DEFAULT (NOW() + INTERVAL '24 hours');

-- Replace the old (scope, key) uniqueness with the principal-aware key.
-- The default constraint name is stable for this table, but IF EXISTS keeps
-- the migration idempotent across databases created before 009.
ALTER TABLE idempotency_keys DROP CONSTRAINT IF EXISTS idempotency_keys_scope_key_key;

CREATE UNIQUE INDEX IF NOT EXISTS idx_idempotency_scope_principal_key
  ON idempotency_keys (scope, COALESCE(actor_sub, ''), COALESCE(tenant_id, ''), key);

CREATE INDEX IF NOT EXISTS idx_idempotency_expires_at
  ON idempotency_keys (expires_at);
