'use strict';

// Per-worker PostgreSQL schema for integration tests.
//
// Every Jest worker gets its own schema (`test_<service>_w<N>`). Test files drop
// and recreate it before running, so parallel suites cannot truncate or seed
// each other's tables and the developer's `public` schema is never written.
//
// The connection uses `options: '-c search_path=<schema>,public'` (see
// packages/shared/src/db.js); `public` stays in the path so the pg_trgm
// extension and its operator classes resolve.

const fs = require('fs');
const path = require('path');

const { Client } = require('pg');

const MIGRATIONS_DIR = path.join(__dirname, '..', '..', '..', 'migrations', 'sql');
const SCHEMA_PATTERN = /^[a-z_][a-z0-9_]{0,40}$/;
const NO_TRANSACTION_MARKER = '-- migrate:no-transaction';

function currentSchema(env = process.env) {
  const schema = env.TEST_DB_SCHEMA;
  if (!schema) return null;
  if (!SCHEMA_PATTERN.test(schema)) {
    throw new Error(`TEST_DB_SCHEMA "${schema}" is not a safe PostgreSQL identifier`);
  }
  return schema;
}

function migrationFiles(directory = MIGRATIONS_DIR) {
  return fs
    .readdirSync(directory)
    .filter(file => file.endsWith('.sql'))
    .sort();
}

/**
 * Drops and recreates the test schema, then applies every migration in order.
 * @returns {Promise<string>} the prepared schema name
 */
async function prepareSchema(options = {}) {
  const schema = options.schema || currentSchema();
  const connectionString = options.connectionString || process.env.DATABASE_URL;
  const migrationsDir = options.migrationsDir || MIGRATIONS_DIR;

  if (!schema) throw new Error('TEST_DB_SCHEMA is not set; refusing to write the public schema');
  if (!connectionString)
    throw new Error('DATABASE_URL is not set; integration tests need PostgreSQL');

  const client = new Client({ connectionString });
  await client.connect();
  try {
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.query(`CREATE SCHEMA ${schema}`);
    // Extensions are database-wide; keep them in public so every worker's
    // search_path can resolve gin_trgm_ops. CHECK-then-CREATE races across
    // workers, so serialize it with an advisory lock.
    await client.query('SELECT pg_advisory_lock(4242, 1)');
    try {
      await client.query('CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public');
    } finally {
      await client.query('SELECT pg_advisory_unlock(4242, 1)');
    }

    for (const file of migrationFiles(migrationsDir)) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      const noTransaction = sql.split('\n').slice(0, 20).join('\n').includes(NO_TRANSACTION_MARKER);
      if (noTransaction) {
        await client.query(`SET search_path TO ${schema}, public`);
        await client.query(sql);
        continue;
      }
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path TO ${schema}, public`);
      await client.query(sql);
      await client.query('COMMIT');
    }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw new Error(`prepareSchema(${schema}) failed: ${err.message}`, { cause: err });
  } finally {
    await client.end();
  }

  return schema;
}

module.exports = {
  MIGRATIONS_DIR,
  SCHEMA_PATTERN,
  currentSchema,
  migrationFiles,
  prepareSchema,
};
