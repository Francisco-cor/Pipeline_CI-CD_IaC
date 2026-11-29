'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { lintFile, splitStatements } = require('../check-migrations');

function lint(sql, name = '001_valid.sql') {
  return lintFile(name, sql);
}

test('accepts a conservative migration', () => {
  const result = lint(
    'CREATE TABLE IF NOT EXISTS widgets (id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL);\n'
  );
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
});

test('rejects transaction control owned by the runner', () => {
  const result = lint('BEGIN;\nCREATE TABLE IF NOT EXISTS t (id int);\nCOMMIT;\n');
  assert.equal(result.errors.length, 2);
  assert.match(result.errors[0], /transaction control/);
});

test('rejects ADD COLUMN NOT NULL without a default', () => {
  const result = lint('ALTER TABLE t ADD COLUMN IF NOT EXISTS name TEXT NOT NULL;\n');
  assert.match(result.errors[0], /NOT NULL needs a DEFAULT/);
});

test('accepts ADD COLUMN NOT NULL with a default', () => {
  const result = lint(
    'ALTER TABLE t ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();\n'
  );
  assert.deepEqual(result.errors, []);
});

test('requires IF NOT EXISTS on indexes and extensions', () => {
  const result = lint('CREATE INDEX idx ON t (id);\nCREATE EXTENSION pg_trgm;\n');
  assert.equal(result.errors.length, 2);
});

test('CONCURRENTLY needs the no-transaction marker', () => {
  const result = lint('CREATE INDEX CONCURRENTLY IF NOT EXISTS idx ON t (id);\n');
  assert.match(result.errors[0], /migrate:no-transaction/);
});

test('the no-transaction marker needs a concurrent operation', () => {
  const result = lint('-- migrate:no-transaction\nCREATE INDEX IF NOT EXISTS idx ON t (id);\n');
  assert.match(result.errors[0], /only for CONCURRENTLY/);
});

test('destructive statements need an explicit marker', () => {
  const rejected = lint('DROP TABLE widgets;\n');
  assert.match(rejected.errors[0], /lint:allow-destructive/);

  const accepted = lint('-- lint:allow-destructive\nDROP TABLE IF EXISTS widgets;\n');
  assert.deepEqual(accepted.errors, []);
});

test('requires a trailing semicolon', () => {
  const result = lint('CREATE TABLE IF NOT EXISTS t (id int)\n');
  assert.match(result.errors[0], /does not end with ';'/);
});

test('ignores semicolons in strings and dollar-quoted bodies', () => {
  const { statements, unterminated } = splitStatements(
    "INSERT INTO t (v) VALUES ('a;b');\nCREATE FUNCTION f() RETURNS void AS $$ BEGIN PERFORM 1; END; $$ LANGUAGE plpgsql;\n"
  );
  assert.equal(unterminated, false);
  assert.equal(statements.length, 2);
  assert.match(statements[0].sql, /a;b/);
});

test('uses the statement line for diagnostics', () => {
  const result = lint('-- header\n\nBEGIN;\n');
  assert.match(result.errors[0], /^001_valid\.sql:\d+:/);
});
