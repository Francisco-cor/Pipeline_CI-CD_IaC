#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Batched retention for audit_log, outbox_events and inbox_events.
//
// The outbox keeps growing when SQS is disabled: the producer writes events but
// no relay publishes them and nothing deletes the rows. This job applies an
// age-based policy without a long table lock:
//
//   1. acquire pg_try_advisory_lock(727727729) for the whole run;
//   2. per class, select a bounded batch with FOR UPDATE SKIP LOCKED;
//   3. optionally append the rows to NDJSON and fsync before deleting them;
//   4. delete by ctid in the same transaction and repeat until --max-batches.
//
// Dry-run is the default; nothing is deleted without --apply. idempotency_keys
// are intentionally out of scope: cleanupIdempotencyKeys() already runs on a
// timer in the ordenes/stock services (packages/shared/src/idempotency.js).
//
// Usage: DATABASE_URL=postgresql://... node scripts/retention.js [options]
'use strict';

/* eslint-disable no-console -- CLI diagnostics go to stdout/stderr */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { Pool } = require('pg');

const { getSslConfig } = require('../migrations/run');

const ADVISORY_LOCK_KEY = 727727729;
const SCHEMA_PATTERN = /^[a-z_][a-z0-9_]{0,40}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

const DEFAULT_DAYS = Object.freeze({
  audit: 90,
  outbox: 7,
  outboxDead: 30,
  outboxPending: 30,
  inbox: 30,
});

// Each entry is one independently batching policy. `predicate` must be a
// non-overlapping age filter: a dead row is terminal, so the published class
// excludes dead_at and the dead class owns every row marked dead_at.
const RETENTION_CLASSES = Object.freeze([
  {
    key: 'audit_log',
    table: 'audit_log',
    ageColumn: 'occurred_at',
    daysOption: 'auditDays',
    predicate: 'occurred_at < $1::timestamptz',
  },
  {
    key: 'outbox_published',
    table: 'outbox_events',
    ageColumn: 'published_at',
    daysOption: 'outboxDays',
    predicate: 'published_at IS NOT NULL AND dead_at IS NULL AND published_at < $1::timestamptz',
  },
  {
    key: 'outbox_dead',
    table: 'outbox_events',
    ageColumn: 'dead_at',
    daysOption: 'outboxDeadDays',
    predicate: 'dead_at IS NOT NULL AND dead_at < $1::timestamptz',
  },
  {
    key: 'outbox_pending',
    table: 'outbox_events',
    ageColumn: 'created_at',
    daysOption: 'outboxPendingDays',
    predicate: 'published_at IS NULL AND dead_at IS NULL AND created_at < $1::timestamptz',
    pending: true,
  },
  {
    key: 'inbox_events',
    table: 'inbox_events',
    ageColumn: 'received_at',
    daysOption: 'inboxDays',
    predicate: 'received_at < $1::timestamptz',
  },
]);

const USAGE = `Usage: node scripts/retention.js [options]

Deletes old audit/outbox/inbox rows in bounded batches. Dry-run by default:
nothing is deleted unless --apply is passed.

  --apply                    Delete rows (default: report only)
  --dry-run                  Explicit dry run (default)
  --include-pending          Also delete unpublished, non-dead outbox rows
  --archive-dir <dir>        Write rows to NDJSON (mode 0600) before deleting
  --audit-days <n>           audit_log window          (RETENTION_AUDIT_DAYS=90)
  --outbox-days <n>          published outbox window   (RETENTION_OUTBOX_DAYS=7)
  --outbox-dead-days <n>     dead outbox window        (RETENTION_OUTBOX_DEAD_DAYS=30)
  --outbox-pending-days <n>  pending outbox window     (RETENTION_OUTBOX_PENDING_DAYS=30)
  --inbox-days <n>           inbox window              (RETENTION_INBOX_DAYS=30)
  --batch <n>                Rows per transaction (default 1000)
  --max-batches <n>          Per-class batch cap (default 1000)
  --schema <name>            Test schema: SET search_path to <name>, public
  --json                     Print a JSON summary
  --help                     Show this help

Pending outbox rows are skipped unless --include-pending is passed; they may be
the only copy of an event when SQS is disabled. Without --archive-dir the
deleted rows are gone permanently. DATABASE_URL is required.`;

