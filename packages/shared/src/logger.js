'use strict';

// SPDX-License-Identifier: MIT
// Shared structured logger — JSON lines to stdout for CloudWatch.
// Fase 2: unifica los 3 logger.js duplicados (productos, ordenes, stock).
// Fase 9.1: correlation-id via AsyncLocalStorage — requestId automático

const { AsyncLocalStorage } = require('async_hooks');

const storage = new AsyncLocalStorage();
const SENSITIVE_KEY =
  /pass(word)?|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|jwt/i;

/**
 * Recursively replaces values of sensitive fields. Logging is a data sink: an
 * Authorization header or a token passed as metadata must never reach stdout.
 */
function redact(value, seen = new WeakSet(), depth = 0) {
  if (depth > 6) return '[TRUNCATED]';
  if (Array.isArray(value)) return value.map(item => redact(item, seen, depth + 1));
  if (!value || typeof value !== 'object') return value;
  if (value instanceof Error) return { name: value.name, message: value.message };
  if (seen.has(value)) return '[CIRCULAR]';
  seen.add(value);
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    output[key] =
      SENSITIVE_KEY.test(key) && item !== null && item !== undefined
        ? '[REDACTED]'
        : redact(item, seen, depth + 1);
  }
  return output;
}

function safeStringify(payload) {
  try {
    return JSON.stringify(payload);
  } catch (_err) {
    return JSON.stringify({
      timestamp: new Date().toISOString(),
      level: payload.level,
      service: payload.service,
      message: payload.message,
      serialization_error: 'payload was not JSON-serialisable',
    });
  }
}

function getRequestId() {
  const store = storage.getStore();
  return store ? store.requestId : null;
}

function runWithRequestId(requestId, fn) {
  return storage.run({ requestId }, fn);
}

/**
 * Crea un logger con service fijo. Si no se pasa, usa SERVICE_NAME env.
 * @param {string} [serviceName]
 */
function createLogger(serviceName) {
  const svc = serviceName || process.env.SERVICE_NAME || 'unknown';

  const log = (level, message, extra = {}) => {
    const safeExtra = redact(extra);
    const requestId = safeExtra.requestId || getRequestId();
    // Core fields come last: a caller-supplied `level` or `service` must not
    // be able to forge the log identity.
    const payload = {
      ...safeExtra,
      timestamp: new Date().toISOString(),
      level,
      service: svc,
      message,
      ...(requestId ? { requestId } : {}),
    };
    process.stdout.write(safeStringify(payload) + '\n');
  };

  return {
    info: (msg, extra) => log('info', msg, extra),
    warn: (msg, extra) => log('warn', msg, extra),
    error: (msg, extra) => log('error', msg, extra),
    _log: log,
  };
}

// Default singleton para compatibilidad: usa SERVICE_NAME del env en cada llamada
const defaultLogger = createLogger();

module.exports = {
  createLogger,
  ...defaultLogger,
  // También exportar como objeto para desestructurar: const { logger } = require('@erp/shared')
  logger: defaultLogger,
  storage,
  redact,
  getRequestId,
  runWithRequestId,
};
