'use strict';

const request = require('supertest');

const app = require('../index');

const ORDEN = Object.freeze({
  id: 7,
  producto_id: 3,
  cantidad: 2,
  total: '20.00',
  estado: 'procesada',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
});

const PRODUCTO = Object.freeze({
  id: 3,
  nombre: 'Teclado',
  precio: '10.00',
  stock: 5,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
});

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

describe('Gateway BFF — /bff/ordenes/:id', () => {
  const previous = { ...process.env };
  const originalFetch = global.fetch;

  beforeAll(() => {
    // The auth matrix lives in auth.test.js; this suite exercises aggregation.
    process.env.AUTH_ENABLED = 'false';
    process.env.ENABLE_DIAGNOSTICS = 'true';
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  afterAll(() => {
    process.env = previous;
    global.fetch = originalFetch;
  });

  it('aggregates the order and its product, forwarding correlation headers', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(response(200, { data: ORDEN }))
      .mockResolvedValueOnce(response(200, { data: PRODUCTO }));
    global.fetch = fetchMock;

    const res = await request(app)
      .get('/bff/ordenes/7')
      .set('X-Request-Id', 'req-bff-1')
      .set('Authorization', 'Bearer reader-token');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      data: ORDEN,
      producto: PRODUCTO,
      _bff: 'gateway aggregated',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const [ordenUrl, ordenOpts] = fetchMock.mock.calls[0];
    expect(ordenUrl).toMatch(/\/ordenes\/7$/);
    expect(ordenOpts.headers).toMatchObject({
      Accept: 'application/json',
      'X-Request-Id': 'req-bff-1',
      Authorization: 'Bearer reader-token',
    });

    const [productoUrl] = fetchMock.mock.calls[1];
    expect(productoUrl).toMatch(/\/productos\/3$/);
  });

  it('accepts the order service envelope without a data wrapper', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(response(200, ORDEN))
      .mockResolvedValueOnce(response(200, PRODUCTO));

    const res = await request(app).get('/bff/ordenes/7');

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(ORDEN);
  });

  it('skips the product call when include=false', async () => {
    const fetchMock = jest.fn().mockResolvedValueOnce(response(200, { data: ORDEN }));
    global.fetch = fetchMock;

    const res = await request(app).get('/bff/ordenes/7?include=false');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: ORDEN, producto: null, _bff: 'gateway aggregated' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns 404 when the order does not exist', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce(response(404, {}));

    const res = await request(app).get('/bff/ordenes/404');

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('degrades to producto:null when the product is missing', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(response(200, { data: ORDEN }))
      .mockResolvedValueOnce(response(404, {}));

    const res = await request(app).get('/bff/ordenes/7');

    expect(res.status).toBe(200);
    expect(res.body.producto).toBeNull();
    expect(res.body.warning).toBeUndefined();
  });

  it('keeps the order and reports a warning when the product service fails', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(response(200, { data: ORDEN }))
      .mockRejectedValueOnce(new Error('ECONNREFUSED'));

    const res = await request(app).get('/bff/ordenes/7');

    expect(res.status).toBe(200);
    expect(res.body.producto).toBeNull();
    expect(res.body.warning).toContain('ECONNREFUSED');
  });

  it('maps an order-service 5xx to a retryable 503', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce(response(500, {}));

    const res = await request(app).get('/bff/ordenes/7').set('X-Request-Id', 'req-bff-503');

    expect(res.status).toBe(503);
    expect(res.body.error).toMatchObject({
      code: 'UPSTREAM_UNAVAILABLE',
      details: { upstream: 'ordenes', requestId: 'req-bff-503' },
    });
  });

  it('exposes BFF routing diagnostics', async () => {
    const res = await request(app).get('/bff/health');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      service: 'svc-gateway',
      bff: 'ordenes+productos',
    });
    expect(res.body.ordenesUrl).toEqual(expect.any(String));
  });
});