function toInteger(value, name, minimum) {
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) {
    throw new Error(`${name} must be an integer >= ${minimum}; got "${text}"`);
  }
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    throw new Error(`${name} must be an integer >= ${minimum}; got "${text}"`);
  }
  return parsed;
}

function envInteger(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || String(raw).trim() === '') return fallback;
  return toInteger(raw, name, 0);
}

function parseArgs(argv, env = process.env) {
  const options = {
    dryRun: true,
    includePending: false,
    json: false,
    help: false,
    schema: null,
    archiveDir: null,
    auditDays: envInteger(env, 'RETENTION_AUDIT_DAYS', DEFAULT_DAYS.audit),
    outboxDays: envInteger(env, 'RETENTION_OUTBOX_DAYS', DEFAULT_DAYS.outbox),
    outboxDeadDays: envInteger(env, 'RETENTION_OUTBOX_DEAD_DAYS', DEFAULT_DAYS.outboxDead),
    outboxPendingDays: envInteger(env, 'RETENTION_OUTBOX_PENDING_DAYS', DEFAULT_DAYS.outboxPending),
    inboxDays: envInteger(env, 'RETENTION_INBOX_DAYS', DEFAULT_DAYS.inbox),
    batchSize: 1000,
    maxBatches: 1000,
  };

  let applySeen = false;
  let dryRunSeen = false;

  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index];
    const separator = raw.startsWith('--') ? raw.indexOf('=') : -1;
    const flag = separator === -1 ? raw : raw.slice(0, separator);
    const inlineValue = separator === -1 ? undefined : raw.slice(separator + 1);

    const takeValue = () => {
      if (inlineValue !== undefined) return inlineValue;
      index += 1;
      if (index >= argv.length) throw new Error(`${flag} requires a value`);
      return argv[index];
    };

    switch (flag) {
      case '--help':
        options.help = true;
        break;
      case '--apply':
        options.dryRun = false;
        applySeen = true;
        break;
      case '--dry-run':
        options.dryRun = true;
        dryRunSeen = true;
        break;
      case '--json':
        options.json = true;
        break;
      case '--include-pending':
        options.includePending = true;
        break;
      case '--archive-dir':
        options.archiveDir = takeValue();
        break;
      case '--schema':
        options.schema = takeValue();
        break;
      case '--audit-days':
        options.auditDays = toInteger(takeValue(), '--audit-days', 0);
        break;
      case '--outbox-days':
        options.outboxDays = toInteger(takeValue(), '--outbox-days', 0);
        break;
      case '--outbox-dead-days':
        options.outboxDeadDays = toInteger(takeValue(), '--outbox-dead-days', 0);
        break;
      case '--outbox-pending-days':
        options.outboxPendingDays = toInteger(takeValue(), '--outbox-pending-days', 0);
        break;
      case '--inbox-days':
        options.inboxDays = toInteger(takeValue(), '--inbox-days', 0);
        break;
      case '--batch':
        options.batchSize = toInteger(takeValue(), '--batch', 1);
        break;
      case '--max-batches':
        options.maxBatches = toInteger(takeValue(), '--max-batches', 1);
        break;
      default:
        throw new Error(`unknown argument "${raw}" (try --help)`);
    }
  }

  if (applySeen && dryRunSeen) {
    throw new Error('--apply and --dry-run are mutually exclusive');
  }
  if (options.schema !== null && !SCHEMA_PATTERN.test(options.schema)) {
    throw new Error(`--schema must match ${SCHEMA_PATTERN}`);
  }
  if (options.archiveDir !== null && String(options.archiveDir).trim() === '') {
    throw new Error('--archive-dir must not be empty');
  }

  return options;
}

