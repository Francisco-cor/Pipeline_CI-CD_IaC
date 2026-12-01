'use strict';

// SPDX-License-Identifier: MIT
// Audit log for state-changing requests.
//
// The middleware is best-effort: a failed INSERT is logged as a warning and
// never changes the response the client already received. The request itself
// must not fail because the audit table is temporarily unavailable.
//
// The row is written on `finish` or, for aborted connections, on `close`.
// Both listeners share a guard so a normal response writes exactly one row.
// By then `req.auth` and `req.id` are already populated by the
// authentication/request-id middlewares.

const { auditEnabled } = require('./config');

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function deriveResource(pathname) {
  const segments = String(pathname || '')
    .replace(/^\/+/, '')
    .split('/')
    .filter(Boolean)
    .filter(segment => segment !== 'api' && !/^v\d+$/i.test(segment));

  const resource = segments[0] || 'unknown';
  const candidate = segments.length > 1 ? segments[segments.length - 1] : null;
  return { resource, resourceId: candidate };
}

function auditAction(method, resource) {
  return `${String(method).toLowerCase()}:${resource}`;
}

async function insertAuditRow(pool, req, res) {
  const auth = req.auth || {};
  const pathname = req.originalUrl || req.path || '';
  const derived = deriveResource(pathname.split('?')[0]);
  // Handlers that create a resource know the id before the path does; prefer
  // the explicit id over the derived path segment (route params still win).
  const explicitResourceId = res.locals && res.locals.auditResourceId;
  const resourceId =
    explicitResourceId !== undefined && explicitResourceId !== null
      ? String(explicitResourceId)
      : derived.resourceId;
  const id = req.params && req.params.id !== undefined ? req.params.id : resourceId;
  const { resource } = derived;

  await pool.query(
    `INSERT INTO audit_log
       (actor_sub, actor_role, tenant_id, action, resource, resource_id, status, request_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      auth.sub || null,
      auth.role || null,
      auth.tenantId || null,
      auditAction(req.method, resource),
      resource,
      id !== null && id !== undefined ? String(id) : null,
      res.statusCode,
      req.id || null,
      JSON.stringify({
        method: req.method,
        path: pathname,
      }),
    ]
  );
}

/**
 * @param {object} opts
 * @param {import('pg').Pool} opts.pool
 * @param {object} [opts.logger] structured logger (defaults to shared logger)
 */
function auditLog(opts = {}) {
  const pool = opts.pool;
  const logger = opts.logger || require('./logger');

  return (req, res, next) => {
    if (!auditEnabled() || !MUTATING_METHODS.has(req.method)) return next();

    let recorded = false;
    const record = () => {
      if (recorded) return;
      recorded = true;
      if (!pool || typeof pool.query !== 'function') return;
      insertAuditRow(pool, req, res).catch(err => {
        logger.warn('audit_write_failed', {
          error: err && err.message,
          method: req.method,
          path: req.originalUrl || req.path,
          requestId: req.id,
        });
      });
    };

    // finish covers normal responses; close also fires when the client
    // aborts before the response completes.
    res.on('finish', record);
    res.on('close', record);

    return next();
  };
}

module.exports = { auditLog, insertAuditRow, deriveResource, auditAction, MUTATING_METHODS };
