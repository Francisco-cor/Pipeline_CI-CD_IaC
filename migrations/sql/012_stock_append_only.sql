-- Make movimientos_stock append-only.
--
-- 005_stock_invariant.sql defines an UPDATE branch that raises, but it never
-- creates an UPDATE trigger. Editing a movement therefore changed the ledger
-- while productos.stock stayed untouched. This trigger closes that path.
--
-- DELETE remains available to a privileged operator as a compensating repair
-- (005 already reverses its effect). The application never deletes movements.

CREATE OR REPLACE FUNCTION reject_movimiento_stock_update()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION
    'movimientos_stock is append-only: insert a compensating movement instead of UPDATE';
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_movimientos_stock_no_update'
      AND tgrelid = 'movimientos_stock'::regclass
  ) THEN
    CREATE TRIGGER trg_movimientos_stock_no_update
      BEFORE UPDATE ON movimientos_stock
      FOR EACH ROW
      EXECUTE FUNCTION reject_movimiento_stock_update();
  END IF;
END;
$$;
