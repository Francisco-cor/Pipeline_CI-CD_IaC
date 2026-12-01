'use strict';

// Drops the per-worker schemas created by jest-schema-setup.js after the Jest
// run. Best-effort: a cleanup error is reported but never turns a green suite
// into a failure. Set TEST_KEEP_SCHEMA=true to keep the schemas for debugging.

const path = require('path');

const { Client } = require('pg');

const SCHEMA_PATTERN = /^[a-z_][a-z0-9_]{0,40}$/;
const KEEP_VALUES = new Set(['1', 'true', 'yes', 'on']);

// Keep this in sync with jest-schema-setup.js: npm sets npm_package_name for
// workspace scripts; direct jest runs fall back to the package directory name.
function serviceKey(env = process.env) {
  const fromNpm = String(env.npm_package_name || '');
  const base = fromNpm ? fromNpm.replace(/^svc-/, '') : path.basename(process.cwd());
  return (
    base
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'tests'
  );
}

function schemaPrefix(env = process.env) {
  return `test_${serviceKey(env)}`.slice(0, 32);
}

/**
 * @param {object} [options]
 * @param {object} [options.env]
 * @param {string} [options.connectionString]
 * @param {string} [options.prefix]
 * @returns {Promise<string[]>} dropped schema names
 */
async function dropWorkerSchemas(options = {}) {
  const env = options.env || process.env;
  const connectionString = options.connectionString || env.DATABASE_URL;
  if (!connectionString) return [];
  const keepSchema = String(env.TEST_KEEP_SCHEMA || '')
    .trim()
    .toLowerCase();
  if (KEEP_VALUES.has(keepSchema)) return [];

  const prefix = options.prefix || schemaPrefix(env);
  const client = new Client({ connectionString });
  await client.connect();
  try {
    const { rows } = await client.query(
      'SELECT schema_name FROM information_schema.schemata WHERE schema_name LIKE $1',
      [`${prefix}_w%`]
    );

    const dropped = [];
    for (const row of rows) {
      const schema = row.schema_name;
      // LIKE treats `_` as a wildcard, so re-check the literal prefix before
      // interpolating the identifier.
      if (!schema.startsWith(`${prefix}_w`)) continue;
      if (!SCHEMA_PATTERN.test(schema)) continue;
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      dropped.push(schema);
    }
    return dropped;
  } finally {
    await client.end();
  }
}

module.exports = async function globalTeardown() {
  try {
    const dropped = await dropWorkerSchemas();
    if (dropped.length > 0) {
      process.stdout.write(`[jest] dropped test schemas: ${dropped.join(', ')}\n`);
    }
  } catch (err) {
    process.stderr.write(`[jest] schema teardown skipped: ${err.message}\n`);
  }
};

module.exports.dropWorkerSchemas = dropWorkerSchemas;
module.exports.schemaPrefix = schemaPrefix;
