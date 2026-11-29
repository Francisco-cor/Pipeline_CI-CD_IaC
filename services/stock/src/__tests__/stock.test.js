'use strict';

const { stockFactory, productoFactory, seedProducto } = require('@erp/test-helpers');
const request = require('supertest');

const pool = require('../db');
const app = require('../index');

let productoId;

beforeAll(async () => {
  const p = productoFactory({ stock: 100 });
  const seeded = await seedProducto(pool, p);
  productoId = seeded.id;
});

afterAll(async () => {
  await pool.end();
});

describe('Stock API — CRUD + validation', () => {
  describe('POST /stock — validation', () => {
    it('400 when required fields missing', async () => {
      const res = await request(app).post('/stock').send({ producto_id: productoId });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('400 when tipo invalid', async () => {
      const res = await request(app)
        .post('/stock')
        .send({ producto_id: productoId, cantidad: 5, tipo: 'invalido' });
      expect(res.status).toBe(400);
    });

    it('201 entrada', async () => {
      const payload = stockFactory({ producto_id: productoId, tipo: 'entrada' });
      const res = await request(app).post('/stock').send(payload);
      expect(res.status).toBe(201);
      expect(res.body.data.tipo).toBe('entrada');
      const outbox = await pool.query(
        'SELECT event_type, aggregate_id FROM outbox_events WHERE aggregate_type = $1 AND aggregate_id = $2',
        ['movimiento_stock', res.body.data.id]
      );
      expect(outbox.rows).toEqual([
        expect.objectContaining({
          event_type: 'stock.actualizado',
          aggregate_id: String(res.body.data.id),
        }),
      ]);
    });

    it('201 salida', async () => {
      const payload = stockFactory({ producto_id: productoId, tipo: 'salida' });
      const res = await request(app).post('/stock').send(payload);
      expect(res.status).toBe(201);
      expect(res.body.data.tipo).toBe('salida');
    });

    it('400 when cantidad 0', async () => {
      const res = await request(app)
        .post('/stock')
        .send({ producto_id: productoId, cantidad: 0, tipo: 'entrada' });
      expect(res.status).toBe(400);
    });

    it('coerces string cantidad', async () => {
      const res = await request(app)
        .post('/stock')
        .send({ producto_id: String(productoId), cantidad: '3', tipo: 'entrada' });
      expect(res.status).toBe(201);
    });
  });

  describe('POST /stock — Idempotency-Key', () => {
    it('applies a movement once for sequential duplicates', async () => {
      const p = productoFactory({ stock: 10 });
      const seeded = await seedProducto(pool, p);
      const id = seeded.id;
      const key = `stock-seq-${Date.now()}`;
      const body = { producto_id: id, cantidad: 2, tipo: 'salida' };

      const first = await request(app).post('/stock').set('Idempotency-Key', key).send(body);
      const second = await request(app).post('/stock').set('Idempotency-Key', key).send(body);

      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
      expect(second.body.data.id).toBe(first.body.data.id);
      expect(second.headers['idempotent-replayed']).toBe('true');

      const { rows: stockRows } = await pool.query('SELECT stock FROM productos WHERE id = $1', [
        id,
      ]);
      expect(stockRows[0].stock).toBe(8);
      const { rows: movementRows } = await pool.query(
        "SELECT COUNT(*)::int AS n FROM movimientos_stock WHERE producto_id = $1 AND tipo = 'salida'",
        [id]
      );
      expect(movementRows[0].n).toBe(1);
    });

    it('rejects the same key with a different body', async () => {
      const key = `stock-mismatch-${Date.now()}`;
      const first = await request(app)
        .post('/stock')
        .set('Idempotency-Key', key)
        .send({ producto_id: productoId, cantidad: 1, tipo: 'entrada' });
      const second = await request(app)
        .post('/stock')
        .set('Idempotency-Key', key)
        .send({ producto_id: productoId, cantidad: 2, tipo: 'entrada' });
      expect(first.status).toBe(201);
      expect(second.status).toBe(409);
      expect(second.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });

    it('400 when cantidad exceeds INTEGER', async () => {
      const res = await request(app)
        .post('/stock')
        .send({ producto_id: productoId, cantidad: 2147483648, tipo: 'entrada' });
      expect(res.status).toBe(400);
    });
  });

  describe('GET /stock — pagination', () => {
    it('returns paginated with headers', async () => {
      const res = await request(app).get('/stock?limit=2');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.headers['x-total-count']).toBeDefined();
      expect(res.headers['link']).toBeDefined();
    });

    it('caps limit', async () => {
      const res = await request(app).get('/stock?limit=999');
      expect(res.body.limit).toBe(100);
    });
  });

  describe('Health', () => {
    it('live', async () => {
      const res = await request(app).get('/health/live');
      expect(res.status).toBe(200);
    });
    it('ready', async () => {
      const res = await request(app).get('/health/ready');
      expect(res.status).toBe(200);
    });
  });

  describe('404', () => {
    it('unknown', async () => {
      const res = await request(app).get('/no-existe');
      expect(res.status).toBe(404);
    });
  });
});

describe('Stock API — conflict and diagnostics', () => {
  let lowStockProductId;

  beforeAll(async () => {
    const p = productoFactory({ nombre: `LOW-STOCK-${Date.now()}`, stock: 1 });
    const seeded = await seedProducto(pool, p);
    lowStockProductId = seeded.id;
  });

  it('returns 404 for a missing product', async () => {
    const res = await request(app)
      .post('/stock')
      .send({ producto_id: 999999999, cantidad: 1, tipo: 'entrada' });
    expect(res.status).toBe(404);
  });

  it('returns 409 when an exit exceeds available stock', async () => {
    const res = await request(app)
      .post('/stock')
      .send({ producto_id: lowStockProductId, cantidad: 2, tipo: 'salida' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('STOCK_CONFLICT');
  });

  it('rejects UPDATE on movimientos_stock (append-only ledger)', async () => {
    const created = await pool.query(
      "INSERT INTO movimientos_stock (producto_id, cantidad, tipo) VALUES ($1, 1, 'entrada') RETURNING id",
      [lowStockProductId]
    );

    await expect(
      pool.query('UPDATE movimientos_stock SET cantidad = 99 WHERE id = $1', [created.rows[0].id])
    ).rejects.toThrow(/append-only/);
  });

  it('exposes health details and metrics', async () => {
    const details = await request(app).get('/health/details');
    const metrics = await request(app).get('/metrics');
    expect(details.status).toBe(200);
    expect(details.body.pool).toBeDefined();
    expect(metrics.status).toBe(200);
  });
});