function normalizeOptions(input = {}) {
  if (!input.pool) throw new Error('runRetention requires a pg Pool');
  const schema = input.schema === undefined || input.schema === null ? null : String(input.schema);
  if (schema !== null && !SCHEMA_PATTERN.test(schema)) {
    throw new Error(`schema must match ${SCHEMA_PATTERN}`);
  }
  const sourceNow = input.now === undefined ? new Date() : new Date(input.now);
  if (Number.isNaN(sourceNow.getTime())) throw new Error('now must be a valid date');

  return {
    pool: input.pool,
    dryRun: input.dryRun === undefined ? true : Boolean(input.dryRun),
    includePending: Boolean(input.includePending),
    schema,
    archiveDir:
      input.archiveDir === undefined || input.archiveDir === null
        ? null
        : path.resolve(String(input.archiveDir)),
    now: sourceNow,
    auditDays: toInteger(input.auditDays ?? DEFAULT_DAYS.audit, 'auditDays', 0),
    outboxDays: toInteger(input.outboxDays ?? DEFAULT_DAYS.outbox, 'outboxDays', 0),
    outboxDeadDays: toInteger(input.outboxDeadDays ?? DEFAULT_DAYS.outboxDead, 'outboxDeadDays', 0),
    outboxPendingDays: toInteger(
      input.outboxPendingDays ?? DEFAULT_DAYS.outboxPending,
      'outboxPendingDays',
      0
    ),
    inboxDays: toInteger(input.inboxDays ?? DEFAULT_DAYS.inbox, 'inboxDays', 0),
    batchSize: toInteger(input.batchSize ?? 1000, 'batchSize', 1),
    maxBatches: toInteger(input.maxBatches ?? 1000, 'maxBatches', 1),
  };
}

function cutoffDate(days, now) {
  const cutoff = new Date(now.getTime() - days * DAY_MS);
  if (Number.isNaN(cutoff.getTime()))
    throw new Error(`retention window of ${days} day(s) is invalid`);
  return cutoff.toISOString();
}

async function withConnection(pool, fn) {
  if (!pool || typeof pool.connect !== 'function') {
    throw new Error('runRetention requires a pg Pool');
  }
  const client = await pool.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

async function acquireLock(client) {
  const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS locked', [
    ADVISORY_LOCK_KEY,
  ]);
  if (!rows[0] || rows[0].locked !== true) {
    const error = new Error(
      `another retention run holds advisory lock ${ADVISORY_LOCK_KEY}; ` +
        'refusing to run concurrently'
    );
    error.code = 'RETENTION_LOCKED';
    throw error;
  }
}

async function countCandidates(client, spec, cutoff) {
  const { rows } = await client.query(
    `SELECT count(*)::bigint AS count FROM ${spec.table} WHERE ${spec.predicate}`,
    [cutoff]
  );
  return Number(rows[0].count);
}

function archiveFileFor(archive, spec) {
  if (!archive.files.has(spec.key)) {
    const file = path.join(archive.dir, `${spec.key}-${archive.runId}.ndjson`);
    archive.files.set(spec.key, file);
    archive.fileList.push(file);
  }
  return archive.files.get(spec.key);
}

