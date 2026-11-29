#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Compares the live PostgreSQL schema with docs/data-model.md. Every table and
// column in the public schema must be mentioned in the document; a new column
// that nobody documented fails verify-full and the CI job that applies the
// migrations.
//
// Usage: DATABASE_URL=postgresql://... node scripts/check-data-model.js
'use strict';

/* eslint-disable no-console -- CLI diagnostics go to stdout/stderr */

const fs = require('fs');
const path = require('path');

// pg is required lazily so the pure checkSchema tests run in the Ops lint job
// (no npm install needed there).
const DOC_PATH = path.join(__dirname, '..', 'docs', 'data-model.md');

function mentions(text, token) {
  const escaped = String(token).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9_])${escaped}([^A-Za-z0-9_]|$)`).test(text);
}

async function readSchema(connectionString) {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  const client = new Client({ connectionString, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    const tables = await client.query(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
        ORDER BY table_name`
    );
    const columns = await client.query(
      `SELECT table_name, column_name
         FROM information_schema.columns
        WHERE table_schema = 'public'
        ORDER BY table_name, ordinal_position`
    );
    return { tables: tables.rows.map(row => row.table_name), columns: columns.rows };
  } finally {
    await client.end();
  }
}

function checkSchema(schema, doc) {
  const errors = [];

  for (const table of schema.tables) {
    if (!mentions(doc, table)) {
      errors.push(`table "${table}" is not documented in docs/data-model.md`);
    }
  }

  const columnsByTable = new Map();
  for (const { table_name: table, column_name: column } of schema.columns) {
    if (!columnsByTable.has(table)) columnsByTable.set(table, []);
    columnsByTable.get(table).push(column);
  }
  for (const [table, columns] of columnsByTable) {
    for (const column of columns) {
      // Table sections repeat shared names (id, created_at); the document is
      // checked as a whole so the ER diagram and prose both count.
      if (!mentions(doc, column)) {
        errors.push(`column "${table}.${column}" is not documented in docs/data-model.md`);
      }
    }
  }

  return {
    errors,
    tables: schema.tables.length,
    columns: schema.columns.length,
  };
}

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error('check-data-model: DATABASE_URL is required (apply migrations first)');
    process.exit(2);
  }

  const doc = fs.readFileSync(DOC_PATH, 'utf8');
  let schema;
  try {
    schema = await readSchema(connectionString);
  } catch (err) {
    console.error(`check-data-model: cannot read the schema: ${err.message}`);
    process.exit(2);
  }

  const result = checkSchema(schema, doc);
  for (const error of result.errors) console.error(`error: ${error}`);
  if (result.errors.length > 0) {
    console.error(`check-data-model: ${result.errors.length} undocumented column/table(s)`);
    process.exit(1);
  }
  console.log(
    `check-data-model: ok — ${result.tables} table(s) and ${result.columns} column(s) documented`
  );
}

if (require.main === module) {
  main();
}

module.exports = { checkSchema, mentions, readSchema, DOC_PATH };
