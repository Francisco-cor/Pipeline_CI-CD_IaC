'use strict';

const {
  AppError,
  ROLE_WRITERS,
  cache,
  enqueueStockActualizado,
  idempotency,
  parsePagination,
  requireRole,
  setPaginationHeaders,
  sortToOrderBy,
  stockSchema,
  validate,
} = require('@erp/shared');
const express = require('express');

const pool = require('../db');

const router = express.Router();

// GET /stock — paginated
router.get('/', async (req, res, next) => {
  try {
    const { page, limit, offset, sort } = parsePagination(req);
    const orderBy = sortToOrderBy(sort);

    const totalResult = await pool.query('SELECT COUNT(*)::int AS total FROM movimientos_stock');
    const total = totalResult.rows[0].total;

    const { rows } = await pool.query(
      `SELECT * FROM movimientos_stock ORDER BY ${orderBy} LIMIT $1 OFFSET $2`,
      [limit, offset]
    );

    setPaginationHeaders(res, req, page, limit, total);

    res.json({ data: rows, count: rows.length, total, page, limit });
  } catch (err) {
    next(err);
  }
});

// POST /stock — zod + transacción de stock (Fase 10.2) + trigger sincroniza productos.stock.
// Idempotency-Key evita duplicar movimientos manuales en reintentos del cliente.
router.post(
  '/',
  requireRole(...ROLE_WRITERS),
  validate(stockSchema),
  idempotency({ scope: 'stock:create', pool }),
  async (req, res, next) => {
    const client = await pool.connect();
    try {
      const { producto_id, cantidad, tipo } = req.body;

      await client.query('BEGIN');
      // Bloquea producto y verifica existe; trigger 005 también valida stock insuficiente
      const prod = await client.query('SELECT id, stock FROM productos WHERE id=$1 FOR UPDATE', [
        producto_id,
      ]);
      if (prod.rows.length === 0) {
        throw new AppError(404, 'NOT_FOUND', `producto ${producto_id} not found`);
      }

      // Inserta movimiento — trigger check_and_update_stock ajusta productos.stock automáticamente
      const { rows } = await client.query(
        'INSERT INTO movimientos_stock (producto_id, cantidad, tipo) VALUES ($1, $2, $3) RETURNING *',
        [producto_id, cantidad, tipo]
      );

      const movimiento = rows[0];

      // The movement and its event are committed atomically. SQS delivery is
      // delegated to the durable outbox relay after this transaction commits.
      await enqueueStockActualizado(client, movimiento);
      await client.query('COMMIT');

      // Invalidate product cache before responding: a 201 must not precede the
      // invalidation, otherwise a reader can observe the pre-movement stock.
      // Failures stay best effort — the movement is already committed and a
      // cached read expires within CACHE_TTL.
      await Promise.all([
        cache.del('productos:list:*').catch(() => {}),
        cache.del(`productos:id:${producto_id}`).catch(() => {}),
      ]);

      res.status(201).json({ data: movimiento });
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch (_e) {
        // ignore
      }
      // The shared normalizer also maps the trigger exception to 409, but
      // keep the explicit domain code here so the contract stays visible.
      if (String(err.message || '').includes('stock insuficiente')) {
        return next(new AppError(409, 'STOCK_CONFLICT', err.message));
      }
      next(err);
    } finally {
      client.release();
    }
  }
);

module.exports = router;
