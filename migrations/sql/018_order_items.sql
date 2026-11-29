-- Order line items with unit-price snapshots and enforced totals.
--
-- Until now an order pointed at exactly one product and recomputed
-- precio * cantidad at read time: changing the catalog price retroactively
-- rewrote the meaning of every past order. This migration introduces
-- orden_items, where each line stores the unit price charged (precio_unitario)
-- and its subtotal at order time. ordenes.producto_id/cantidad remain as the
-- legacy first-line summary for the BFF and older clients.
--
-- Totals are enforced in the database, not just in the service:
--   - a deferred constraint trigger rejects any item change that leaves
--     SUM(subtotal) != ordenes.total;
--   - a BEFORE UPDATE OF total trigger rejects a direct total edit that does
--     not match the items.
-- The API still ignores the client-provided total and computes it from the
-- locked product price.

CREATE TABLE IF NOT EXISTS orden_items (
  id              BIGSERIAL PRIMARY KEY,
  orden_id        INTEGER NOT NULL REFERENCES ordenes(id) ON DELETE CASCADE,
  producto_id     INTEGER NOT NULL REFERENCES productos(id),
  cantidad        INTEGER NOT NULL CHECK (cantidad > 0),
  precio_unitario NUMERIC(10, 2) NOT NULL CHECK (precio_unitario >= 0),
  subtotal        NUMERIC(12, 2) NOT NULL CHECK (subtotal >= 0),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_orden_items_orden_producto
  ON orden_items (orden_id, producto_id);
CREATE INDEX IF NOT EXISTS idx_orden_items_producto_id
  ON orden_items (producto_id);

-- Backfill one line per existing order. Historical unit prices were not
-- snapshotted; derive them from the stored total so SUM(subtotal) == total and
-- the rounding stays explicit instead of silently changing past totals.
INSERT INTO orden_items (orden_id, producto_id, cantidad, precio_unitario, subtotal)
SELECT o.id,
       o.producto_id,
       o.cantidad,
       ROUND(o.total / NULLIF(o.cantidad, 0), 2),
       o.total
FROM ordenes o
WHERE NOT EXISTS (SELECT 1 FROM orden_items i WHERE i.orden_id = o.id);

CREATE OR REPLACE FUNCTION enforce_orden_items_total()
RETURNS TRIGGER AS $$
DECLARE
  target_orden INTEGER;
  items_total NUMERIC(12, 2);
  orden_total NUMERIC(10, 2);
BEGIN
  target_orden := COALESCE(NEW.orden_id, OLD.orden_id);

  -- ON DELETE CASCADE removes the items after the order is gone; nothing to check.
  SELECT total INTO orden_total FROM ordenes WHERE id = target_orden;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(SUM(subtotal), 0) INTO items_total
  FROM orden_items WHERE orden_id = target_orden;

  IF items_total <> orden_total THEN
    RAISE EXCEPTION
      'orden % total % does not match items total %',
      target_orden, orden_total, items_total;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'orden_items_total_check'
      AND tgrelid = 'orden_items'::regclass
  ) THEN
    CREATE CONSTRAINT TRIGGER orden_items_total_check
      AFTER INSERT OR UPDATE OR DELETE ON orden_items
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW
      EXECUTE FUNCTION enforce_orden_items_total();
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION check_orden_total_matches_items()
RETURNS TRIGGER AS $$
DECLARE
  items_total NUMERIC(12, 2);
BEGIN
  SELECT SUM(subtotal) INTO items_total FROM orden_items WHERE orden_id = NEW.id;
  IF items_total IS NOT NULL AND NEW.total <> items_total THEN
    RAISE EXCEPTION
      'orden % total % does not match items total %',
      NEW.id, NEW.total, items_total;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'ordenes_total_matches_items'
      AND tgrelid = 'ordenes'::regclass
  ) THEN
    CREATE TRIGGER ordenes_total_matches_items
      BEFORE UPDATE OF total ON ordenes
      FOR EACH ROW
      EXECUTE FUNCTION check_orden_total_matches_items();
  END IF;
END;
$$;
