'use strict';

// Keep this write suite out of the developer's public schema. The variable must
// be set before ../db creates the pool (it reads TEST_DB_SCHEMA at load time).
process.env.TEST_DB_SCHEMA = 'test_shared_idem';

const express = require('express');
const request = require('supertest');

const { prepareSchema } = require('../../../../packages/test-helpers/src/schema');
const pool = require('../db');
const { errorHandler } = require('../errors');
const { cleanupIdempotencyKeys, hashBody, idempotency } = require('../idempotency');

const scope = `test:idem:${Date.now()}`;
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const sub = req.get('x-test-sub');
  if (sub) req.auth = { sub, tenantId: req.get('x-test-tenant') || null };
  next();
});

let executions = 0;
app.post('/items', idempotency({ scope, pool, waitMs: 3000 }), async (req, res) => {
  executions += 1;
  const id = executions;
  if (req.body.slow) await new Promise(resolve => setTimeout(resolve, 150));
  res.status(201).json({ id, body: req.body });
});
app.post('/conflict', idempotency({ scope: `${scope}:conflict`, pool }), async (req, res) => {
  executions += 1;
  res.status(409).json({ error: { code: 'STOCK_CONFLICT' } });
});
app.use(errorHandler);

beforeAll(async () => {
  await prepareSchema();
}, 120000);

afterAll(async () => {
  await pool.query('DELETE FROM idempotency_keys WHERE scope = $1', [scope]);
  // This suite owns a fixed schema (set above) instead of the per-service
  // worker schemas, so the Jest globalTeardown cannot infer its name.
  await pool.query('DROP SCHEMA IF EXISTS test_shared_idem CASCADE');
  await pool.end();
  delete process.env.TEST_DB_SCHEMA;
});

describe('Idempotency-Key middleware', () => {
  it('replays the stored response for a sequential duplicate', async () => {
    const key = `seq-${Date.now()}`;
    const body = { value: 1 };

    const first = await request(app).post('/items').set('Idempotency-Key', key).send(body);
    const second = await request(app).post('/items').set('Idempotency-Key', key).send(body);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    expect(second.headers['idempotent-replayed']).toBe('true');
  });

  it('serialises concurrent duplicates to one execution', async () => {
    const key = `conc-${Date.now()}`;
    const body = { value: 2, slow: true };
    const before = executions;

    const [a, b] = await Promise.all([
      request(app).post('/items').set('Idempotency-Key', key).send(body),
      request(app).post('/items').set('Idempotency-Key', key).send(body),
    ]);

    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(a.body.id).toBe(b.body.id);
    expect(executions).toBe(before + 1);
  });

  it('rejects the same key with a different body', async () => {
    const key = `mismatch-${Date.now()}`;
    await request(app).post('/items').set('Idempotency-Key', key).send({ value: 1 });
    const res = await request(app).post('/items').set('Idempotency-Key', key).send({ value: 2 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('rejects invalid keys', async () => {
    const res = await request(app).post('/items').set('Idempotency-Key', 'bad key').send({});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('isolates the same key between principals', async () => {
    const key = `principal-${Date.now()}`;
    const body = { value: 9 };

    const alice = await request(app)
      .post('/items')
      .set('Idempotency-Key', key)
      .set('x-test-sub', 'alice')
      .set('x-test-tenant', 'acme')
      .send(body);
    const bob = await request(app)
      .post('/items')
      .set('Idempotency-Key', key)
      .set('x-test-sub', 'bob')
      .set('x-test-tenant', 'acme')
      .send(body);
    const aliceAgain = await request(app)
      .post('/items')
      .set('Idempotency-Key', key)
      .set('x-test-sub', 'alice')
      .set('x-test-tenant', 'acme')
      .send(body);

    expect(alice.status).toBe(201);
    expect(bob.status).toBe(201);
    expect(bob.body.id).not.toBe(alice.body.id);
    expect(aliceAgain.body.id).toBe(alice.body.id);
    expect(aliceAgain.headers['idempotent-replayed']).toBe('true');
  });

  it('does not cache a non-2xx response', async () => {
    const key = `conflict-${Date.now()}`;
    const first = await request(app).post('/conflict').set('Idempotency-Key', key).send({});
    const second = await request(app).post('/conflict').set('Idempotency-Key', key).send({});
    expect(first.status).toBe(409);
    expect(second.status).toBe(409);
    expect(second.headers['idempotent-replayed']).toBeUndefined();

    const { rows } = await pool.query(
      'SELECT 1 FROM idempotency_keys WHERE scope = $1 AND key = $2',
      [`${scope}:conflict`, key]
    );
    expect(rows).toHaveLength(0);
  });

  it('takes over an expired in-progress lease', async () => {
    const key = `expired-${Date.now()}`;
    const body = { value: 11 };
    await pool.query(
      `INSERT INTO idempotency_keys
         (scope, key, request_hash, status, claimed_at, expires_at)
       VALUES ($1, $2, $3, 'in_progress', NOW() - INTERVAL '2 hours', NOW() - INTERVAL '1 hour')`,
      [scope, key, hashBody(body)]
    );

    const res = await request(app).post('/items').set('Idempotency-Key', key).send(body);
    expect(res.status).toBe(201);
    expect(res.headers['idempotent-replayed']).toBeUndefined();
  });

  it('reaps expired rows', async () => {
    const key = `reap-${Date.now()}`;
    await pool.query(
      `INSERT INTO idempotency_keys (scope, key, request_hash, status, expires_at)
       VALUES ($1, $2, 'x', 'in_progress', NOW() - INTERVAL '1 hour')`,
      [scope, key]
    );
    await cleanupIdempotencyKeys(pool);
    const { rows } = await pool.query(
      'SELECT 1 FROM idempotency_keys WHERE scope = $1 AND key = $2',
      [scope, key]
    );
    expect(rows).toHaveLength(0);
  });

  it('does nothing when the header is absent', async () => {
    const before = executions;
    const res = await request(app).post('/items').send({ value: 3 });
    expect(res.status).toBe(201);
    expect(executions).toBe(before + 1);
  });
});
