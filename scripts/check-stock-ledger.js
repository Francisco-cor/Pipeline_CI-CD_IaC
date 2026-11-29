#!/usr/bin/env node
'use strict';

// SPDX-License-Identifier: MIT
// Verify that productos.stock equals the sum of movimientos_stock.
//
// Usage:
//   DATABASE_URL=postgresql://... node scripts/check-stock-ledger.js
//   DATABASE_URL=... node scripts/check-stock-ledger.js --json
//
// Exit 0 when every row reconciles, 1 when there are mismatches or the query
// fails. Intended for CI after migrations, for the e2e stack, and for operators
// investigating a suspected bypass of the 005 trigger.

const path = require('path');

let pg;
try {
  // Prefer the root workspace installation, then the migrations package.
  pg = require('pg');
} catch (_err) {
  pg = require(path.join(__dirname, '..', 'migrations', 'node_modules', 'pg'));
}

const RECONCILIATION_SQL = `
  SELECT
    p.id,
    p.nombre,
    p.stock,
    COALESCE(SUM(
      CASE WHEN m.tipo = 'entrada' THEN m.cantidad ELSE -m.cantidad END
    ), 0)::int AS ledger
  FROM productos p
  LEFT JOIN movimientos_stock m ON m.producto_id = p.id
  GROUP BY p.id, p.nombre, p.stock
  HAVING p.stock <> COALESCE(SUM(
    CASE WHEN m.tipo = 'entrada' THEN m.cantidad ELSE -m.cantidad END
  ), 0)
  ORDER BY p.id
`;

async function main() {
  const json = process.argv.includes('--json');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  try {
    await client.connect();
    const { rows } = await client.query(RECONCILIATION_SQL);
    if (json) {
      process.stdout.write(
        JSON.stringify({ ok: rows.length === 0, mismatches: rows }, null, 2) + '\n'
      );
    } else if (rows.length === 0) {
      process.stdout.write('check-stock-ledger: ok — productos.stock matches movimientos_stock\n');
    } else {
      process.stderr.write(`check-stock-ledger: ${rows.length} product(s) out of sync\n`);
      for (const row of rows) {
        process.stderr.write(
          `  producto ${row.id} (${row.nombre}): stock=${row.stock} ledger=${row.ledger}\n`
        );
      }
    }
    process.exitCode = rows.length === 0 ? 0 : 1;
  } catch (err) {
    process.stderr.write(`check-stock-ledger: ${err.message}\n`);
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => {});
  }
}

main();
