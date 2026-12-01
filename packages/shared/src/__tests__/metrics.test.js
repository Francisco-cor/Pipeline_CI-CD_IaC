'use strict';

const { EventEmitter } = require('events');

const express = require('express');
const request = require('supertest');

const { getRegistry, metricsHandler, metricsMiddleware, normalizedRoute } = require('../metrics');

jest.setTimeout(20000);

const registry = getRegistry();

async function metricValues(name) {
  const metric = (await registry.getMetricsAsJSON()).find(entry => entry.name === name);
  return metric ? metric.values : [];
}

async function activeRequestCount() {
  const values = await metricValues('http_active_requests');
  return values.reduce((total, value) => total + value.value, 0);
}

function buildApp() {
  const app = express();
  app.use(metricsMiddleware);
  app.get('/productos/:id', (req, res) => res.json({ id: req.params.id }));
  app.use((_req, res) => res.status(404).json({ error: 'not found' }));
  return app;
}

describe('normalizedRoute', () => {
  it('uses the Express route template instead of the raw path', () => {
    expect(normalizedRoute({ baseUrl: '/api/v1', route: { path: '/productos/:id' } })).toBe(
      '/api/v1/productos/:id'
    );
    expect(normalizedRoute({ path: '/productos/42' })).toBe('unmatched');
    expect(normalizedRoute({ path: '/anything/else?x=1' })).toBe('unmatched');
    expect(normalizedRoute({})).toBe('unmatched');
  });
});

describe('metrics middleware', () => {
  let stdout;

  beforeEach(() => {
    registry.resetMetrics();
    stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    stdout.mockRestore();
  });

  it('collapses 100 unmatched paths into one route label', async () => {
    const app = buildApp();
    const routes = new Set();

    for (let i = 0; i < 100; i += 1) {
      const random = `zz-${Math.random().toString(36).slice(2)}-${i}`;
      const res = await request(app).get(`/productos/x/${random}`);
      expect(res.status).toBe(404);
    }

    for (const value of await metricValues('http_requests_total')) {
      expect(value.labels.status).toBe('404');
      routes.add(value.labels.route);
    }
    expect(routes).toEqual(new Set(['unmatched']));
  });

  it('keeps the matched route template as the label', async () => {
    const app = buildApp();
    await request(app).get('/productos/1');
    await request(app).get('/productos/2');

    const routes = new Set((await metricValues('http_requests_total')).map(v => v.labels.route));
    expect(routes).toEqual(new Set(['/productos/:id']));
  });

  it('decrements the active gauge on finish and close', async () => {
    const app = buildApp();
    await request(app).get('/productos/1');
    expect(await activeRequestCount()).toBe(0);

    const req = { method: 'POST', path: '/productos', baseUrl: '', headers: {} };
    const res = new EventEmitter();
    res.statusCode = 499;
    res.locals = {};
    metricsMiddleware(req, res, () => {});
    expect(await activeRequestCount()).toBe(1);

    res.emit('close');
    expect(await activeRequestCount()).toBe(0);
  });

  it('keeps the EMF route dimension bounded', async () => {
    const app = buildApp();
    await request(app).get('/productos/x/zz-random');

    const emf = stdout.mock.calls
      .map(([line]) => JSON.parse(String(line)))
      .find(payload => payload._aws);
    expect(emf.Route).toBe('unmatched');
    expect(emf._aws.CloudWatchMetrics[0].Dimensions).toEqual([['ServiceName', 'Route']]);
  });

  it('serves the Prometheus scrape after an unmatched request', async () => {
    const app = buildApp();
    await request(app).get('/productos/x/zz-random');

    const scrape = express();
    scrape.get('/metrics', metricsHandler);
    const res = await request(scrape).get('/metrics');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/plain/);
    expect(res.text).toContain('http_requests_total');
    expect(res.text).toContain('route="unmatched"');
  });
});
