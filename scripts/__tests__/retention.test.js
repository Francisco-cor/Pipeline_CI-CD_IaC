'use strict';

// Integration coverage for scripts/retention.js. The suite creates a throwaway
// PostgreSQL schema, applies every migration there and drops it afterwards, so
// the developer's public schema is never touched. Without DATABASE_URL the
// integration test is skipped and only the pure option parsing runs.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { Client, Pool } = require('pg');

const { prepareSchema } = require('../../packages/test-helpers/src/schema');
const { ADVISORY_LOCK_KEY, RETENTION_CLASSES, parseArgs, runRetention } = require('../retention');

const hasDatabase = Boolean(process.env.DATABASE_URL);
const integrationTest = hasDatabase ? test : test.skip;
const SCHEMA = `test_retention_${process.pid}`;
const RETENTION_KEYS = RETENTION_CLASSES.map(spec => spec.key);

const ALL_ZERO = {
  audit_log: 0,
  outbox_published: 0,
  outbox_dead: 0,
  outbox_pending: 0,
  inbox_events: 0,
};

test('parseArgs applies the documented defaults and env windows', () => {
  const defaults = parseArgs([], {});
  assert.equal(defaults.dryRun, true);
  assert.equal(defaults.includePending, false);
  assert.equal(defaults.auditDays, 90);
  assert.equal(defaults.outboxDays, 7);
  assert.equal(defaults.outboxDeadDays, 30);
  assert.equal(defaults.outboxPendingDays, 30);
  assert.equal(defaults.inboxDays, 30);
  assert.equal(defaults.batchSize, 1000);
  assert.equal(defaults.maxBatches, 1000);

  const custom = parseArgs(['--apply', '--audit-days', '30', '--batch=25'], {
    RETENTION_OUTBOX_DAYS: '3',
    RETENTION_INBOX_DAYS: '10',
  });
  assert.equal(custom.dryRun, false);
  assert.equal(custom.auditDays, 30);
  assert.equal(custom.outboxDays, 3);
  assert.equal(custom.inboxDays, 10);
  assert.equal(custom.batchSize, 25);
});

test('parseArgs rejects unsafe schemas, contradictory modes and bad numbers', () => {
  assert.throws(() => parseArgs(['--schema', 'public; DROP TABLE x'], {}), /schema/);
  assert.throws(() => parseArgs(['--apply', '--dry-run'], {}), /mutually exclusive/);
  assert.throws(() => parseArgs(['--batch', '0'], {}), /--batch/);
  assert.throws(() => parseArgs([], { RETENTION_AUDIT_DAYS: 'soon' }), /RETENTION_AUDIT_DAYS/);
});

