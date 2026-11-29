'use strict';

const fs = require('fs');
const path = require('path');

const yaml = require('js-yaml');
const request = require('supertest');

const app = require('../index');

const ROOT = path.join(__dirname, '../../../..');

function resolveRef(spec, ref) {
  if (!ref.startsWith('#/')) throw new Error(`unsupported $ref: ${ref}`);
  return ref
    .slice(2)
    .split('/')
    .map(segment => segment.replace(/~1/g, '/').replace(/~0/g, '~'))
    .reduce((node, segment) => node && node[segment], spec);
}

function matchesType(type, value) {
  switch (type) {
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value);
    case 'array':
      return Array.isArray(value);
    case 'integer':
      return Number.isInteger(value);
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'null':
      return value === null;
    default:
      return typeof value === type;
  }
}

// Minimal JSON-Schema subset: enough for the documented response contracts.
// Keeping it local avoids pulling a validator into the runtime dependency tree.
function validate(spec, schema, value, at = '$', errors = []) {
  if (!schema) return errors;
  if (schema.$ref) return validate(spec, resolveRef(spec, schema.$ref), value, at, errors);

  if (schema.oneOf) {
    const attempts = schema.oneOf.map(candidate => validate(spec, candidate, value, at, []));
    if (!attempts.some(candidateErrors => candidateErrors.length === 0)) {
      errors.push(`${at}: no oneOf variant matched`);
    }
    return errors;
  }

  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some(type => matchesType(type, value))) {
      errors.push(
        `${at}: expected ${types.join('|')}, got ${value === null ? 'null' : typeof value}`
      );
      return errors;
    }
  }

  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${at}: ${JSON.stringify(value)} is not in ${JSON.stringify(schema.enum)}`);
  }

  if (
    matchesType('number', value) &&
    typeof schema.minimum === 'number' &&
    value < schema.minimum
  ) {
    errors.push(`${at}: ${value} < minimum ${schema.minimum}`);
  }

  if (matchesType('object', value)) {
    for (const required of schema.required || []) {
      if (!(required in value)) errors.push(`${at}.${required}: required property is missing`);
    }
    for (const [key, child] of Object.entries(value)) {
      const property = schema.properties && schema.properties[key];
      if (!property) {
        if (schema.additionalProperties === false) errors.push(`${at}.${key}: not allowed`);
        continue;
      }
      validate(spec, property, child, `${at}.${key}`, errors);
    }
  }

  if (matchesType('array', value) && schema.items) {
    value.forEach((item, index) => validate(spec, schema.items, item, `${at}[${index}]`, errors));
  }

  return errors;
}

describe('Contract — OpenAPI (gateway BFF)', () => {
  const previous = { ...process.env };
  const originalFetch = global.fetch;
  let spec;

  beforeAll(() => {
    spec = yaml.load(fs.readFileSync(path.join(ROOT, 'docs/openapi.yaml'), 'utf8'));
    process.env.AUTH_ENABLED = 'false';
  });

  afterAll(() => {
    process.env = previous;
    global.fetch = originalFetch;
  });

  it('documents the public BFF path with the full response matrix', () => {
    const operation = spec.paths['/api/v1/bff/ordenes/{id}'];
    expect(operation).toBeDefined();
    expect(operation.get).toBeDefined();
    for (const status of ['200', '400', '401', '403', '404', '503']) {
      expect(operation.get.responses[status]).toBeDefined();
    }
    expect(spec.paths['/api/v1/bff/ordenes/{id}'].get.security).toBeUndefined();
    expect(spec.security).toEqual([{ bearerAuth: [] }]);
  });

  it('maps the public path to the gateway route at the edge', () => {
    const production = fs.readFileSync(path.join(ROOT, 'nginx/nginx.conf'), 'utf8');
    expect(production).toContain('/api/v1/bff/ordenes/');
    expect(production).toContain('/bff/ordenes/$bffid');

    const local = fs.readFileSync(path.join(ROOT, 'nginx/nginx.local.conf'), 'utf8');
    expect(local).toContain('/api/v1/bff/ordenes/');
    expect(local).toContain('proxy_pass http://gateway/bff/ordenes/');
  });

  it('returns a body that satisfies the documented OrdenBff schema', async () => {
    const orden = { id: 7, producto_id: 3, cantidad: 2, total: '20.00', estado: 'procesada' };
    const producto = { id: 3, nombre: 'Teclado', precio: '10.00', stock: 5 };
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ data: orden }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ data: producto }) });

    const res = await request(app).get('/bff/ordenes/7');
    const schema =
      spec.paths['/api/v1/bff/ordenes/{id}'].get.responses['200'].content['application/json']
        .schema;

    expect(res.status).toBe(200);
    expect(validate(spec, schema, res.body)).toEqual([]);
  });

  it('returns the documented error envelope for 401 and 503', async () => {
    const errorSchema = spec.components.schemas.Error;

    process.env.AUTH_ENABLED = 'true';
    process.env.JWT_SECRET = 'contract-secret';
    try {
      const unauthorized = await request(app).get('/bff/ordenes/7');
      expect(unauthorized.status).toBe(401);
      expect(unauthorized.body.error.code).toBe('UNAUTHORIZED');
      expect(validate(spec, errorSchema, unauthorized.body)).toEqual([]);
    } finally {
      process.env.AUTH_ENABLED = 'false';
      delete process.env.JWT_SECRET;
    }

    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    const unavailable = await request(app).get('/bff/ordenes/7');
    expect(unavailable.status).toBe(503);
    expect(unavailable.body.error.code).toBe('UPSTREAM_UNAVAILABLE');
    expect(validate(spec, errorSchema, unavailable.body)).toEqual([]);
  });
});
