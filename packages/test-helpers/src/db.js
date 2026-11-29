'use strict';

// Helpers para limpiar y sembrar DB en tests.
// seedProducto escribe el stock inicial como movimiento `entrada` para que el
// trigger 005 sea el único escritor de productos.stock y la reconciliación
// ledger/proyección se mantenga válida en la base de tests.

const ALLOWED_TABLES = new Set([
  'productos',
  'ordenes',
  'orden_items',
  'movimientos_stock',
  'outbox_events',
  'inbox_events',
  'idempotency_keys',
  'audit_log',
]);

async function cleanTable(pool, table) {
  if (!ALLOWED_TABLES.has(table)) {
    throw new Error(`cleanTable: table "${table}" is not in the allowlist`);
  }
  // TRUNCATE con CASCADE para respetar FKs.
  await pool.query(`TRUNCATE ${table} RESTART IDENTITY CASCADE`);
}

async function seedProducto(pool, data) {
  const { nombre, precio, stock = 0 } = data;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      'INSERT INTO productos (nombre, precio, stock) VALUES ($1, $2, 0) RETURNING id',
      [nombre, precio]
    );
    const productoId = rows[0].id;

    if (stock > 0) {
      await client.query(
        "INSERT INTO movimientos_stock (producto_id, cantidad, tipo) VALUES ($1, $2, 'entrada')",
        [productoId, stock]
      );
    }

    const fresh = await client.query('SELECT * FROM productos WHERE id = $1', [productoId]);
    await client.query('COMMIT');
    return fresh.rows[0];
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { cleanTable, seedProducto };
