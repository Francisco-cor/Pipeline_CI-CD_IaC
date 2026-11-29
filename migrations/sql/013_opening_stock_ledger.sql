-- Backfill opening balances for products that have stock but no ledger entry.
--
-- 003/007 inserted productos.stock directly, so the seeded catalog had stock
-- that no movimiento_stock explained. The trigger in 005 is the only writer of
-- productos.stock; this migration creates the missing opening `entrada` for
-- each product with no movements at all, then restores the target stock so the
-- ledger and the projection agree.
--
-- It also writes the `stock.actualizado` outbox row for every backfilled
-- movement, matching POST /stock and POST /ordenes.
--
-- This is intentionally scoped to products with zero movements. Products with
-- a partial ledger are reported by scripts/check-stock-ledger.js instead of
-- being rewritten automatically.

CREATE TEMP TABLE opening_balance ON COMMIT DROP AS
SELECT p.id AS producto_id, p.stock AS target_stock
FROM productos p
WHERE p.stock > 0
  AND NOT EXISTS (
    SELECT 1 FROM movimientos_stock m WHERE m.producto_id = p.id
  );

CREATE TEMP TABLE opening_movements ON COMMIT DROP AS
WITH inserted AS (
  INSERT INTO movimientos_stock (producto_id, cantidad, tipo)
  SELECT producto_id, target_stock, 'entrada'
  FROM opening_balance
  RETURNING id, producto_id, cantidad, tipo, created_at
)
SELECT * FROM inserted;

-- The trigger already added the movement to productos.stock. Restore the
-- target so stock matches the sum of the ledger instead of the doubled value.
UPDATE productos p
SET stock = b.target_stock,
    updated_at = NOW()
FROM opening_balance b
WHERE p.id = b.producto_id;

INSERT INTO outbox_events
  (event_id, event_type, aggregate_type, aggregate_id, dedupe_key, payload)
WITH events AS (
  SELECT
    m.*,
    md5('opening-balance:' || m.id)::uuid AS event_id
  FROM opening_movements m
)
SELECT
  e.event_id,
  'stock.actualizado',
  'movimiento_stock',
  e.id,
  'movimiento_stock:' || e.id || ':stock.actualizado',
  jsonb_build_object(
    'event_id', e.event_id,
    'event', 'stock.actualizado',
    'timestamp', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'aggregate_type', 'movimiento_stock',
    'aggregate_id', e.id,
    'data', jsonb_build_object(
      'id', e.id,
      'producto_id', e.producto_id,
      'cantidad', e.cantidad,
      'tipo', e.tipo,
      'created_at', e.created_at
    )
  )
FROM events e
ON CONFLICT (dedupe_key) DO NOTHING;
