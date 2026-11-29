'use strict';

const request = require('supertest');

const { pool } = require('@erp/shared');

const app = require('../index');

describe('Gateway — health and metrics', () => {
  const previous = { ...process.env };

  beforeAll(() => {
    process.env.ENABLE_DIAGNOSTICS = 'true';
  });

  beforeEach(() => {
    // The gateway only reads the DB for readiness diagnostics; mocking keeps
    // `make test-unit` runnable without PostgreSQL.
    jest.spyOn(pool, 'query').mockResolvedValue({ rows: [{ ok: 1 }] });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    process.env = previous;
    await pool.end();
  });

  it('reports readiness with the database connection', async () => {
    const res = await request(app).get('/health');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      service: 'svc-gateway',
      db: 'connected',
    });
  });

  it('keeps the readiness alias in sync', async () => {
    const res = await request(app).get('/health/ready');

    expect(res.status).toBe(200);
    expect(res.body.db).toBe('connected');
  });

  it('returns 503 instead of 500 when the database is down', async () => {
    pool.query.mockRejectedValueOnce(new Error('connection refused'));

    const res = await request(app).get('/health');

    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({
      status: 'error',
      service: 'svc-gateway',
      db: 'disconnected',
    });
  });

  it('exposes pool diagnostics through /health/details', async () => {
    const res = await request(app).get('/health/details');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      service: 'svc-gateway',
      db: 'connected',
      draining: false,
    });
    expect(res.body.pool).toEqual(
      expect.objectContaining({
        totalCount: expect.any(Number),
        idleCount: expect.any(Number),
        waitingCount: expect.any(Number),
      })
    );
  });

  it('hides /health/details when diagnostics are disabled', async () => {
    process.env.ENABLE_DIAGNOSTICS = 'false';
    try {
      const res = await request(app).get('/health/details');
      expect(res.status).toBe(404);
    } finally {
      process.env.ENABLE_DIAGNOSTICS = 'true';
    }
  });

  it('serves Prometheus metrics', async () => {
    const res = await request(app).get('/metrics');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.text.length).toBeGreaterThan(0);
  });
});
