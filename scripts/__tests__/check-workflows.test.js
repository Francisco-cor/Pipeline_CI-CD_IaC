'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const yaml = require('js-yaml');

const { checkWorkflow, patternCovers } = require('../check-workflows');

const SHA = '0123456789abcdef0123456789abcdef01234567';
const SCRIPT = path.join(__dirname, '..', 'check-workflows.js');

const VALID = `
jobs:
  changes:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    outputs:
      code: \${{ steps.filter.outputs.code }}
      any_service: \${{ steps.filter.outputs.any_service }}
    steps:
      - uses: actions/checkout@${SHA}
      - id: filter
        uses: dorny/paths-filter@${SHA}
        with:
          filters: |
            any_service:
              - 'services/**'
              - 'certs/**'
            code:
              - 'services/**'
              - 'certs/**'
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    needs: changes
    steps:
      - name: unit
        run: echo ok
  ci-required:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    needs: [changes, test]
    if: always()
    steps:
      - name: gate
        run: echo checked
`;

function errorsFrom(source) {
  return checkWorkflow(yaml.load(source));
}

function assertError(errors, pattern) {
  assert.ok(
    errors.some(error => pattern.test(error)),
    `expected an error matching ${pattern}, got: ${JSON.stringify(errors)}`
  );
}

test('accepts a workflow that satisfies every policy', () => {
  assert.deepEqual(errorsFrom(VALID), []);
});

test('requires a positive timeout-minutes on every job', () => {
  const errors = errorsFrom(VALID.replace('    timeout-minutes: 10\n', ''));
  assertError(errors, /job "test" must declare a positive integer timeout-minutes/);
});

test('rejects unknown needs entries', () => {
  const errors = errorsFrom(VALID.replace('needs: changes', 'needs: nope'));
  assertError(errors, /job "test" needs unknown job "nope"/);
});

test('rejects references to undeclared job outputs', () => {
  const source = VALID.replace('run: echo ok', 'run: echo "${{ needs.changes.outputs.missing }}"');
  const errors = errorsFrom(source);
  assertError(errors, /needs\.changes\.outputs\.missing but does not declare that output/);
});

test('rejects step outputs whose step id does not exist', () => {
  const source = VALID.replace('run: echo ok', 'run: echo "${{ steps.nope.outputs.value }}"');
  const errors = errorsFrom(source);
  assertError(errors, /steps\.nope\.outputs\.value but no step declares id "nope"/);
});

test('rejects external actions that are not pinned to a commit SHA', () => {
  const source = VALID.replace(`actions/checkout@${SHA}`, 'actions/checkout@v4');
  const errors = errorsFrom(source);
  assertError(errors, /not pinned to a full 40-hex commit SHA/);
});

test('accepts local action references without a pin', () => {
  const source = VALID.replace(
    '      - name: unit\n        run: echo ok',
    '      - name: unit\n        run: echo ok\n      - uses: ./.github/actions/local'
  );
  assert.deepEqual(errorsFrom(source), []);
});

test('rejects workflow inputs interpolated inside run blocks', () => {
  const input = errorsFrom(VALID.replace('run: echo ok', 'run: echo "${{ inputs.environment }}"'));
  assertError(input, /interpolates a workflow input inside run/);

  const eventInput = errorsFrom(
    VALID.replace('run: echo ok', 'run: echo "${{ github.event.inputs.environment }}"')
  );
  assertError(eventInput, /interpolates a workflow input inside run/);
});

test('requires ci-required to use if: always()', () => {
  const errors = errorsFrom(VALID.replace('if: always()', 'if: success()'));
  assertError(errors, /job "ci-required" must use "if: always\(\)"/);
});

test('requires ci-required to need every other job', () => {
  const errors = errorsFrom(VALID.replace('needs: [changes, test]', 'needs: [changes]'));
  assertError(errors, /job "ci-required" must need every job; missing: test/);
});

test('requires any_service patterns to be covered by code', () => {
  const source = VALID.replace(
    "              - 'certs/**'\n            code:",
    "              - 'certs/**'\n              - 'frontend/**'\n            code:"
  );
  const errors = errorsFrom(source);
  assertError(errors, /any_service pattern "frontend\/\*\*" is not covered by the "code" filter/);
});

test('rejects a missing any_service filter', () => {
  const source = VALID.replace('            any_service:\n', '            other:\n');
  const errors = errorsFrom(source);
  assertError(errors, /paths-filter is missing the "any_service" filter/);
});

test('patternCovers understands literal directory globs', () => {
  assert.equal(patternCovers('certs/**', 'certs/**'), true);
  assert.equal(patternCovers('services/**', 'services/productos/**'), true);
  assert.equal(patternCovers('services/**', 'services'), true);
  assert.equal(patternCovers('**', 'frontend/**'), true);
  assert.equal(patternCovers('services/**', 'packages/shared/**'), false);
  assert.equal(patternCovers('!services/**', 'services/**'), false);
  assert.equal(patternCovers('services/*', 'services/productos/**'), false);
});

test('the CLI accepts the real pipeline', () => {
  const result = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /OK: .*pipeline\.yml satisfies the workflow policy/);
});

test('the CLI exits 1 and prints every error for an invalid workflow', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-policy-'));
  const file = path.join(dir, 'pipeline.yml');
  try {
    fs.writeFileSync(file, VALID.replace(`actions/checkout@${SHA}`, 'actions/checkout@v4'));
    const result = spawnSync(process.execPath, [SCRIPT, file], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Workflow policy check failed/);
    assert.match(result.stderr, /not pinned to a full 40-hex commit SHA/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
