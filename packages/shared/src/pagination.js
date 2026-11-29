'use strict';

// SPDX-License-Identifier: MIT
// Shared pagination — Fase 3.7
// Parse ?page&limit&sort, cap limit 100 and page 10000, return offset/limit + headers.

const MAX_PAGE = 10000;
const MAX_LIMIT = 100;

/**
 * @param {import('express').Request} req
 * @returns {{page:number, limit:number, offset:number, sort:string}}
 */
function parsePagination(req) {
  const parsedPage = parseInt(req.query.page, 10) || 1;
  const page = Math.min(MAX_PAGE, Math.max(1, parsedPage));
  const limit = Math.min(MAX_LIMIT, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const sortParam = req.query.sort;
  const allowed = ['created_at_asc', 'created_at_desc'];
  const sort = allowed.includes(sortParam) ? sortParam : 'created_at_desc';
  const offset = (page - 1) * limit;
  return { page, limit, offset, sort };
}

/**
 * Totales y Link header RFC5988
 */
function setPaginationHeaders(res, req, page, limit, total) {
  const totalPages = Math.max(1, Math.ceil(total / limit));
  res.set('X-Total-Count', String(total));
  res.set('X-Page', String(page));
  res.set('X-Limit', String(limit));
  res.set('X-Total-Pages', String(totalPages));

  // Relative links are valid RFC5988 targets and survive a reverse proxy that
  // rewrites Host/X-Forwarded-Host. req.baseUrl is the router mount
  // (/productos or /api/v1/productos) and req.path is "/" for the list route.
  const path = `${req.baseUrl || ''}${req.path || ''}`.replace(/\/+$/, '') || '/';
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(req.query || {})) {
    if (name === 'page' || value === undefined || value === null) continue;
    if (Array.isArray(value)) value.forEach(item => params.append(name, String(item)));
    else params.append(name, String(value));
  }
  params.set('limit', String(limit));
  const makeUrl = p => {
    const query = new URLSearchParams(params);
    query.set('page', String(p));
    return `${path}?${query.toString()}`;
  };

  const links = [`<${makeUrl(page)}>; rel="self"`];
  if (page > 1) links.push(`<${makeUrl(1)}>; rel="first"`);
  if (page > 1) links.push(`<${makeUrl(page - 1)}>; rel="prev"`);
  if (page < totalPages) links.push(`<${makeUrl(page + 1)}>; rel="next"`);
  if (totalPages > 1) links.push(`<${makeUrl(totalPages)}>; rel="last"`);
  res.set('Link', links.join(', '));
}

// id DESC is the deterministic tiebreaker and matches the pagination indexes.
function sortToOrderBy(sort) {
  return sort === 'created_at_asc' ? 'created_at ASC, id ASC' : 'created_at DESC, id DESC';
}

module.exports = { parsePagination, setPaginationHeaders, sortToOrderBy, MAX_PAGE, MAX_LIMIT };
