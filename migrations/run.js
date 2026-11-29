// Runs all SQL migration files in order — transactional + advisory lock + version tracking.
// Fase 5: schema_migrations + pg_advisory_lock + BEGIN/COMMIT per file.
// Fase 1: SHA-256 checksum per applied migration + lock/statement timeouts.
// Exit 0 = success → other containers start.
// Exit 1 = failure → other containers don't start, ECS marks deployment failed.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { Client } = require('pg');

const ADVISORY_LOCK_KEY = 727727727; // arbitrary fixed key for migrations
const SSL_MODES = new Set(['disable', 'require', 'verify-full']);
const CONNECT_TIMEOUT_MS = Number(process.env.MIGRATION_CONNECT_TIMEOUT_MS) || 15000;
const LOCK_TIMEOUT_MS = Number(process.env.MIGRATION_LOCK_TIMEOUT_MS) || 60000;

// A rename must not re-run a migration that was already applied under its old
// name on existing databases. The SQL content is identical, so the version row
// is moved to the new filename instead.
const RENAMED_MIGRATIONS = {
  '007_outbox_inbox.sql': '008_outbox_inbox.sql',
};

async function ensureMigrationsTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await client.query('ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum TEXT');
}

function isProdEnv() {
  const value = String(process.env.NODE_ENV || process.env.ENVIRONMENT || '').toLowerCase();
  return value === 'prod' || value === 'production';
}

function validateCaBundle(contents, source) {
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
  if (blocks.length === 0) throw new Error(`${source} does not contain a PEM certificate`);

  let valid = 0;
  for (const block of blocks) {
    try {
      // eslint-disable-next-line no-new
      new crypto.X509Certificate(block);
      valid += 1;
    } catch (_err) {
      // require at least one valid certificate; ignore malformed extras
    }
  }
  if (valid === 0) throw new Error(`${source} contains no parseable X.509 certificate`);
  return { ca: contents, certificates: valid };
}

