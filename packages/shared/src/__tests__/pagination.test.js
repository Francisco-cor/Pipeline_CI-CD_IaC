'use strict';

const { parsePagination, setPaginationHeaders, sortToOrderBy } = require('../pagination');

function fakeRes() {
  const headers = {};
  return {
    headers,
    set(name, value) {
      headers[name] = value;
    },
  };
}

describe('pagination', () => {
  it('caps page and limit and defaults the sort', () => {
    expect(parsePagination({ query: {} })).toEqual({
      page: 1,
      limit: 20,
      offset: 0,
      sort: 'created_at_desc',
    });
    expect(parsePagination({ query: { page: '99999', limit: '999', sort: 'bogus' } })).toEqual({
      page: 10000,
      limit: 100,
      offset: 999900,
      sort: 'created_at_desc',
    });
  });

  it('builds relative RFC5988 links and preserves the sort', () => {
    const res = fakeRes();
    setPaginationHeaders(
      res,
      { baseUrl: '/api/v1/productos', path: '/', query: { sort: 'created_at_asc' } },
      2,
      10,
      35
    );

    expect(res.headers['X-Total-Pages']).toBe('4');
    expect(res.headers.Link).not.toMatch(/https?:\/\//);
    expect(res.headers.Link).toContain(
      '</api/v1/productos?sort=created_at_asc&limit=10&page=1>; rel="first"'
    );
    expect(res.headers.Link).toContain('rel="prev"');
    expect(res.headers.Link).toContain('rel="next"');
    expect(res.headers.Link).toContain('page=4>; rel="last"');
  });

  it('maps sort values to deterministic SQL', () => {
    expect(sortToOrderBy('created_at_asc')).toBe('created_at ASC, id ASC');
    expect(sortToOrderBy('anything')).toBe('created_at DESC, id DESC');
  });
});
