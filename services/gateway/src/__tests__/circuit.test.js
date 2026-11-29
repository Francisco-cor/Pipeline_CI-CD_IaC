'use strict';

const request = require('supertest');

const app = require('../index');

const ORDEN = { id: 7, producto_id: 3, cantidad: 2, total: 20, estado: 'procesada' };
const PRODUCTO = { id: 3, nombre: 'Teclado', precio: 10, stock: 5 };

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

describe('Gateway BFF — circuit breaker lifecycle', () => {
  const previous = { ...process.env };
  const originalFetch = global.fetch;

  beforeAll(() => {
    process.env.AUTH_ENABLED = 'false';
  });

  afterAll(() => {
    process.env = previous;
    global.fetch = originalFetch;
  });

  it('opens after repeated upstream failures and probes one recovery call', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);

    const failingFetch = jest.fn().mockRejectedValue(new TypeError('fetch failed'));
    global.fetch = failingFetch;

    for (let i = 0; i < 5; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const res = await request(app).get('/bff/ordenes/7');
      expect(res.status).toBe(503);
    }
    expect(failingFetch).toHaveBeenCalledTimes(5);

    // Open circuit: no downstream call, same retryable status.
    const openRes = await request(app).get('/bff/ordenes/7');
    expect(openRes.status).toBe(503);
    expect(openRes.body.error.code).toBe('UPSTREAM_UNAVAILABLE');
    expect(failingFetch).toHaveBeenCalledTimes(5);

    // After the cool-down the breaker allows one probe; two successes close it.
    now.mockReturnValue(1_000_000 + 10_001);
    const healthyFetch = jest
      .fn()
      .mockResolvedValueOnce(response(200, { data: ORDEN }))
      .mockResolvedValueOnce(response(200, { data: PRODUCTO }))
      .mockResolvedValueOnce(response(200, { data: ORDEN }))
      .mockResolvedValueOnce(response(200, { data: PRODUCTO }))
      .mockResolvedValueOnce(response(200, { data: ORDEN }))
      .mockResolvedValueOnce(response(200, { data: PRODUCTO }));
    global.fetch = healthyFetch;

    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const res = await request(app).get('/bff/ordenes/7');
      expect(res.status).toBe(200);
      expect(res.body.producto).toEqual(PRODUCTO);
    }
    expect(healthyFetch).toHaveBeenCalledTimes(6);

    now.mockRestore();
  });
});