function loadCaBundle() {
  if (process.env.RDS_CA_BUNDLE && String(process.env.RDS_CA_BUNDLE).trim() !== '') {
    return validateCaBundle(
      String(process.env.RDS_CA_BUNDLE).replace(/\\n/g, '\n'),
      'RDS_CA_BUNDLE'
    );
  }
  const candidates = [
    process.env.RDS_CA_PATH,
    path.join(__dirname, '..', 'certs', 'rds-ca-bundle.pem'),
    '/app/certs/rds-ca-bundle.pem',
    path.join(process.cwd(), 'certs/rds-ca-bundle.pem'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    return { ...validateCaBundle(fs.readFileSync(candidate, 'utf8'), candidate), path: candidate };
  }
  return null;
}

function resolveSslMode(connectionString = process.env.DATABASE_URL) {
  const explicit = String(process.env.DB_SSL_MODE || '')
    .trim()
    .toLowerCase();
  if (explicit) {
    if (!SSL_MODES.has(explicit)) {
      throw new Error(`DB_SSL_MODE must be one of ${[...SSL_MODES].join(', ')}; got "${explicit}"`);
    }
    return explicit;
  }
  const isRds = Boolean(connectionString && /(^|\.)amazonaws\.com(:|\/|$)/i.test(connectionString));
  if (!isRds) return 'disable';
  return isProdEnv() ? 'verify-full' : 'require';
}

function getSslConfig(connectionString = process.env.DATABASE_URL) {
  const mode = resolveSslMode(connectionString);
  if (mode === 'disable') return false;
  if (mode === 'require') return { rejectUnauthorized: false };

  const bundle = loadCaBundle();
  if (!bundle) return { rejectUnauthorized: true };
  return { rejectUnauthorized: true, ca: bundle.ca };
}

function sha256(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function getMigrationFiles(migrationsDir) {
  return fs
    .readdirSync(migrationsDir)
    .filter(f => f.endsWith('.sql'))
    .sort();
}

function migrationChecksum(migrationsDir, file) {
  return sha256(fs.readFileSync(path.join(migrationsDir, file), 'utf8'));
}

async function migrateRenamedVersions(client, applied, files, migrationsDir) {
  for (const [oldName, newName] of Object.entries(RENAMED_MIGRATIONS)) {
    if (!applied.has(oldName) || applied.has(newName) || !files.includes(newName)) continue;
    const oldChecksum = applied.get(oldName);
    const checksum = migrationChecksum(migrationsDir, newName);
    // A rename must not hide an edited file: if the old row recorded a
    // checksum, the new file must have exactly the same content.
    if (oldChecksum && oldChecksum !== checksum) {
      throw new Error(
        `renamed migration ${oldName} -> ${newName} changed content ` +
          `(checksum ${oldChecksum} != ${checksum}); restore the original file or add a new migration`
      );
    }
    await client.query(
      'UPDATE schema_migrations SET version = $1, checksum = $2 WHERE version = $3',
      [newName, checksum, oldName]
    );
    applied.delete(oldName);
    applied.set(newName, checksum);
    console.log(`Renamed applied migration ${oldName} -> ${newName}`);
  }
}

function assertNoPendingMigrationSortsBeforeApplied(files, appliedSet) {
  if (String(process.env.MIGRATIONS_ALLOW_OUT_OF_ORDER || '').toLowerCase() === 'true') return;
  const prefix = file => Number.parseInt(String(file).slice(0, 3), 10) || 0;
  const appliedPrefixes = [...appliedSet].map(prefix).filter(Number.isFinite);
  const maxApplied = appliedPrefixes.length ? Math.max(...appliedPrefixes) : 0;
  const pendingBeforeApplied = files.filter(
    file => !appliedSet.has(file) && prefix(file) < maxApplied
  );
  if (pendingBeforeApplied.length > 0) {
    throw new Error(
      `pending migrations sort before already applied versions: ${pendingBeforeApplied.join(', ')}. ` +
        'Add a new higher-numbered migration instead of editing/reordering history, ' +
        'or set MIGRATIONS_ALLOW_OUT_OF_ORDER=true for an explicit rebaseline.'
    );
  }
}

async function connectWithRetry(client) {
  const retries = Math.max(1, Number(process.env.MIGRATION_CONNECT_RETRIES) || 5);
  let lastError;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      await client.connect();
      return;
    } catch (err) {
      lastError = err;
      if (attempt === retries) break;
      const delayMs = Math.min(5000, 500 * 2 ** (attempt - 1));
      console.warn(
        `Connect attempt ${attempt}/${retries} failed (${err.message}); retrying in ${delayMs}ms`
      );
      // eslint-disable-next-line no-await-in-loop
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

async function acquireAdvisoryLock(client) {
  const started = Date.now();
  for (;;) {
    // pg_try_advisory_lock never waits, so the 5s lock_timeout used for DDL
    // cannot turn a concurrent migration task into a failed deployment.
    // eslint-disable-next-line no-await-in-loop
    const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS locked', [
      ADVISORY_LOCK_KEY,
    ]);
    if (rows[0] && rows[0].locked) return true;
    if (Date.now() - started >= LOCK_TIMEOUT_MS) {
      throw new Error(
        `another migration runner holds the advisory lock (waited ${LOCK_TIMEOUT_MS}ms); ` +
          'run migrations as a single task or retry the deployment'
      );
    }
    // eslint-disable-next-line no-await-in-loop
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}

async function runMigrations(opts = {}) {
  const migrationsDir = opts.migrationsDir || path.join(__dirname, 'sql');
  const client =
    opts.client ||
    new Client({
      connectionString: process.env.DATABASE_URL,
      ssl: getSslConfig(process.env.DATABASE_URL),
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      keepAlive: true,
      application_name: 'erp-migrations',
    });

  const ownsClient = !opts.client;
  let lockAcquired = false;

  try {
    console.log('Connecting to database...');
    if (ownsClient) await connectWithRetry(client);

    console.log('Connected. Pinning search_path...');
    await client.query('SET search_path TO public, pg_catalog');

    console.log('Acquiring advisory lock...');
    await acquireAdvisoryLock(client);
    lockAcquired = true;
    console.log('Lock acquired. Setting migration timeouts...');
    await client.query(
      `SET lock_timeout = '${Number(process.env.MIGRATION_DDL_LOCK_TIMEOUT_MS) || 5000}ms'`
    );
    await client.query(
      `SET statement_timeout = '${Number(process.env.MIGRATION_STATEMENT_TIMEOUT_MS) || 60000}ms'`
    );

    await ensureMigrationsTable(client);

    const files = getMigrationFiles(migrationsDir);
    const { rows: appliedRows } = await client.query(
      'SELECT version, checksum FROM schema_migrations'
    );
    const applied = new Map(appliedRows.map(r => [r.version, r.checksum]));
    const appliedSet = new Set(applied.keys());

    await migrateRenamedVersions(client, applied, files, migrationsDir);
    appliedSet.clear();
    for (const version of applied.keys()) appliedSet.add(version);

    assertNoPendingMigrationSortsBeforeApplied(files, appliedSet);

    // Files that no longer exist (e.g. the old renamed version on a database
    // migrated before this change) are reported but not treated as errors.
    for (const version of appliedSet) {
      if (!files.includes(version)) {
        console.warn(`Applied migration has no file on disk (ignored): ${version}`);
      }
    }

    for (const file of files) {
      const checksum = migrationChecksum(migrationsDir, file);

      if (appliedSet.has(file)) {
        const appliedChecksum = applied.get(file);
        if (!appliedChecksum) {
          // Backfill for databases migrated before checksums existed.
          await client.query('UPDATE schema_migrations SET checksum = $1 WHERE version = $2', [
            checksum,
            file,
          ]);
          console.log(`Backfilled checksum: ${file}`);
        } else if (appliedChecksum !== checksum) {
          throw new Error(
            `migration ${file} changed after being applied (checksum mismatch: ${appliedChecksum} != ${checksum})`
          );
        }
        console.log(`Skipping already applied: ${file}`);
        continue;
      }

      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      // `-- migrate:no-transaction` is required for CREATE INDEX CONCURRENTLY
      // and other statements that PostgreSQL refuses inside a transaction.
      const noTransaction = /^\s*--\s*migrate:\s*no-transaction\b/im.test(sql);
      console.log(`Running migration: ${file}${noTransaction ? ' (no transaction)' : ''}`);

      try {
        if (!noTransaction) await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [
          file,
          checksum,
        ]);
        if (!noTransaction) await client.query('COMMIT');
        console.log(`  ${file} completed`);
      } catch (err) {
        if (!noTransaction) {
          await client.query('ROLLBACK').catch(() => {
            // ignore rollback error
          });
        }
        throw new Error(`${file} failed: ${err.message}`);
      }
    }

    console.log('All migrations completed successfully.');
    if (lockAcquired) await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]);
    return { applied: files.length };
  } catch (err) {
    if (lockAcquired) {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]).catch(() => {
          // ignore
        });
      } catch (_) {
        // ignore unlock error
      }
    }
    throw err;
  } finally {
    if (ownsClient) {
      await client.end().catch(() => {
        // ignore
      });
    }
  }
}

async function main() {
  try {
    await runMigrations();
    process.exit(0);
  } catch (err) {
    console.error('Migration failed:', err.message);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  ADVISORY_LOCK_KEY,
  RENAMED_MIGRATIONS,
  runMigrations,
  ensureMigrationsTable,
  getMigrationFiles,
  migrationChecksum,
  sha256,
  getSslConfig,
  resolveSslMode,
  loadCaBundle,
  validateCaBundle,
  acquireAdvisoryLock,
  assertNoPendingMigrationSortsBeforeApplied,
};
