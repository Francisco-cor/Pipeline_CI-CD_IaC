'use strict';

// SPDX-License-Identifier: MIT
// TLS policy for PostgreSQL connections.
//
// DB_SSL_MODE is explicit and intentionally has no "guess from hostname"
// behavior:
//   disable     - no TLS (local docker compose)
//   require     - TLS without certificate verification (managed dev/staging)
//   verify-full - TLS + CA verification (production)
//
// When DB_SSL_MODE is unset, the mode is derived from the environment and the
// connection string: a local URL is disable, a non-production RDS URL is
// require, and production is verify-full. The CA bundle is validated before it
// is handed to node-postgres; a placeholder fail-closes instead of silently
// disabling verification.

const { X509Certificate } = require('crypto');
const fs = require('fs');
const path = require('path');

const MODES = new Set(['disable', 'require', 'verify-full']);

function isProdEnv(env) {
  const value = String(env.NODE_ENV || env.ENVIRONMENT || '').toLowerCase();
  return value === 'prod' || value === 'production';
}

function isRds(connectionString) {
  return Boolean(connectionString && /(^|\.)amazonaws\.com(:|\/|$)/i.test(connectionString));
}

function candidateBundlePaths(env) {
  const paths = [];
  if (env.RDS_CA_PATH) paths.push(env.RDS_CA_PATH);
  paths.push(
    path.join(__dirname, '..', '..', '..', 'certs', 'rds-ca-bundle.pem'),
    '/app/certs/rds-ca-bundle.pem',
    path.join(process.cwd(), 'certs', 'rds-ca-bundle.pem')
  );
  return [...new Set(paths)];
}

function validateBundle(contents, source = 'RDS_CA_BUNDLE') {
  if (typeof contents !== 'string' || contents.trim() === '') {
    throw new Error(`${source} is empty`);
  }
  if (/PLACEHOLDER|MIIBEXAMPLE/i.test(contents)) {
    throw new Error(
      `${source} is a placeholder; download the AWS RDS global bundle ` +
        '(https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem)'
    );
  }

  const blocks =
    contents.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || [];
  if (blocks.length === 0) {
    throw new Error(`${source} does not contain a PEM certificate`);
  }

  let valid = 0;
  for (const block of blocks) {
    try {
      // X509Certificate parses and validates the DER structure.
      // eslint-disable-next-line no-new
      new X509Certificate(block);
      valid += 1;
    } catch (_err) {
      // A bundle may include one malformed entry; require at least one valid
      // certificate and fail only when every entry is unreadable.
    }
  }
  if (valid === 0) {
    throw new Error(`${source} contains no parseable X.509 certificate`);
  }
  return { ca: contents, certificates: valid };
}

function loadCaBundle(env = process.env) {
  if (env.RDS_CA_BUNDLE && String(env.RDS_CA_BUNDLE).trim() !== '') {
    return validateBundle(String(env.RDS_CA_BUNDLE).replace(/\\n/g, '\n'), 'RDS_CA_BUNDLE');
  }

  for (const candidate of candidateBundlePaths(env)) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const contents = fs.readFileSync(candidate, 'utf8');
      return { ...validateBundle(contents, candidate), path: candidate };
    } catch (err) {
      // A file that exists but is invalid must not be skipped silently: that is
      // exactly how a placeholder reached production before.
      if (fs.existsSync(candidate)) throw err;
    }
  }
  return null;
}

function resolveSslMode({ connectionString = process.env.DATABASE_URL, env = process.env } = {}) {
  const explicit = String(env.DB_SSL_MODE || '')
    .trim()
    .toLowerCase();
  if (explicit) {
    if (!MODES.has(explicit)) {
      throw new Error(`DB_SSL_MODE must be one of ${[...MODES].join(', ')}; got "${explicit}"`);
    }
    return explicit;
  }
  if (!connectionString || !isRds(connectionString)) return 'disable';
  return isProdEnv(env) ? 'verify-full' : 'require';
}

function getSslConfig(opts = {}) {
  const env = opts.env || process.env;
  const mode = resolveSslMode({ connectionString: opts.connectionString, env });
  if (mode === 'disable') return false;
  if (mode === 'require') return { rejectUnauthorized: false };

  const bundle = loadCaBundle(env);
  if (!bundle) {
    // No bundle on disk: fall back to the platform trust store. This is still
    // verification, unlike the old rejectUnauthorized:false fallback.
    return { rejectUnauthorized: true };
  }
  return { rejectUnauthorized: true, ca: bundle.ca };
}

module.exports = {
  MODES,
  getSslConfig,
  loadCaBundle,
  resolveSslMode,
  validateBundle,
  isRds,
  isProdEnv,
};
