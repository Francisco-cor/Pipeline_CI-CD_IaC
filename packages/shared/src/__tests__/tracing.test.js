'use strict';

// The tracing entrypoint is fail-soft: the SDK only starts when OTEL_ENABLED
// is true, and a missing/broken instrumentation must not take the service down.
// These tests keep the explicit instrumentation list honest and guard against a
// regression to the `auto-instrumentations-node` meta-package, which dragged in
// unused packages and a vulnerable glob/gaxios tree.

const { buildInstrumentations, initTracing, shutdownTracing } = require('../tracing');

const ENV_KEYS = ['OTEL_ENABLED', 'OTEL_SERVICE_NAME', 'SERVICE_NAME'];

function withEnv(values, fn) {
  const previous = {};
  for (const key of ENV_KEYS) previous[key] = process.env[key];
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return fn();
  } finally {
    for (const key of ENV_KEYS) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
}

test('tracing stays off unless OTEL_ENABLED is true', async () => {
  await withEnv({ OTEL_ENABLED: 'false' }, async () => {
    expect(initTracing('svc-test')).toBeNull();
    await shutdownTracing();
  });

  await withEnv({ OTEL_ENABLED: undefined }, async () => {
    expect(initTracing('svc-test')).toBeNull();
  });

  await withEnv({ OTEL_ENABLED: '0' }, async () => {
    expect(initTracing('svc-test')).toBeNull();
  });
});

test('builds one instrumentation per library the stack uses', () => {
  const instrumentations = buildInstrumentations();

  expect(instrumentations).toHaveLength(5);
  expect(instrumentations.map(i => i.constructor.name).sort()).toEqual(
    [
      'AwsInstrumentation',
      'ExpressInstrumentation',
      'HttpInstrumentation',
      'IORedisInstrumentation',
      'PgInstrumentation',
    ].sort()
  );
});

test('does not require the auto-instrumentations meta-package', () => {
  expect(() => require.resolve('@opentelemetry/auto-instrumentations-node')).toThrow(
    /Cannot find module/
  );
});

test('the explicit instrumentations are safe to instantiate more than once', () => {
  const first = buildInstrumentations();
  const second = buildInstrumentations();

  expect(first).toHaveLength(second.length);
  expect(first[0]).not.toBe(second[0]);
});
