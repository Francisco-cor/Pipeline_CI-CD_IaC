-- Re-assert the stock triggers per table, not per trigger name.
--
-- 005_stock_invariant.sql checks only `tgname` when deciding whether to create
-- its triggers. `pg_trigger` is database-wide, so in a database with more than
-- one schema (per-worker test schemas, preview branches) the first schema owns
-- the trigger and every later schema silently skips it: movimientos_stock no
-- longer updates productos.stock and reads return 0.
--
-- 012 already filtered by `tgrelid`; this migration applies the same check to
-- the insert/delete triggers from 005. It is a no-op on a healthy database and
-- is safe to run after the original migrations.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_stock_invariant_insert'
      AND tgrelid = 'movimientos_stock'::regclass
  ) THEN
    CREATE TRIGGER trg_stock_invariant_insert
      AFTER INSERT ON movimientos_stock
      FOR EACH ROW
      EXECUTE FUNCTION check_and_update_stock();
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_stock_invariant_delete'
      AND tgrelid = 'movimientos_stock'::regclass
  ) THEN
    CREATE TRIGGER trg_stock_invariant_delete
      AFTER DELETE ON movimientos_stock
      FOR EACH ROW
      EXECUTE FUNCTION check_and_update_stock();
  END IF;
END;
$$;
