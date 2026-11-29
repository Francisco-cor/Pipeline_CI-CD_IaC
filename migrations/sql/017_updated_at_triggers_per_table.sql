-- Re-assert the updated_at triggers per table.
--
-- 002 (productos) and 004 (ordenes, movimientos_stock) guarded their triggers
-- with a `pg_trigger` lookup by name only. pg_trigger is database-wide, so in a
-- database with more than one schema (per-worker test schemas, preview
-- branches) only the first schema gets the triggers and updated_at silently
-- stops moving. Filter by tgrelid so each schema owns its triggers.
--
-- The functions themselves are created unqualified by 002/004 and therefore
-- already exist in every schema; this migration only creates what is missing.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'productos_set_updated_at'
      AND tgrelid = 'productos'::regclass
  ) THEN
    CREATE TRIGGER productos_set_updated_at
      BEFORE UPDATE ON productos
      FOR EACH ROW
      EXECUTE FUNCTION set_updated_at();
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'ordenes_set_updated_at'
      AND tgrelid = 'ordenes'::regclass
  ) THEN
    CREATE TRIGGER ordenes_set_updated_at
      BEFORE UPDATE ON ordenes
      FOR EACH ROW
      EXECUTE FUNCTION set_updated_at();
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'movimientos_stock_set_updated_at'
      AND tgrelid = 'movimientos_stock'::regclass
  ) THEN
    CREATE TRIGGER movimientos_stock_set_updated_at
      BEFORE UPDATE ON movimientos_stock
      FOR EACH ROW
      EXECUTE FUNCTION set_updated_at();
  END IF;
END;
$$;
