'use strict';

// Runs after the test framework is installed (Jest setupFilesAfterEnv). Every
// test file starts from a freshly migrated schema.

const { prepareSchema } = require('./schema');

beforeAll(async () => {
  await prepareSchema();
}, 120000);
