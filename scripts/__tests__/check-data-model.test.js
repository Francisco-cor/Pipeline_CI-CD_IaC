'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { checkSchema, mentions } = require('../check-data-model');

const SCHEMA = {
  tables: ['productos', 'ordenes'],
  columns: [
    { table_name: 'productos', column_name: 'id' },
    { table_name: 'productos', column_name: 'precio' },
    { table_name: 'ordenes', column_name: 'id' },
    { table_name: 'ordenes', column_name: 'total' },
  ],
};

test('mentions requires a whole-word match', () => {
  assert.equal(mentions('the productos table', 'productos'), true);
  assert.equal(mentions('productosx is different', 'productos'), false);
  assert.equal(mentions('`ordenes`,', 'ordenes'), true);
});

test('accepts a document that mentions every table and column', () => {
  const doc = 'productos: id, precio. ordenes: id, total.';
  const result = checkSchema(SCHEMA, doc);
  assert.deepEqual(result.errors, []);
  assert.equal(result.tables, 2);
  assert.equal(result.columns, 4);
});

test('reports undocumented tables and columns', () => {
  const result = checkSchema(SCHEMA, 'productos: id. ordenes: id, total.');

  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /productos\.precio/);
});

test('reports an undocumented table', () => {
  const result = checkSchema(
    {
      tables: ['productos', 'auditoria'],
      columns: [{ table_name: 'productos', column_name: 'id' }],
    },
    'productos: id.'
  );
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /table "auditoria"/);
});
