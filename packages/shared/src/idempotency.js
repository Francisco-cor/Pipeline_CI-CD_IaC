'use strict';

// SPDX-License-Identifier: MIT
// Idempotency-Key middleware for unsafe POST endpoints.
//
// Storage: idempotency_keys(scope, key) unique. The first request claims the
// key as `in_progress`; a duplicate waits briefly for the original response
// and then replays it. Same key + different body -> 409 IDEMPOTENCY_KEY_REUSED.
// 5xx responses release the key so the client can retry.
//
// TTL: rows are safe to delete after IDEMPOTENCY_TTL_HOURS (default 24h).
// This module exposes cleanupIdempotencyKeys(pool, opts) for a scheduled job;
// PostgreSQL cannot schedule it by itself. TTL is intentionally not enforced on
// read so old completed responses remain replayable until the cleanup runs.

const crypto = require('crypto');

const { AppError } = require('./errors');

const KEY_RE = /^[A-Za-z0-9._:-]{1,200}$/;
const DEFAULT_TTL_HOURS = 24;

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(item => stableStringify(item)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function hashBody(body) {
  return crypto
    .createHash('sha256')
    .update(stableStringify(body === undefined ? null : body))
    .digest('hex');
}

function ttlHoursFromEnv(env = process.env) {
  const value = Number(env.IDEMPOTENCY_TTL_HOURS);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_TTL_HOURS;
}

function principalOf(req) {
  const auth = req.auth || {};
  return {
    actorSub: auth.sub === undefined || auth.sub === null ? '' : String(auth.sub),
    tenantId: auth.tenantId === undefined || auth.tenantId === null ? '' : String(auth.tenantId),
  };
}

/**
 * @param {object} opts
 * @param {string} opts.scope - logical endpoint, e.g. "ordenes:create"
 * @param {object} opts.pool - pg Pool
 * @param {number} [opts.waitMs] - max wait for a concurrent in-progress request
 * @returns {Function} express middleware
 */
function idempotency(opts) {
  const scope = opts.scope;
  const pool = opts.pool;
  const waitMs = opts.waitMs ?? 2000;
  const ttlHours = opts.ttlHours ?? ttlHoursFromEnv();
  if (!scope) throw new Error('idempotency requires a scope');
  if (!pool) throw new Error('idempotency requires a pool');

  async function claim(key, requestHash, principal) {
    // The unique index is (scope, COALESCE(actor_sub,''), COALESCE(tenant_id,''), key).
    // A plain ON CONFLICT DO NOTHING handles both a concurrent claim by the same
    // principal and a different principal reusing the same client key.
    const { rows } = await pool.query(
      `INSERT INTO idempotency_keys
         (scope, key, request_hash, status, actor_sub, tenant_id, claimed_at, expires_at)
       VALUES ($1, $2, $3, 'in_progress', $4, $5, NOW(), NOW() + ($6 * INTERVAL '1 hour'))
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [scope, key, requestHash, principal.actorSub, principal.tenantId, ttlHours]
    );
    return rows.length > 0;
  }

  async function takeoverExpired(key, requestHash, principal) {
    const { rows } = await pool.query(
      `UPDATE idempotency_keys
          SET request_hash = $1,
              status = 'in_progress',
              response_status = NULL,
              response_json = NULL,
              claimed_at = NOW(),
              expires_at = NOW() + ($2 * INTERVAL '1 hour'),
              updated_at = NOW()
        WHERE scope = $3 AND key = $4
          AND COALESCE(actor_sub, '') = $5
          AND COALESCE(tenant_id, '') = $6
          AND status = 'in_progress'
          AND (expires_at IS NULL OR expires_at < NOW())
        RETURNING id`,
      [requestHash, ttlHours, scope, key, principal.actorSub, principal.tenantId]
    );
    return rows.length > 0;
  }

  return async function idempotencyMiddleware(req, res, next) {
    const key = req.get('Idempotency-Key');
    if (!key) return next();
    if (!KEY_RE.test(key)) {
      return next(
        new AppError(400, 'VALIDATION_ERROR', 'Idempotency-Key must be 1..200 safe characters')
      );
    }

    const requestHash = hashBody(req.body);
    const principal = principalOf(req);
    let claimed;
    try {
      claimed = await claim(key, requestHash, principal);
    } catch (err) {
      return next(err);
    }

    if (!claimed) {
      const deadline = Date.now() + waitMs;
      for (;;) {
        // eslint-disable-next-line no-await-in-loop
        const { rows } = await pool.query(
          `SELECT request_hash, status, response_status, response_json, expires_at
             FROM idempotency_keys
            WHERE scope = $1 AND key = $2
              AND COALESCE(actor_sub, '') = $3
              AND COALESCE(tenant_id, '') = $4`,
          [scope, key, principal.actorSub, principal.tenantId]
        );
        const row = rows[0];

        if (!row) {
          // The original failed with a non-2xx and released the key, or the
          // row expired between queries; try to claim it again.
          // eslint-disable-next-line no-await-in-loop
          claimed = await claim(key, requestHash, principal);
          if (claimed) break;
          if (Date.now() >= deadline) {
            res.set('Retry-After', '1');
            return next(
              new AppError(
                409,
                'IDEMPOTENCY_IN_PROGRESS',
                'A request with this Idempotency-Key is still in progress'
              )
            );
          }
          // eslint-disable-next-line no-await-in-loop
          await new Promise(resolve => setTimeout(resolve, 100));
          continue;
        }

        if (row.request_hash !== requestHash) {
          return next(
            new AppError(
              409,
              'IDEMPOTENCY_KEY_REUSED',
              'Idempotency-Key was already used with a different request body'
            )
          );
        }

        if (row.status === 'completed') {
          res.set('Idempotent-Replayed', 'true');
          return res.status(row.response_status || 200).json(row.response_json);
        }

        // A crashed or timed-out original leaves an in_progress row. Take it
        // over once its lease expires instead of blocking this key forever.
        const leaseExpired = !row.expires_at || new Date(row.expires_at).getTime() < Date.now();
        // eslint-disable-next-line no-await-in-loop
        if (leaseExpired && (await takeoverExpired(key, requestHash, principal))) break;

        if (Date.now() >= deadline) {
          res.set('Retry-After', '1');
          return next(
            new AppError(
              409,
              'IDEMPOTENCY_IN_PROGRESS',
              'A request with this Idempotency-Key is still in progress'
            )
          );
        }

        // eslint-disable-next-line no-await-in-loop
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }

    let captured = false;

    const persist = (status, body) => {
      const logger = require('./logger');
      // Only successful responses are replayable. A 4xx (for example a
      // transient 409 STOCK_CONFLICT) must be retryable immediately; the old
      // behavior cached it for the whole TTL.
      const query =
        status >= 200 && status < 300
          ? pool.query(
              `UPDATE idempotency_keys
                  SET status = 'completed',
                      response_status = $1,
                      response_json = $2::jsonb,
                      updated_at = NOW()
                WHERE scope = $3 AND key = $4
                  AND COALESCE(actor_sub, '') = $5
                  AND COALESCE(tenant_id, '') = $6`,
              [
                status,
                body === undefined ? null : JSON.stringify(body),
                scope,
                key,
                principal.actorSub,
                principal.tenantId,
              ]
            )
          : pool.query(
              `DELETE FROM idempotency_keys
                WHERE scope = $1 AND key = $2
                  AND COALESCE(actor_sub, '') = $3
                  AND COALESCE(tenant_id, '') = $4`,
              [scope, key, principal.actorSub, principal.tenantId]
            );
      return query.catch(err => {
        logger.warn('idempotency_persist_failed', { scope, error: err.message });
      });
    };

    const originalJson = res.json.bind(res);
    res.json = function jsonWithIdempotency(body) {
      if (captured) return originalJson(body);
      captured = true;
      const status = res.statusCode || 200;
      return persist(status, body).finally(() => originalJson(body));
    };

    // Fallback for handlers that end the response without res.json().
    res.on('finish', () => {
      if (captured) return;
      captured = true;
      persist(res.statusCode || 200, undefined);
    });

    return next();
  };
}

async function cleanupIdempotencyKeys(pool, opts = {}) {
  const ttlHours = opts.ttlHours ?? ttlHoursFromEnv();
  const { rowCount } = await pool.query(
    `DELETE FROM idempotency_keys
      WHERE COALESCE(expires_at, created_at + ($1 * INTERVAL '1 hour')) < NOW()`,
    [ttlHours]
  );
  return rowCount;
}

/**
 * Reap expired idempotency rows on a timer. The interval is intentionally
 * unref'd so it never keeps a process alive during shutdown.
 */
function startIdempotencyCleanup(pool, opts = {}) {
  if (String(process.env.IDEMPOTENCY_CLEANUP_ENABLED || '').toLowerCase() === 'false') return null;
  const intervalMs =
    opts.intervalMs ?? (Number(process.env.IDEMPOTENCY_CLEANUP_INTERVAL_MS) || 60 * 60 * 1000);
  const logger = require('./logger');
  let stopped = false;

  async function run() {
    if (stopped) return 0;
    try {
      return await cleanupIdempotencyKeys(pool);
    } catch (err) {
      logger.warn('idempotency_cleanup_failed', { error: err.message });
      return 0;
    }
  }

  const timer = setInterval(run, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  run();

  return {
    runNow: run,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}

module.exports = {
  idempotency,
  hashBody,
  stableStringify,
  cleanupIdempotencyKeys,
  startIdempotencyCleanup,
  principalOf,
  DEFAULT_TTL_HOURS,
};