// Appending and fsyncing inside the batch transaction means a crash before the
// DELETE leaves at worst an archived row that is still in the table; it never
// deletes a row that was not written to disk. The file is append-only, so a
// later failed run may leave a harmless superset of the committed batches.
function archiveRows(archive, spec, rows) {
  const file = archiveFileFor(archive, spec);
  const fd = fs.openSync(file, 'a', 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    let payload = '';
    for (const row of rows) {
      // ctid is a physical locator, not a restorable column.
      payload += `${JSON.stringify(row, (key, value) => (key === 'ctid' ? undefined : value))}\n`;
    }
    fs.writeSync(fd, payload);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  archive.rows += rows.length;
  archive.byTable[spec.key] = (archive.byTable[spec.key] || 0) + rows.length;
}

async function deleteBatches(client, spec, cutoff, options, summary, archive) {
  let batches = 0;
  let deleted = 0;
  let exhausted = false;

  while (batches < options.maxBatches) {
    let rows;
    await client.query('BEGIN');
    try {
      const selected = await client.query(
        `SELECT ctid, * FROM ${spec.table}
          WHERE ${spec.predicate}
          ORDER BY ${spec.ageColumn}
          LIMIT $2
          FOR UPDATE SKIP LOCKED`,
        [cutoff, options.batchSize]
      );
      rows = selected.rows;
      if (rows.length === 0) {
        await client.query('COMMIT');
        exhausted = true;
        break;
      }

      if (archive) archiveRows(archive, spec, rows);

      const ctids = rows.map(row => row.ctid);
      const result = await client.query(`DELETE FROM ${spec.table} WHERE ctid = ANY($1::tid[])`, [
        ctids,
      ]);
      await client.query('COMMIT');
      deleted += result.rowCount;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    }

    batches += 1;
    if (rows.length < options.batchSize) {
      exhausted = true;
      break;
    }
  }

  if (!exhausted) {
    // The cap was hit. Confirm there is really more work instead of assuming
    // a full last batch means another one exists.
    const remaining = await client.query(
      `SELECT 1 FROM ${spec.table} WHERE ${spec.predicate} LIMIT 1`,
      [cutoff]
    );
    if (remaining.rows.length > 0) summary.truncated = true;
  }
  return { batches, deleted };
}

function newArchive(dir, now) {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  const runId = `${stamp}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  return {
    dir,
    runId,
    files: new Map(),
    fileList: [],
    rows: 0,
    byTable: {},
  };
}

/**
 * Pure-ish orchestration: every PostgreSQL and filesystem dependency is passed
 * in, so tests can call it with a temporary schema and no CLI.
 *
 * @param {object} input
 * @param {import('pg').Pool} input.pool
 * @param {boolean} [input.dryRun=true] - report candidates without deleting
 * @param {boolean} [input.includePending=false] - opt in to pending outbox rows
 * @param {string|null} [input.archiveDir] - NDJSON directory; required before deleting if set
 * @param {string|null} [input.schema] - test schema for SET search_path
 * @param {Date|string|number} [input.now] - deterministic clock for tests
 * @returns {Promise<object>} JSON-serializable summary
 */
async function runRetention(input = {}) {
  const options = normalizeOptions(input);
  const startedAt = Date.now();
  const summary = {
    dryRun: options.dryRun,
    schema: options.schema || 'public',
    runId: null,
    cutoffs: {},
    candidates: options.dryRun ? {} : null,
    deleted: {},
    deletedByTable: { audit_log: 0, outbox_events: 0, inbox_events: 0 },
    batches: {},
    archived: { rows: 0, files: [] },
    skippedPending: 0,
    truncated: false,
    duration: 0,
  };
  for (const spec of RETENTION_CLASSES) {
    summary.deleted[spec.key] = 0;
    summary.batches[spec.key] = 0;
  }

  await withConnection(options.pool, async client => {
    let previousSearchPath = null;
    let locked = false;
    try {
      if (options.schema) {
        // The identifier is validated by SCHEMA_PATTERN above. Restore the
        // caller's path (a pool may have been created with a test schema in
        // its startup options) instead of resetting it to the default.
        const { rows } = await client.query('SHOW search_path');
        previousSearchPath = rows[0].search_path;
        await client.query(`SET search_path TO ${options.schema}, public`);
      }
      await acquireLock(client);
      locked = true;

      let archive = null;
      if (!options.dryRun && options.archiveDir) {
        fs.mkdirSync(options.archiveDir, { recursive: true, mode: 0o700 });
        archive = newArchive(options.archiveDir, options.now);
        summary.runId = archive.runId;
      }

      for (const spec of RETENTION_CLASSES) {
        const cutoff = cutoffDate(options[spec.daysOption], options.now);
        summary.cutoffs[spec.key] = cutoff;

        if (spec.pending && !options.includePending) {
          summary.skippedPending = await countCandidates(client, spec, cutoff);
          continue;
        }
        if (options.dryRun) {
          summary.candidates[spec.key] = await countCandidates(client, spec, cutoff);
          continue;
        }

        const result = await deleteBatches(client, spec, cutoff, options, summary, archive);
        summary.deleted[spec.key] = result.deleted;
        summary.deletedByTable[spec.table] += result.deleted;
        summary.batches[spec.key] = result.batches;
      }

      if (archive) {
        summary.archived = { rows: archive.rows, files: archive.fileList };
        summary.archived.byTable = archive.byTable;
      }
    } finally {
      if (locked) {
        await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]).catch(() => {});
      }
      if (previousSearchPath !== null) {
        await client.query(`SET search_path TO ${previousSearchPath}`).catch(() => {});
      }
    }
  });

  summary.duration = Date.now() - startedAt;
  if (summary.runId === null) delete summary.runId;
  return summary;
}

function formatSummary(summary, options) {
  const lines = [];
  lines.push(`retention: ${summary.dryRun ? 'dry run (no rows deleted)' : 'apply'}`);
  lines.push(`  schema: ${summary.schema}`);

  for (const spec of RETENTION_CLASSES) {
    if (spec.pending && !options.includePending) {
      lines.push(
        `  ${spec.key}: ${summary.skippedPending} row(s) skipped ` +
          `(older than ${options.outboxPendingDays}d; use --include-pending)`
      );
      continue;
    }
    const count = summary.dryRun ? summary.candidates[spec.key] : summary.deleted[spec.key];
    const label = summary.dryRun ? 'candidate(s)' : 'deleted';
    const batches = summary.batches[spec.key];
    const batchNote = summary.dryRun ? '' : ` in ${batches} batch(es)`;
    lines.push(
      `  ${spec.key}: ${count} ${label}${batchNote} ` + `(older than ${options[spec.daysOption]}d)`
    );
  }

  if (summary.archived.rows > 0) {
    lines.push(`  archived: ${summary.archived.rows} row(s)`);
    for (const file of summary.archived.files) lines.push(`    ${file}`);
  } else if (summary.dryRun) {
    lines.push('  archived: none (dry run)');
  } else if (options.archiveDir) {
    lines.push('  archived: no rows were old enough; no files written');
  } else {
    lines.push('  archived: disabled (rows deleted in place; use --archive-dir to keep them)');
  }

  if (summary.truncated) {
    lines.push(`  WARNING: stopped at --max-batches=${options.maxBatches}; more rows may remain`);
  }
  lines.push(`  duration: ${summary.duration} ms`);
  return lines.join('\n');
}

function safeErrorMessage(err) {
  const message = err && err.message ? err.message : String(err);
  return String(message).replace(/(postgres(?:ql)?:\/\/)\S+/gi, '$1[redacted]');
}

async function main(argv = process.argv.slice(2), env = process.env) {
  let options;
  try {
    options = parseArgs(argv, env);
  } catch (err) {
    console.error(`retention: ${safeErrorMessage(err)}`);
    return 1;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }

  const connectionString = env.DATABASE_URL;
  if (!connectionString) {
    console.error('retention: DATABASE_URL is required');
    return 1;
  }

  let pool;
  try {
    pool = new Pool({
      connectionString,
      ssl: getSslConfig(connectionString),
      max: 1,
      application_name: 'erp-retention',
      connectionTimeoutMillis: 5000,
    });
    pool.on('error', err => {
      console.error(`retention: idle client error: ${safeErrorMessage(err)}`);
    });

    const summary = await runRetention({ ...options, pool });
    console.log(options.json ? JSON.stringify(summary) : formatSummary(summary, options));
    return 0;
  } catch (err) {
    console.error(`retention: ${safeErrorMessage(err)}`);
    return 1;
  } finally {
    if (pool) await pool.end().catch(() => {});
  }
}

if (require.main === module) {
  main().then(code => {
    process.exitCode = code;
  });
}

module.exports = {
  ADVISORY_LOCK_KEY,
  DEFAULT_DAYS,
  RETENTION_CLASSES,
  SCHEMA_PATTERN,
  USAGE,
  countCandidates,
  cutoffDate,
  formatSummary,
  main,
  normalizeOptions,
  parseArgs,
  runRetention,
  safeErrorMessage,
};
