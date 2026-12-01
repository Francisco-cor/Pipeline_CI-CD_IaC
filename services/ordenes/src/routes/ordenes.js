'use strict';

const {
  AppError,
  CircuitBreaker,
  ROLE_READERS,
  ROLE_WRITERS,
  cache,
  enqueueOrdenCreada,
  enqueueStockActualizado,
  idempotency,
  authenticate,
  parsePagination,
  requireDiagnostics,
  requireRole,
  setPaginationHeaders,
  sortToOrderBy,
  validate,
  ordenSchema,
} = require('@erp/shared');
const express = require('express');

const pool = require('../db');

const router = express.Router();

// Keep the computed total inside ordenes.total NUMERIC(10,2).
const MAX_TOTAL = 99999999.99;
const MAX_ORDER_ITEMS = 50;

// Legacy clients send {producto_id, cantidad}; the line-items API sends
// {items:[{producto_id, cantidad}]}. Merge duplicated products so each product
// is locked once and the stock check sees the real total quantity.
function normalizeOrderItems(body) {
  const raw =
    Array.isArray(body.items) && body.items.length > 0
      ? body.items
      : [{ producto_id: body.producto_id, cantidad: body.cantidad }];

  const merged = new Map();
  for (const item of raw) {
    const productoId = Number(item.producto_id);
    const cantidad = Number(item.cantidad);
    const next = (merged.get(productoId) || 0) + cantidad;
    if (!Number.isSafeInteger(productoId) || productoId <= 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'producto_id must be a positive integer');
    }
    if (!Number.isSafeInteger(next) || next < 1 || next > 2147483647) {
      throw new AppError(400, 'VALIDATION_ERROR', 'quantity exceeds the supported range');
    }
    merged.set(productoId, next);
  }

  return [...merged.entries()]
    .sort(([left], [right]) => left - right)
    .map(([producto_id, cantidad]) => ({ producto_id, cantidad }));
}

// Defensive no-ops: cache invalidation and rollback failures must not mask the
// real response. Ignored by coverage because they only run on I/O failure.
const ignoreError = /* istanbul ignore next */ () => {};

// Fase 10.1 — decouples ordenes → productos via HTTP + circuit breaker
// Cuando PRODUCTOS_URL está seteado (ej. http://productos.erp.local:3001 o http://productos:3001)
// intenta verificar via HTTP; si falla o circuit OPEN, hace fallback a SELECT directo (bounded context legacy).
// En compose sin service discovery, PRODUCTOS_URL no se setea → usa DB directo (compat para tests).
const PRODUCTOS_URL =
  process.env.PRODUCTOS_URL ||
  (process.env.ENABLE_SERVICE_DISCOVERY === 'true' ? 'http://productos.erp.local:3001' : null);

function productosFetchUrl(productoId) {
  if (!PRODUCTOS_URL) return null;
  // productos service expone GET /productos/:id y /api/v1/productos/:id; usamos raíz
  const base = PRODUCTOS_URL.replace(/\/$/, '');
  // Si base ya incluye /productos, no duplicar
  if (
    base.endsWith('/productos') ||
    base.endsWith('/api/productos') ||
    base.endsWith('/api/v1/productos')
  ) {
    return `${base}/${productoId}`;
  }
  return `${base}/productos/${productoId}`;
}

async function fetchProductoHttp(productoId, requestId, authorization) {
  const url = productosFetchUrl(productoId);
  if (!url) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2000);
  try {
    const headers = { Accept: 'application/json' };
    if (requestId) headers['X-Request-Id'] = requestId;
    // Propagate the caller identity so downstream RBAC sees the same user.
    if (authorization) headers.Authorization = authorization;
    const res = await fetch(url, { signal: controller.signal, headers });
    if (res.status === 404) return { exists: false };
    if (!res.ok) throw new Error(`productos HTTP ${res.status}`);
    const body = await res.json();
    // Soporta { data: {...} } o directo
    const data = body.data || body;
    if (!data || !data.id) return { exists: false };
    return { exists: true, data };
  } finally {
    clearTimeout(timeout);
  }
}

const breaker = new CircuitBreaker(
  (productoId, requestId, authorization) => fetchProductoHttp(productoId, requestId, authorization),
  {
    failureThreshold: Number(process.env.CIRCUIT_FAILURE_THRESHOLD) || 5,
    timeout: Number(process.env.CIRCUIT_TIMEOUT_MS) || 10000,
  }
);