integrationTest('retention job against a temporary schema', async t => {
  const connectionString = process.env.DATABASE_URL;
  const pool = new Pool({
    connectionString,
    max: 2,
    options: `-c search_path=${SCHEMA},public`,
  });
  const tempDirs = [];

  t.after(async () => {
    await pool.end().catch(() => {});
    const cleanup = new Client({ connectionString });
    try {
      await cleanup.connect();
      await cleanup.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    } finally {
      await cleanup.end().catch(() => {});
    }
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
  });

  await prepareSchema({ schema: SCHEMA, connectionString });

  function tempDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retention-'));
    tempDirs.push(dir);
    return dir;
  }

  async function resetFixtures() {
    await pool.query('TRUNCATE audit_log, outbox_events, inbox_events RESTART IDENTITY');
    await pool.query(`
      INSERT INTO audit_log (occurred_at, action, resource, status) VALUES
        (NOW() - INTERVAL '100 days', 'old-audit-1', 'productos', 200),
        (NOW() - INTERVAL '95 days', 'old-audit-2', 'productos', 201),
        (NOW() - INTERVAL '91 days', 'old-audit-3', 'productos', 202),
        (NOW() - INTERVAL '1 hour', 'new-audit-1', 'productos', 200),
        (NOW(), 'new-audit-2', 'productos', 201)
    `);
    await pool.query(`
      INSERT INTO outbox_events
        (event_id, event_type, aggregate_type, aggregate_id, dedupe_key, payload,
         created_at, published_at, dead_at)
      VALUES
        ('00000000-0000-4000-8000-000000000001', 'test.event', 'test', 1,
         'old-published-1', '{"n":1}'::jsonb, NOW() - INTERVAL '20 days',
         NOW() - INTERVAL '10 days', NULL),
        ('00000000-0000-4000-8000-000000000002', 'test.event', 'test', 2,
         'old-published-2', '{"n":2}'::jsonb, NOW() - INTERVAL '20 days',
         NOW() - INTERVAL '9 days', NULL),
        ('00000000-0000-4000-8000-000000000003', 'test.event', 'test', 3,
         'new-published-1', '{"n":3}'::jsonb, NOW() - INTERVAL '1 day',
         NOW() - INTERVAL '1 hour', NULL),
        ('00000000-0000-4000-8000-000000000004', 'test.event', 'test', 4,
         'old-dead-1', '{"n":4}'::jsonb, NOW() - INTERVAL '60 days', NULL,
         NOW() - INTERVAL '40 days'),
        ('00000000-0000-4000-8000-000000000005', 'test.event', 'test', 5,
         'new-dead-1', '{"n":5}'::jsonb, NOW() - INTERVAL '2 days', NULL,
         NOW() - INTERVAL '1 hour'),
        ('00000000-0000-4000-8000-000000000006', 'test.event', 'test', 6,
         'old-pending-1', '{"n":6}'::jsonb, NOW() - INTERVAL '40 days', NULL, NULL),
        ('00000000-0000-4000-8000-000000000007', 'test.event', 'test', 7,
         'old-pending-2', '{"n":7}'::jsonb, NOW() - INTERVAL '35 days', NULL, NULL),
        ('00000000-0000-4000-8000-000000000008', 'test.event', 'test', 8,
         'new-pending-1', '{"n":8}'::jsonb, NOW(), NULL, NULL)
    `);
    await pool.query(`
      INSERT INTO inbox_events (event_id, event_type, received_at) VALUES
        ('00000000-0000-4000-8000-000000000009', 'test.event', NOW() - INTERVAL '40 days'),
        ('00000000-0000-4000-8000-000000000010', 'test.event', NOW() - INTERVAL '35 days'),
        ('00000000-0000-4000-8000-000000000011', 'test.event', NOW() - INTERVAL '1 hour')
    `);
  }

  async function counts() {
    const { rows } = await pool.query(`
      SELECT
        (SELECT count(*) FROM audit_log)::int AS audit_log,
        (SELECT count(*) FROM outbox_events)::int AS outbox_events,
        (SELECT count(*) FROM inbox_events)::int AS inbox_events
    `);
    return rows[0];
  }

  function normalize(row) {
    const copy = { ...row };
    for (const key of Object.keys(copy)) {
      if (copy[key] instanceof Date) copy[key] = copy[key].toISOString();
    }
    return copy;
  }

  async function selectedRows(sql, sortKey) {
    const { rows } = await pool.query(sql);
    return rows
      .map(normalize)
      .sort((left, right) => String(left[sortKey]).localeCompare(String(right[sortKey])));
  }

  await t.test('dry-run reports candidates without deleting', async () => {
    await resetFixtures();
    const before = await counts();

    const summary = await runRetention({ pool, schema: SCHEMA, dryRun: true });

    assert.equal(summary.dryRun, true);
    assert.deepEqual(summary.candidates, {
      audit_log: 3,
      outbox_published: 2,
      outbox_dead: 1,
      inbox_events: 2,
    });
    assert.deepEqual(summary.deleted, ALL_ZERO);
    assert.equal(summary.skippedPending, 2);
    assert.equal(summary.archived.rows, 0);
    assert.equal(summary.archived.files.length, 0);
    assert.equal(summary.truncated, false);
    assert.ok(summary.duration >= 0);
    assert.deepEqual(await counts(), before);
  });

  await t.test('apply deletes only rows older than each window', async () => {
    await resetFixtures();

    const summary = await runRetention({
      pool,
      schema: SCHEMA,
      dryRun: false,
      batchSize: 2,
    });

    assert.deepEqual(summary.deleted, {
      audit_log: 3,
      outbox_published: 2,
      outbox_dead: 1,
      outbox_pending: 0,
      inbox_events: 2,
    });
    assert.deepEqual(summary.deletedByTable, {
      audit_log: 3,
      outbox_events: 3,
      inbox_events: 2,
    });
    assert.equal(summary.skippedPending, 2);
    assert.equal(summary.archived.rows, 0);
    assert.equal(summary.batches.audit_log, 2); // 3 rows, batch size 2
    assert.deepEqual(await counts(), { audit_log: 2, outbox_events: 5, inbox_events: 1 });

    const audit = await pool.query('SELECT action FROM audit_log ORDER BY action');
    assert.deepEqual(
      audit.rows.map(row => row.action),
      ['new-audit-1', 'new-audit-2']
    );
    const outbox = await pool.query('SELECT dedupe_key FROM outbox_events ORDER BY dedupe_key');
    assert.deepEqual(
      outbox.rows.map(row => row.dedupe_key),
      ['new-dead-1', 'new-pending-1', 'new-published-1', 'old-pending-1', 'old-pending-2']
    );
    const inbox = await pool.query('SELECT event_id::text AS event_id FROM inbox_events');
    assert.deepEqual(
      inbox.rows.map(row => row.event_id),
      ['00000000-0000-4000-8000-000000000011']
    );
  });

  await t.test('pending rows are deleted only with includePending', async () => {
    await resetFixtures();

    const first = await runRetention({ pool, schema: SCHEMA, dryRun: false });
    assert.equal(first.deleted.outbox_pending, 0);
    assert.equal(first.skippedPending, 2);
    const kept = await pool.query(
      "SELECT dedupe_key FROM outbox_events WHERE dedupe_key LIKE 'old-pending-%' ORDER BY dedupe_key"
    );
    assert.deepEqual(
      kept.rows.map(row => row.dedupe_key),
      ['old-pending-1', 'old-pending-2']
    );

    const second = await runRetention({
      pool,
      schema: SCHEMA,
      dryRun: false,
      includePending: true,
      batchSize: 1,
    });
    assert.equal(second.deleted.outbox_pending, 2);
    assert.equal(second.skippedPending, 0);
    assert.equal(second.batches.outbox_pending, 2);
    const remaining = await pool.query('SELECT dedupe_key FROM outbox_events ORDER BY dedupe_key');
    assert.deepEqual(
      remaining.rows.map(row => row.dedupe_key),
      ['new-dead-1', 'new-pending-1', 'new-published-1']
    );
  });

  await t.test('archives the exact rows before deleting them', async () => {
    await resetFixtures();
    const dir = tempDir();

    const expected = {
      audit_log: await selectedRows(
        "SELECT * FROM audit_log WHERE occurred_at < NOW() - INTERVAL '90 days'",
        'action'
      ),
      outbox_published: await selectedRows(
        `SELECT * FROM outbox_events
          WHERE published_at IS NOT NULL AND dead_at IS NULL
            AND published_at < NOW() - INTERVAL '7 days'`,
        'dedupe_key'
      ),
      outbox_dead: await selectedRows(
        "SELECT * FROM outbox_events WHERE dead_at IS NOT NULL AND dead_at < NOW() - INTERVAL '30 days'",
        'dedupe_key'
      ),
      outbox_pending: await selectedRows(
        `SELECT * FROM outbox_events
          WHERE published_at IS NULL AND dead_at IS NULL
            AND created_at < NOW() - INTERVAL '30 days'`,
        'dedupe_key'
      ),
      inbox_events: await selectedRows(
        "SELECT * FROM inbox_events WHERE received_at < NOW() - INTERVAL '30 days'",
        'event_id'
      ),
    };

    const summary = await runRetention({
      pool,
      schema: SCHEMA,
      dryRun: false,
      includePending: true,
      archiveDir: dir,
      batchSize: 2,
    });

    assert.equal(summary.archived.rows, 10);
    assert.equal(summary.archived.files.length, 5);
    assert.deepEqual(summary.deleted, {
      audit_log: 3,
      outbox_published: 2,
      outbox_dead: 1,
      outbox_pending: 2,
      inbox_events: 2,
    });
    assert.deepEqual(await counts(), { audit_log: 2, outbox_events: 3, inbox_events: 1 });

    const archived = {};
    for (const file of summary.archived.files) {
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      const key = RETENTION_KEYS.find(candidate => path.basename(file).startsWith(`${candidate}-`));
      assert.ok(key, `unexpected archive file ${file}`);
      archived[key] = fs
        .readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .map(JSON.parse)
        .sort((left, right) => {
          const field =
            key === 'audit_log' ? 'action' : key === 'inbox_events' ? 'event_id' : 'dedupe_key';
          return String(left[field]).localeCompare(String(right[field]));
        });
    }

    for (const key of RETENTION_KEYS) {
      assert.deepEqual(archived[key], expected[key], `archive mismatch for ${key}`);
    }
  });

  await t.test('aborts before deleting when the archive cannot be created', async () => {
    await resetFixtures();
    const before = await counts();
    const blocker = path.join(os.tmpdir(), `retention-blocker-${process.pid}-${Date.now()}`);
    fs.writeFileSync(blocker, 'not a directory');
    try {
      await assert.rejects(
        runRetention({
          pool,
          schema: SCHEMA,
          dryRun: false,
          includePending: true,
          archiveDir: blocker,
        }),
        /EEXIST|ENOTDIR|not a directory/i
      );
      assert.deepEqual(await counts(), before);
    } finally {
      fs.rmSync(blocker, { force: true });
    }
  });

  await t.test('a second apply is idempotent and leaves new rows alone', async () => {
    await resetFixtures();
    const dir = tempDir();
    const options = {
      pool,
      schema: SCHEMA,
      dryRun: false,
      includePending: true,
      archiveDir: dir,
      batchSize: 3,
    };

    const first = await runRetention(options);
    assert.ok(first.deleted.audit_log > 0);
    const filesAfterFirst = fs.readdirSync(dir).sort();

    const second = await runRetention(options);
    assert.deepEqual(second.deleted, ALL_ZERO);
    assert.deepEqual(second.batches, ALL_ZERO);
    assert.equal(second.archived.rows, 0);
    assert.deepEqual(fs.readdirSync(dir).sort(), filesAfterFirst);
    assert.deepEqual(await counts(), { audit_log: 2, outbox_events: 3, inbox_events: 1 });
  });

  await t.test('caps each class at maxBatches and reports truncation', async () => {
    await resetFixtures();

    const summary = await runRetention({
      pool,
      schema: SCHEMA,
      dryRun: false,
      batchSize: 2,
      maxBatches: 1,
    });

    assert.equal(summary.batches.audit_log, 1);
    assert.equal(summary.deleted.audit_log, 2);
    assert.equal(summary.truncated, true);
    const remaining = await pool.query(
      "SELECT action FROM audit_log WHERE action LIKE 'old-audit-%' ORDER BY action"
    );
    assert.deepEqual(
      remaining.rows.map(row => row.action),
      ['old-audit-3']
    );
  });

  await t.test('refuses to run while another session holds the advisory lock', async () => {
    await resetFixtures();
    const holder = new Client({ connectionString });
    await holder.connect();
    try {
      await holder.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_KEY]);
      await assert.rejects(
        runRetention({ pool, schema: SCHEMA, dryRun: true }),
        error => error.code === 'RETENTION_LOCKED'
      );
    } finally {
      await holder.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]).catch(() => {});
      await holder.end();
    }

    const summary = await runRetention({ pool, schema: SCHEMA, dryRun: true });
    assert.equal(summary.dryRun, true);
  });
});
