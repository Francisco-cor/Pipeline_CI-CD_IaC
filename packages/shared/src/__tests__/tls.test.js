'use strict';

const fs = require('fs');
const path = require('path');

const { getSslConfig, loadCaBundle, resolveSslMode, validateBundle } = require('../tls');

const BUNDLE_PATH = path.join(__dirname, '..', '..', '..', '..', 'certs', 'rds-ca-bundle.pem');

describe('TLS policy', () => {
  it('rejects an empty bundle', () => {
    expect(() => validateBundle('')).toThrow(/empty/);
  });

  it('rejects the historical placeholder before node-postgres sees it', () => {
    const placeholder = [
      '-----BEGIN CERTIFICATE-----',
      'MIIBEXAMPLEPLACEHOLDERFORRDSBUNDLENOTREALCERTIFICATE',
      '-----END CERTIFICATE-----',
    ].join('\n');
    expect(() => validateBundle(placeholder)).toThrow(/placeholder/);
  });

  it('rejects a PEM block that is not a parseable certificate', () => {
    const bogus = '-----BEGIN CERTIFICATE-----\nnot-a-certificate\n-----END CERTIFICATE-----';
    expect(() => validateBundle(bogus)).toThrow(/parseable/);
  });

  it('accepts the committed AWS trust store', () => {
    const bundle = fs.readFileSync(BUNDLE_PATH, 'utf8');
    const result = validateBundle(bundle, BUNDLE_PATH);
    expect(result.certificates).toBeGreaterThanOrEqual(100);
    expect(result.ca).toContain('BEGIN CERTIFICATE');
  });

  it('resolves an explicit mode and rejects an unknown one', () => {
    expect(
      resolveSslMode({ connectionString: 'postgres://db/app', env: { DB_SSL_MODE: 'disable' } })
    ).toBe('disable');
    expect(
      resolveSslMode({ connectionString: 'postgres://db/app', env: { DB_SSL_MODE: 'require' } })
    ).toBe('require');
    expect(() =>
      resolveSslMode({ connectionString: 'postgres://db/app', env: { DB_SSL_MODE: 'prefer' } })
    ).toThrow(/DB_SSL_MODE/);
  });

  it('derives disable for local URLs and verify-full for RDS in production', () => {
    expect(resolveSslMode({ connectionString: 'postgres://localhost/app', env: {} })).toBe(
      'disable'
    );
    expect(
      resolveSslMode({
        connectionString: 'postgres://user:pass@db.abc.us-east-2.rds.amazonaws.com:5432/app',
        env: { NODE_ENV: 'production' },
      })
    ).toBe('verify-full');
    expect(
      resolveSslMode({
        connectionString: 'postgres://user:pass@db.abc.us-east-2.rds.amazonaws.com:5432/app',
        env: { NODE_ENV: 'development' },
      })
    ).toBe('require');
  });

  it('builds a verification config from an inline bundle', () => {
    const bundle = fs.readFileSync(BUNDLE_PATH, 'utf8');
    const config = getSslConfig({
      connectionString: 'postgres://db/app',
      env: { DB_SSL_MODE: 'verify-full', RDS_CA_BUNDLE: bundle },
    });
    expect(config.rejectUnauthorized).toBe(true);
    expect(config.ca).toContain('BEGIN CERTIFICATE');
  });

  it('turns TLS off for disable and skips verification for require', () => {
    expect(
      getSslConfig({ connectionString: 'postgres://db/app', env: { DB_SSL_MODE: 'disable' } })
    ).toBe(false);
    expect(
      getSslConfig({ connectionString: 'postgres://db/app', env: { DB_SSL_MODE: 'require' } })
    ).toEqual({ rejectUnauthorized: false });
  });

  it('loads the on-disk bundle when no inline value is present', () => {
    const bundle = loadCaBundle({ RDS_CA_PATH: BUNDLE_PATH });
    expect(bundle.path).toBe(BUNDLE_PATH);
    expect(bundle.certificates).toBeGreaterThanOrEqual(100);
  });
});
