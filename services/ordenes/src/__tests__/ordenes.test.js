'use strict';

const { productoFactory, ordenFactory, seedProducto } = require('@erp/test-helpers');
const request = require('supertest');

// Keep this suite on the DB path; http-bff.test.js owns the HTTP breaker path.
delete process.env.PRODUCTOS_URL;

const pool = require('../db');
const app = require('../index');

let productoId;
const PRECIO = 10;

beforeAll(async () => {
  // Ensure at least one producto exists for FK
  const p = productoFactory({ stock: 1000, precio: PRECIO });
  const producto = await seedProducto(pool, p);
  productoId = producto.id;
});

afterAll(async () => {
  await pool.end();
});

describe('Ordenes API — CRUD + validation', () => {
  describe('POST /ordenes — validation', () => {
    it('400 when required fields missing', async () => {
      const res = await request(app).post('/ordenes').send({ producto_id: productoId });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('400 when cantidad is 0', async () => {
      const res = await request(app)
        .post('/ordenes')
        .send({ producto_id: productoId, cantidad: 0, total: 10 });
      expect(res.status).toBe(400);
    });

    it('404 when producto_id FK not found', async () => {
      const payload = ordenFactory({ producto_id: 999999 });
      const res = await request(app).post('/ordenes').send(payload);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });

    it('201 with valid orden', async () => {
      const payload = ordenFactory({ producto_id: productoId });
      const res = await request(app).post('/ordenes').send(payload);
      expect(res.status).toBe(201);
      expect(res.body.data.producto_id).toBe(productoId);
      expect(res.headers['x-request-id']).toBeDefined();
      const outbox = await pool.query(
        'SELECT event_type, aggregate_id, published_at FROM outbox_events WHERE aggregate_type = $1 AND aggregate_id = $2',
        ['orden', res.body.data.id]
      );
      expect(outbox.rows).toEqual([
        expect.objectContaining({
          event_type: 'orden.creada',
          aggregate_id: String(res.body.data.id),
        }),
      ]);
    });

    it('400 when total negative', async () => {
      const res = await request(app)
        .post('/ordenes')
        .send({ producto_id: productoId, cantidad: 1, total: -5 });
      expect(res.status).toBe(400);
    });

    it('coerces string numbers', async () => {
      const res = await request(app)
        .post('/ordenes')
        .send({ producto_id: String(productoId), cantidad: '2', total: '20.5' });
      expect(res.status).toBe(201);
    });
  });

  describe('POST /ordenes — server-side total and stock reservation', () => {
    async function createProducto(stock, precio = PRECIO) {
      const producto = await seedProducto(pool, {
        nombre: `order-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        precio,
        stock,
      });
      return producto.id;
    }

    async function stockOf(id) {
      const { rows } = await pool.query('SELECT stock FROM productos WHERE id = $1', [id]);
      return rows[0].stock;
    }

    it('ignores a manipulated client total and stores the server total', async () => {
      const id = await createProducto(20);
      const res = await request(app)
        .post('/ordenes')
        .send({ producto_id: id, cantidad: 3, total: 0.01 });

      expect(res.status).toBe(201);
      expect(Number(res.body.data.total)).toBe(30);
      expect(res.body.data.estado).toBe('procesada');
      const { rows } = await pool.query('SELECT total FROM ordenes WHERE id = $1', [
        res.body.data.id,
      ]);
      expect(Number(rows[0].total)).toBe(30);
    });

    it('rejects overselling with 409 and leaves stock/order untouched', async () => {
      const id = await createProducto(1);
      const before = await stockOf(id);
      const res = await request(app)
        .post('/ordenes')
        .send({ producto_id: id, cantidad: 2, total: 20 });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('STOCK_CONFLICT');
      expect(await stockOf(id)).toBe(before);

      const orders = await pool.query(
        'SELECT COUNT(*)::int AS n FROM ordenes WHERE producto_id = $1',
        [id]
      );
      expect(orders.rows[0].n).toBe(0);
      const movements = await pool.query(
        "SELECT COUNT(*)::int AS n FROM movimientos_stock WHERE producto_id = $1 AND tipo = 'salida'",
        [id]
      );
      expect(movements.rows[0].n).toBe(0);
    });

    it('reserves stock exactly once and commits the outbox events', async () => {
      const id = await createProducto(10);
      const res = await request(app)
        .post('/ordenes')
        .send({ producto_id: id, cantidad: 3, total: 999 });

      expect(res.status).toBe(201);
      expect(await stockOf(id)).toBe(7);

      const movements = await pool.query(
        "SELECT cantidad, tipo FROM movimientos_stock WHERE producto_id = $1 AND tipo = 'salida'",
        [id]
      );
      expect(movements.rows).toEqual([{ cantidad: 3, tipo: 'salida' }]);

      const movementEvent = await pool.query(
        "SELECT COUNT(*)::int AS n FROM outbox_events WHERE event_type = 'stock.actualizado'"
      );
      expect(movementEvent.rows[0].n).toBeGreaterThan(0);
    });

    it('rejects a total that overflows NUMERIC(10,2)', async () => {
      const id = await createProducto(5, 99999999.99);
      const res = await request(app)
        .post('/ordenes')
        .send({ producto_id: id, cantidad: 2, total: 1 });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('POST /ordenes — Idempotency-Key', () => {
    async function createProducto(stock) {
      const producto = await seedProducto(pool, {
        nombre: `idem-order-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        precio: PRECIO,
        stock,
      });
      return producto.id;
    }

    it('replays the original response for a sequential duplicate', async () => {
      const id = await createProducto(10);
      const key = `orden-seq-${Date.now()}`;
      const body = { producto_id: id, cantidad: 2, total: 20 };

      const first = await request(app).post('/ordenes').set('Idempotency-Key', key).send(body);
      const second = await request(app).post('/ordenes').set('Idempotency-Key', key).send(body);

      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
      expect(second.body.data.id).toBe(first.body.data.id);
      expect(second.headers['idempotent-replayed']).toBe('true');

      const orders = await pool.query(
        'SELECT COUNT(*)::int AS n FROM ordenes WHERE producto_id = $1',
        [id]
      );
      expect(orders.rows[0].n).toBe(1);
      const movements = await pool.query(
        "SELECT COUNT(*)::int AS n FROM movimientos_stock WHERE producto_id = $1 AND tipo = 'salida'",
        [id]
      );
      expect(movements.rows[0].n).toBe(1);
    });

    it('returns the same response for concurrent duplicates', async () => {
      const id = await createProducto(10);
      const key = `orden-conc-${Date.now()}`;
      const body = { producto_id: id, cantidad: 1, total: 10 };

      const [a, b] = await Promise.all([
        request(app).post('/ordenes').set('Idempotency-Key', key).send(body),
        request(app).post('/ordenes').set('Idempotency-Key', key).send(body),
      ]);

      expect([a.status, b.status]).toEqual([201, 201]);
      expect(a.body.data.id).toBe(b.body.data.id);
      const orders = await pool.query(
        'SELECT COUNT(*)::int AS n FROM ordenes WHERE producto_id = $1',
        [id]
      );
      expect(orders.rows[0].n).toBe(1);
    });

    it('rejects the same key with a different body', async () => {
      const id = await createProducto(10);
      const key = `orden-mismatch-${Date.now()}`;

      const first = await request(app)
        .post('/ordenes')
        .set('Idempotency-Key', key)
        .send({ producto_id: id, cantidad: 1, total: 10 });
      const second = await request(app)
        .post('/ordenes')
        .set('Idempotency-Key', key)
        .send({ producto_id: id, cantidad: 2, total: 20 });

      expect(first.status).toBe(201);
      expect(second.status).toBe(409);
      expect(second.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });
  });

  describe('GET /ordenes — pagination', () => {
    it('returns paginated with headers', async () => {
      const res = await request(app).get('/ordenes?limit=2&page=1');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.headers['x-total-count']).toBeDefined();
      expect(res.headers['link']).toBeDefined();
      expect(res.body.total).toBeDefined();
    });

    it('caps limit at 100', async () => {
      const res = await request(app).get('/ordenes?limit=1000');
      expect(res.body.limit).toBe(100);
    });
  });

  describe('Health', () => {
    it('GET /health/live ok', async () => {
      const res = await request(app).get('/health/live');
      expect(res.status).toBe(200);
    });
    it('GET /health/ready ok', async () => {
      const res = await request(app).get('/health/ready');
      expect(res.status).toBe(200);
    });
  });

  describe('404', () => {
    it('unknown route', async () => {
      const res = await request(app).get('/no-existe');
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });
  });
});

describe('Ordenes API — resource, BFF and diagnostics', () => {
  let ordenId;

  beforeAll(async () => {
    const res = await request(app)
      .post('/ordenes')
      .send(ordenFactory({ producto_id: productoId, cantidad: 1, total: 11 }));
    ordenId = res.body.data.id;
  });

  it('gets an order with and without producto aggregation', async () => {
    const plain = await request(app).get(`/ordenes/${ordenId}`);
    const aggregated = await request(app).get(`/ordenes/${ordenId}?include=producto`);
    expect(plain.status).toBe(200);
    expect(plain.body.data.id).toBe(ordenId);
    expect(aggregated.status).toBe(200);
    expect(aggregated.body.producto.id).toBe(productoId);
    expect(aggregated.body._bff).toContain('aggregated');
  });

  it('validates order ids and reports missing orders', async () => {
    expect((await request(app).get('/ordenes/not-an-id')).status).toBe(400);
    expect((await request(app).get('/ordenes/999999999')).status).toBe(404);
  });

  it('exposes circuit stats outside production and hides them in production', async () => {
    const stats = await request(app).get('/ordenes/_circuit');
    expect(stats.status).toBe(200);
    expect(stats.body).toHaveProperty('state');

    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const hidden = await request(app).get('/ordenes/_circuit');
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
    expect(hidden.status).toBe(404);
  });

  it('exposes health details and metrics', async () => {
    const details = await request(app).get('/health/details');
    const metrics = await request(app).get('/metrics');
    expect(details.status).toBe(200);
    expect(details.body.pool).toBeDefined();
    expect(metrics.status).toBe(200);
  });
});

describe('Ordenes API — concurrent orders on the same product', () => {
  it('accepts every concurrent order or rejects it with 409, never 500/40P01', async () => {
    const INITIAL_STOCK = 50;
    const CANTIDAD = 2;
    const REQUESTS = 6;
    const producto = await seedProducto(
      pool,
      productoFactory({
        nombre: `conc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        precio: PRECIO,
        stock: INITIAL_STOCK,
      })
    );
    const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const responses = await Promise.all(
      Array.from({ length: REQUESTS }, (_unused, index) =>
        request(app)
          .post('/ordenes')
          // Distinct keys: each request must reserve stock for real instead of
          // replaying a sibling's response.
          .set('Idempotency-Key', `conc-order-${runId}-${index}`)
          .send({ producto_id: producto.id, cantidad: CANTIDAD })
      )
    );

    for (const res of responses) {
      expect([201, 409]).toContain(res.status);
      if (res.status === 409) {
        expect(res.body.error.code).toBe('STOCK_CONFLICT');
      }
      expect(res.body.error?.code).not.toBe('40P01');
    }
    expect(responses.some(res => res.status === 201)).toBe(true);

    const accepted = responses.filter(res => res.status === 201);
    const { rows: ordenRows } = await pool.query(
      'SELECT COUNT(*)::int AS n FROM ordenes WHERE producto_id = $1',
      [producto.id]
    );
    expect(ordenRows[0].n).toBe(accepted.length);

    const { rows: movementRows } = await pool.query(
      `SELECT COALESCE(SUM(cantidad), 0)::int AS salidas
         FROM movimientos_stock
        WHERE producto_id = $1 AND tipo = 'salida'`,
      [producto.id]
    );
    expect(movementRows[0].salidas).toBe(accepted.length * CANTIDAD);

    const { rows: stockRows } = await pool.query('SELECT stock FROM productos WHERE id = $1', [
      producto.id,
    ]);
    expect(stockRows[0].stock).toBe(INITIAL_STOCK - movementRows[0].salidas);
  });
});

describe('Ordenes API — line items and price snapshots', () => {
  async function createProducto(precio, stock) {
    const producto = await seedProducto(
      pool,
      productoFactory({
        nombre: `item-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        precio,
        stock,
      })
    );
    return producto;
  }

  it('creates a multi-product order and snapshots the unit prices', async () => {
    const teclado = await createProducto(10.5, 10);
    const mouse = await createProducto(3.25, 10);

    const res = await request(app)
      .post('/ordenes')
      .send({
        items: [
          { producto_id: teclado.id, cantidad: 2 },
          { producto_id: mouse.id, cantidad: 4 },
        ],
        // Still advisory: the server must derive 21.00 + 13.00.
        total: 0.01,
      });

    expect(res.status).toBe(201);
    expect(Number(res.body.data.total)).toBe(34);
    expect(res.body.data.items).toHaveLength(2);

    const keyboardItem = res.body.data.items.find(item => item.producto_id === teclado.id);
    expect(Number(keyboardItem.precio_unitario)).toBe(10.5);
    expect(Number(keyboardItem.subtotal)).toBe(21);

    const plain = await request(app).get(`/ordenes/${res.body.data.id}`);
    expect(plain.status).toBe(200);
    expect(plain.body.data.items).toHaveLength(2);

    // A later catalog change must not rewrite the order.
    await pool.query('UPDATE productos SET precio = 99 WHERE id = $1', [teclado.id]);
    const reread = await request(app).get(`/ordenes/${res.body.data.id}`);
    expect(Number(reread.body.data.total)).toBe(34);
    expect(
      Number(reread.body.data.items.find(item => item.producto_id === teclado.id).precio_unitario)
    ).toBe(10.5);
  });

  it('merges duplicate products into one line and one stock movement', async () => {
    const producto = await createProducto(5, 10);

    const res = await request(app)
      .post('/ordenes')
      .send({
        items: [
          { producto_id: producto.id, cantidad: 1 },
          { producto_id: producto.id, cantidad: 2 },
        ],
      });

    expect(res.status).toBe(201);
    expect(res.body.data.items).toHaveLength(1);
    expect(res.body.data.items[0].cantidad).toBe(3);
    expect(Number(res.body.data.total)).toBe(15);

    const { rows } = await pool.query('SELECT stock FROM productos WHERE id = $1', [producto.id]);
    expect(rows[0].stock).toBe(7);
  });

  it('rejects an empty items array and an item without quantity', async () => {
    const empty = await request(app).post('/ordenes').send({ items: [] });
    expect(empty.status).toBe(400);
    expect(empty.body.error.code).toBe('VALIDATION_ERROR');

    const producto = await createProducto(5, 10);
    const missing = await request(app)
      .post('/ordenes')
      .send({ items: [{ producto_id: producto.id }] });
    expect(missing.status).toBe(400);
  });

  it('rejects direct total or item edits that break the enforced sum', async () => {
    const producto = await createProducto(4, 10);
    const res = await request(app)
      .post('/ordenes')
      .send({ items: [{ producto_id: producto.id, cantidad: 2 }] });
    expect(res.status).toBe(201);
    const ordenId = res.body.data.id;

    await expect(
      pool.query('UPDATE ordenes SET total = total + 1 WHERE id = $1', [ordenId])
    ).rejects.toThrow(/does not match items total/);

    await expect(
      pool.query('UPDATE orden_items SET subtotal = subtotal + 1 WHERE orden_id = $1', [ordenId])
    ).rejects.toThrow(/does not match items total/);
  });
});