async function verifyProductoExists(productoId, requestId, authorization) {
  // Si no hay URL configurada, va directo a DB
  if (!PRODUCTOS_URL) {
    const { rowCount } = await pool.query('SELECT 1 FROM productos WHERE id = $1', [productoId]);
    return rowCount > 0;
  }
  try {
    const result = await breaker.fire(productoId, requestId, authorization);
    if (result === null) {
      // breaker no ejecutó por falta de URL — fallback (ya manejado arriba)
      const { rowCount } = await pool.query('SELECT 1 FROM productos WHERE id = $1', [productoId]);
      return rowCount > 0;
    }
    return result.exists;
  } catch (err) {
    // Circuit OPEN o error de red → fallback a DB para resiliencia
    if (
      err.code === 'CIRCUIT_OPEN' ||
      err.name === 'AbortError' ||
      err.name === 'TypeError' ||
      String(err.message || '').includes('productos HTTP')
    ) {
      const logger = require('../logger');
      logger.warn('productos_http_fallback_to_db', {
        producto_id: productoId,
        error: String(err.message || err),
        errorName: err.name,
        state: breaker.getState(),
      });
      const { rowCount } = await pool.query('SELECT 1 FROM productos WHERE id = $1', [productoId]);
      return rowCount > 0;
    }
    throw err;
  }
}

// GET /ordenes — paginated
router.get('/', authenticate, requireRole(...ROLE_READERS), async (req, res, next) => {
  try {
    const { page, limit, offset, sort } = parsePagination(req);
    const orderBy = sortToOrderBy(sort);

    const totalResult = await pool.query('SELECT COUNT(*)::int AS total FROM ordenes');
    const total = totalResult.rows[0].total;

    const { rows } = await pool.query(
      `SELECT * FROM ordenes ORDER BY ${orderBy} LIMIT $1 OFFSET $2`,
      [limit, offset]
    );

    setPaginationHeaders(res, req, page, limit, total);

    res.json({ data: rows, count: rows.length, total, page, limit });
  } catch (err) {
    next(err);
  }
});

// POST /ordenes — server-side totals + atomic stock reservation.
//
// Accepts the legacy {producto_id, cantidad} shape or
// {items:[{producto_id, cantidad}]}. Guarantee of the 201: the order row, one
// item per product with its unit-price snapshot, the `salida` movements and the
// outbox events are committed in one transaction. A 201 means the stock was
// reserved exactly once and the totals match the items at commit time.
router.post(
  '/',
  authenticate,
  requireRole(...ROLE_WRITERS),
  validate(ordenSchema),
  idempotency({ scope: 'ordenes:create', pool }),
  async (req, res, next) => {
    let client;
    try {
      const items = normalizeOrderItems(req.body);
      if (items.length > MAX_ORDER_ITEMS) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          `an order supports at most ${MAX_ORDER_ITEMS} distinct products`
        );
      }

      // Fast existence check (HTTP with circuit breaker, or DB fallback). The
      // transaction below re-reads and locks each row, so this is not
      // authoritative; it gives a clean 404 before opening the transaction.
      // Run the checks concurrently: the request is capped at MAX_ORDER_ITEMS
      // and each fetch has its own 2 s AbortController, so the worst case is
      // one bounded round-trip instead of up to 50 sequential ones. A missing
      // product is reported in item order, matching the old sequential check.
      const exists = await Promise.all(
        items.map(item => verifyProductoExists(item.producto_id, req.id, req.headers.authorization))
      );
      const missing = exists.indexOf(false);
      if (missing !== -1) {
        throw new AppError(404, 'NOT_FOUND', `producto ${items[missing].producto_id} not found`);
      }

      client = await pool.connect();
      await client.query('BEGIN');

      // Lock and validate every product before the order row exists. Locks are
      // taken in producto_id order (normalizeOrderItems sorts) so concurrent
      // multi-line orders cannot deadlock. Inserting the order first would take
      // a KEY SHARE lock on items[0] through the ordenes.producto_id FK, and
      // KEY SHARE is incompatible with FOR UPDATE: two concurrent orders for
      // the same SKU would then wait on each other (40P01). With the product
      // locked first, the later FK check and the stock trigger reuse our lock.
      const lines = [];
      let total = 0;

      for (const item of items) {
        // eslint-disable-next-line no-await-in-loop
        const productResult = await client.query(
          'SELECT id, precio, stock FROM productos WHERE id = $1 FOR UPDATE',
          [item.producto_id]
        );
        if (productResult.rows.length === 0) {
          throw new AppError(404, 'NOT_FOUND', `producto ${item.producto_id} not found`);
        }

        const producto = productResult.rows[0];
        if (producto.stock < item.cantidad) {
          throw new AppError(
            409,
            'STOCK_CONFLICT',
            `stock insuficiente para producto ${item.producto_id}: stock=${producto.stock} cantidad=${item.cantidad}`
          );
        }

        const precioUnitario = Number(producto.precio);
        const subtotal = Math.round(precioUnitario * item.cantidad * 100) / 100;
        total = Math.round((total + subtotal) * 100) / 100;
        if (total > MAX_TOTAL) {
          throw new AppError(400, 'VALIDATION_ERROR', 'order total exceeds the supported range');
        }

        lines.push({ item, precioUnitario, subtotal });
      }

      // The order row exists before its items (orden_items.orden_id is NOT
      // NULL). The total starts at 0 and is set once every subtotal is known;
      // the BEFORE UPDATE trigger then verifies it against the inserted items.
      const first = items[0];
      const pending = await client.query(
        `INSERT INTO ordenes (producto_id, cantidad, total, estado)
         VALUES ($1, $2, 0, 'pendiente')
         RETURNING *`,
        [first.producto_id, first.cantidad]
      );
      const orden = pending.rows[0];

      const insertedLines = [];
      for (const { item, precioUnitario, subtotal } of lines) {
        // The 005/016 trigger updates productos.stock from this ledger entry.
        // This is the single place where an order reserves stock.
        // eslint-disable-next-line no-await-in-loop
        const movement = await client.query(
          `INSERT INTO movimientos_stock (producto_id, cantidad, tipo)
           VALUES ($1, $2, 'salida')
           RETURNING *`,
          [item.producto_id, item.cantidad]
        );

        // eslint-disable-next-line no-await-in-loop
        const inserted = await client.query(
          `INSERT INTO orden_items
             (orden_id, producto_id, cantidad, precio_unitario, subtotal)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING *`,
          [orden.id, item.producto_id, item.cantidad, precioUnitario, subtotal]
        );
        insertedLines.push(inserted.rows[0]);

        // eslint-disable-next-line no-await-in-loop
        await enqueueStockActualizado(client, movement.rows[0]);
      }

      const finalized = await client.query(
        `UPDATE ordenes SET total = $1, estado = 'procesada' WHERE id = $2 RETURNING *`,
        [total, orden.id]
      );
      const data = { ...finalized.rows[0], items: insertedLines };

      await enqueueOrdenCreada(client, data);
      await client.query('COMMIT');

      cache.del('productos:list:*').catch(ignoreError);
      for (const item of items) cache.del(`productos:id:${item.producto_id}`).catch(ignoreError);

      res.locals.auditResourceId = data.id;
      res.status(201).json({ data });
    } catch (err) {
      if (client) await client.query('ROLLBACK').catch(ignoreError);
      next(err);
    } finally {
      if (client) client.release();
    }
  }
);

