'use strict';

const {
  assertAuthConfig,
  auditLog,
  createLifecycle,
  errorHandler,
  initTracing,
  metricsHandler,
  metricsMiddleware,
  notFoundHandler,
  requireDiagnostics,
  securityMiddleware,
  shutdownTracing,
  startIdempotencyCleanup,
  trustProxyValue,
} = require('@erp/shared');
const express = require('express');

initTracing(process.env.SERVICE_NAME || 'svc-ordenes');

const pool = require('./db');
const logger = require('./logger');
const healthRouter = require('./routes/health');
const ordenesRouter = require('./routes/ordenes');

assertAuthConfig();

const app = express();
const PORT = process.env.PORT || 3002;

app.set('trust proxy', trustProxyValue());

app.use(securityMiddleware());
app.use(metricsMiddleware);
app.use(express.json());
app.use(auditLog({ pool, logger }));

app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    logger.info('http_request', {
      method: req.method,
      path: req.path,
      status: res.statusCode,
      ms: Date.now() - start,
      requestId: req.id,
    });
  });
  next();
});

app.get('/', (req, res) => {
  res.json({
    service: 'svc-ordenes',
    version: process.env.APP_VERSION || 'dev',
    status: 'running',
  });
});

app.use('/health', healthRouter);
app.use('/api/v1/health', healthRouter);
app.use('/api/health', healthRouter);

app.get('/metrics', requireDiagnostics, metricsHandler);

app.use('/ordenes', ordenesRouter);
app.use('/api/ordenes', ordenesRouter);
app.use('/api/v1/ordenes', ordenesRouter);

app.use(notFoundHandler);
app.use(errorHandler);

// Reap expired Idempotency-Key rows in the background (unref'd timer).
const idempotencyCleanup = startIdempotencyCleanup(pool);

module.exports = app;

/* istanbul ignore next -- exercised by the container entrypoint, not supertest */
if (require.main === module) {
  const server = app.listen(PORT, '0.0.0.0', () => {
    logger.info('svc-ordenes listening', { port: PORT });
  });

  const lifecycle = createLifecycle({
    service: 'svc-ordenes',
    logger,
    server,
    pool,
    onShutdown: [() => idempotencyCleanup?.stop?.(), () => shutdownTracing()],
  });
  lifecycle.install();
}
