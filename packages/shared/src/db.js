'use strict';

// SPDX-License-Identifier: MIT
// Shared DB pool — unifica los 3 db.js duplicados.
// Fase 2: extrae lógica SSL + pool sizing.
// Fase 8.2: prod SSL con CA bundle + rejectUnauthorized:true (checkov + RDS TLS)
// Fase 1 (dominio): timeouts de sentencia/query/idle-transaction y errores idle no fatales.

const { Pool } = require('pg');

const { getSslConfig } = require('./tls');

function positiveInt(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Crea un pg Pool con la política TLS explícita de ./tls.js.
 * @param {object} [opts]
 * @param {string} [opts.connectionString] - default process.env.DATABASE_URL
 * @param {number} [opts.max] - default process.env.DB_POOL_MAX || 3
 * @param {number} [opts.statementTimeoutMs] - server-side statement timeout
 * @param {number} [opts.queryTimeoutMs] - client-side query timeout
 * @param {number} [opts.idleInTransactionTimeoutMs] - aborts leaked transactions
 */

/**
 * Integration tests set TEST_DB_SCHEMA (one schema per Jest worker). Keeping
 * `public` in the path lets extension types resolve.
 */
function testSearchPath(env = process.env) {
  const schema = env.TEST_DB_SCHEMA;
  if (typeof schema !== 'string' || !/^[a-z_][a-z0-9_]{0,40}$/.test(schema)) return null;
  return `-c search_path=${schema},public`;
}

function createPool(opts = {}) {
  const connectionString = opts.connectionString || process.env.DATABASE_URL;
  const max = opts.max || Number(process.env.DB_POOL_MAX) || 3;
  const searchPath = testSearchPath();

  const pool = new Pool({
    connectionString,
    ssl: getSslConfig({ connectionString }),
    max,
    ...(searchPath ? { options: searchPath } : {}),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 2000,
    statement_timeout:
      opts.statementTimeoutMs ?? positiveInt(process.env.DB_STATEMENT_TIMEOUT_MS, 10000),
    query_timeout: opts.queryTimeoutMs ?? positiveInt(process.env.DB_QUERY_TIMEOUT_MS, 10000),
    idle_in_transaction_session_timeout:
      opts.idleInTransactionTimeoutMs ?? positiveInt(process.env.DB_IDLE_TX_TIMEOUT_MS, 30000),
  });

  pool.on('error', err => {
    // An idle client failed (network reset, server restart, timeout). pg removes
    // the broken client from the pool. Do NOT exit: a single bad connection must
    // not take down the task, and ECS liveness/readiness decides when to recycle.
    try {
      if (err && err.client && typeof err.client.release === 'function') {
        err.client.release(true);
      }
    } catch (_releaseError) {
      // The client may already be released; nothing else to do.
    }
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'error',
        service: process.env.SERVICE_NAME || 'db',
        message: 'Unexpected error on idle client (connection discarded)',
        error: err && err.message,
      })
    );
  });

  return pool;
}

// Singleton default — mantiene comportamiento previo: `const pool = require('./db')`
const pool = createPool();

module.exports = pool;
module.exports.createPool = createPool;
module.exports.testSearchPath = testSearchPath;
module.exports.pool = pool;