// Debug: breaker stats (diagnostics only; 404 in production)
router.get('/_circuit', requireDiagnostics, (req, res) => {
  if (process.env.NODE_ENV === 'production') return res.status(404).json({ error: 'not found' });
  res.json(breaker.getStats());
});

// GET /ordenes/:id — single + BFF aggregation ?include=producto (Fase 11.1)
router.get('/:id', authenticate, requireRole(...ROLE_READERS), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'id must be positive integer');
    }
    const { rows } = await pool.query('SELECT * FROM ordenes WHERE id = $1', [id]);
    if (rows.length === 0) throw new AppError(404, 'NOT_FOUND', `orden ${id} not found`);
    const { rows: itemRows } = await pool.query(
      'SELECT * FROM orden_items WHERE orden_id = $1 ORDER BY id',
      [id]
    );
    const orden = { ...rows[0], items: itemRows };

    // BFF aggregation: ?include=producto → fetch producto via HTTP circuit breaker (Fase 10.1) + embed
    const include = String(req.query.include || '').toLowerCase();
    if (include === 'producto' || include === 'product' || include === 'true') {
      try {
        const fetched = await breaker.fire(orden.producto_id, req.id, req.headers.authorization);
        // fetched = { exists, data } o null si no PRODUCTOS_URL
        if (fetched && fetched.exists) {
          return res.json({
            data: orden,
            producto: fetched.data,
            _bff: 'orden+producto aggregated',
          });
        }
        if (fetched && !fetched.exists) {
          return res.json({
            data: orden,
            producto: null,
            warning: `producto ${orden.producto_id} not found`,
          });
        }
        // fallback sin PRODUCTOS_URL → DB direct
        const { rows: prodRows } = await pool.query('SELECT * FROM productos WHERE id = $1', [
          orden.producto_id,
        ]);
        return res.json({
          data: orden,
          producto: prodRows[0] || null,
          _bff: 'orden+producto aggregated (db fallback)',
        });
      } catch (bffErr) {
        // Circuit-open/HTTP failure: degrade to the local read, matching the
        // existence check above. Returning null here made the endpoint
        // inconsistent and lost the product whenever the breaker was open.
        const logger = require('../logger');
        logger.warn('bff_include_producto_failed', {
          orden_id: id,
          producto_id: orden.producto_id,
          error: String(bffErr.message || bffErr),
          state: breaker.getState(),
        });
        try {
          const { rows: prodRows } = await pool.query('SELECT * FROM productos WHERE id = $1', [
            orden.producto_id,
          ]);
          return res.json({
            data: orden,
            producto: prodRows[0] || null,
            warning: 'producto fetch failed, database fallback',
            _bff: 'orden+producto aggregated (db fallback)',
          });
        } catch (dbErr) {
          logger.warn('bff_include_producto_db_fallback_failed', {
            orden_id: id,
            error: String(dbErr.message || dbErr),
          });
          return res.json({
            data: orden,
            producto: null,
            warning: 'producto fetch failed, circuit fallback',
            _bff: 'degraded',
          });
        }
      }
    }

    res.json({ data: orden });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
