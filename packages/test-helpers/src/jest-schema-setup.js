'use strict';

// Runs before any test module is required (Jest setupFiles), so the shared pool
// is created with the worker's search_path already in place.

const path = require('path');

function serviceKey() {
  const fromNpm = String(process.env.npm_package_name || '');
  const base = fromNpm ? fromNpm.replace(/^svc-/, '') : path.basename(process.cwd());
  return (
    base
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'tests'
  );
}

const worker = Number(process.env.JEST_WORKER_ID) || 1;
const prefix = `test_${serviceKey()}`.slice(0, 32);
process.env.TEST_DB_SCHEMA = `${prefix}_w${worker}`;
