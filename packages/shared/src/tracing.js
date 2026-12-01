'use strict';

// SPDX-License-Identifier: MIT
// Fase 9.6 — OpenTelemetry tracing → X-Ray/OTel collector
// Uso: const { initTracing } = require('@erp/shared'); initTracing('svc-productos');
// Env vars:
//   OTEL_ENABLED=false              — deshabilita tracing (default false en dev para no ruido)
//   OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318/v1/traces — OTel collector / Jaeger / X-Ray via ADOT
//   OTEL_SERVICE_NAME=svc-productos — override
//   TRACE_SAMPLE_RATIO=0.1          — 10% sampling en prod para coste
//
// Instrumentation is explicit on purpose: the `auto-instrumentations-node`
// meta-package pulled ~40 instrumentations (plus the GCP resource detector and
// its glob/gaxios tree) that this stack never uses. Each dependency is code
// that runs in production, so we install only the five libraries the services
// actually speak to.

const INSTRUMENTATIONS = [
  ['@opentelemetry/instrumentation-http', 'HttpInstrumentation', () => ({})],
  ['@opentelemetry/instrumentation-express', 'ExpressInstrumentation', () => ({})],
  [
    '@opentelemetry/instrumentation-pg',
    'PgInstrumentation',
    // Never ship SQL statements or parameter values to the collector.
    () => ({ enhancedDatabaseReporting: false }),
  ],
  ['@opentelemetry/instrumentation-ioredis', 'IORedisInstrumentation', () => ({})],
  [
    '@opentelemetry/instrumentation-aws-sdk',
    'AwsInstrumentation',
    // HTTP spans already cover the SQS call; avoid duplicate child spans.
    () => ({ suppressInternalInstrumentation: true }),
  ],
];

let sdk;

/**
 * Builds the instrumentation instances the stack uses (HTTP, Express, pg,
 * ioredis and the AWS SDK for SQS). Kept separate so tests can assert the list
 * without starting an SDK or opening exporter connections.
 */
function buildInstrumentations() {
  return INSTRUMENTATIONS.map(([moduleName, exportName, options]) => {
    const mod = require(moduleName);
    const Instrumentation = mod[exportName];
    if (typeof Instrumentation !== 'function') {
      throw new Error(`${moduleName} does not export ${exportName}`);
    }
    return new Instrumentation(options());
  });
}

function initTracing(serviceName) {
  const enabled = String(process.env.OTEL_ENABLED || '').toLowerCase() === 'true';
  if (!enabled) {
    return null;
  }

  // Lazy require para no romper si deps no instaladas en algún env
  try {
    const { NodeSDK } = require('@opentelemetry/sdk-node');
    const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');
    // OTel 2.x removed the Resource constructor; the factory is the supported
    // API. SemanticResourceAttributes is a deprecated alias but still exported.
    const { resourceFromAttributes } = require('@opentelemetry/resources');
    const { SemanticResourceAttributes } = require('@opentelemetry/semantic-conventions');

    const svc =
      serviceName || process.env.OTEL_SERVICE_NAME || process.env.SERVICE_NAME || 'unknown';

    const exporter = new OTLPTraceExporter({
      url: process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://localhost:4318/v1/traces',
    });

    const sampleRatio = Number(process.env.TRACE_SAMPLE_RATIO || '0.1');

    sdk = new NodeSDK({
      resource: resourceFromAttributes({
        [SemanticResourceAttributes.SERVICE_NAME]: svc,
        [SemanticResourceAttributes.SERVICE_VERSION]: process.env.APP_VERSION || 'dev',
        [SemanticResourceAttributes.DEPLOYMENT_ENVIRONMENT]:
          process.env.ENVIRONMENT || process.env.NODE_ENV || 'dev',
      }),
      traceExporter: exporter,
      instrumentations: buildInstrumentations(),
      // Simple sampler — ParentBased con ratio
      // Si no se especifica, OTel usa ParentBased AlwaysOn; usamos ratio para prod
      sampler: (() => {
        try {
          const {
            ParentBasedSampler,
            TraceIdRatioBasedSampler,
          } = require('@opentelemetry/sdk-trace-base');
          return new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(sampleRatio) });
        } catch (_e) {
          return undefined;
        }
      })(),
    });

    sdk.start();
    // Shutdown is coordinated by createLifecycle(), which calls
    // shutdownTracing() as one of its hooks. Installing another SIGTERM
    // listener here would race with the HTTP/pool shutdown and force exit.

    // Log correlation — opcional, OTel inyecta traceId en contexto
    // No usamos console.log para no spamear; el logger ya incluye requestId
    return sdk;
  } catch (err) {
    // No romper el arranque si OTel falla (ej. deps no instaladas)
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'warn',
        service: serviceName,
        message: 'OTel init failed — tracing disabled',
        error: err.message,
      })
    );
    return null;
  }
}

function shutdownTracing() {
  if (sdk) return sdk.shutdown();
  return Promise.resolve();
}

module.exports = { buildInstrumentations, initTracing, shutdownTracing };
