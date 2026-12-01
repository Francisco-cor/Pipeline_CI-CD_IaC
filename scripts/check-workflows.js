#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Policy checks for .github/workflows/pipeline.yml.
//
// CI fails closed if the pipeline loses an invariant that makes the required
// check trustworthy:
//   - every job has a timeout and every `needs` entry exists;
//   - `needs.<job>.outputs.<name>` references resolve to declared job outputs,
//     and `steps.<id>.outputs.<name>` references resolve to a step id in the
//     same job (step output names are written at runtime, so only the id can
//     be checked statically);
//   - every external action is pinned to a full 40-hex commit SHA;
//   - workflow inputs are never interpolated into a `run:` shell block;
//   - `ci-required` uses `if: always()` and needs every other pipeline job;
//   - every `any_service` paths-filter pattern is covered by `code`.
//
// The filter coverage check is deliberately literal: `dir/**` covers `dir` and
// any `dir/...` pattern, and `**` covers everything. Brace expansion,
// mid-pattern wildcards and negations are not interpreted, so an unknown
// pattern is reported as uncovered and the check fails closed.
//
// Uses the js-yaml already present in the repository's dependency tree (eslint
// depends on it); no new package is declared. Usage:
// node scripts/check-workflows.js [workflow-path]
'use strict';

/* eslint-disable no-console -- CLI diagnostics go to stdout/stderr */

const fs = require('fs');
const path = require('path');

const yaml = require('js-yaml');

const DEFAULT_WORKFLOW = path.join(__dirname, '..', '.github', 'workflows', 'pipeline.yml');
const SHA_PIN = /^[0-9a-f]{40}$/;
const DOCKER_DIGEST = /@sha256:[0-9a-f]{64}$/;
const INPUT_INTERPOLATION = /\$\{\{\s*(?:github\.event\.inputs|inputs)\b/;
const NEEDS_OUTPUT = /\bneeds\.([A-Za-z0-9_-]+)\.outputs\.([A-Za-z0-9_-]+)\b/g;
const STEP_OUTPUT = /\bsteps\.([A-Za-z0-9_-]+)\.outputs\.([A-Za-z0-9_-]+)\b/g;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function jobsOf(workflow) {
  return isObject(workflow) && isObject(workflow.jobs) ? workflow.jobs : {};
}

function normalizeNeeds(job) {
  if (!isObject(job)) return [];
  if (typeof job.needs === 'string') return [job.needs];
  if (Array.isArray(job.needs)) return job.needs.filter(need => typeof need === 'string');
  return [];
}

function normalizePatterns(value) {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.filter(pattern => typeof pattern === 'string');
  return [];
}

function collectStrings(value, out = []) {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
  } else if (isObject(value)) {
    for (const item of Object.values(value)) collectStrings(item, out);
  }
  return out;
}

function collectUses(workflow) {
  const refs = [];
  for (const [jobId, job] of Object.entries(jobsOf(workflow))) {
    if (!isObject(job)) continue;
    if (typeof job.uses === 'string') refs.push({ where: `jobs.${jobId}`, uses: job.uses });
    const steps = Array.isArray(job.steps) ? job.steps : [];
    steps.forEach((step, index) => {
      if (isObject(step) && typeof step.uses === 'string') {
        refs.push({ where: `jobs.${jobId}.steps[${index}]`, uses: step.uses });
      }
    });
  }
  return refs;
}

function isPinned(uses) {
  if (uses.startsWith('./')) return true;
  if (uses.startsWith('docker://')) return DOCKER_DIGEST.test(uses);
  const at = uses.lastIndexOf('@');
  return at > 0 && SHA_PIN.test(uses.slice(at + 1));
}

function checkJobTimeouts(workflow) {
  const errors = [];
  for (const [jobId, job] of Object.entries(jobsOf(workflow))) {
    const timeout = isObject(job) ? job['timeout-minutes'] : undefined;
    if (!Number.isInteger(timeout) || timeout <= 0) {
      errors.push(`job "${jobId}" must declare a positive integer timeout-minutes`);
    }
  }
  return errors;
}

function checkNeeds(workflow) {
  const jobs = jobsOf(workflow);
  const errors = [];
  for (const [jobId, job] of Object.entries(jobs)) {
    for (const need of normalizeNeeds(job)) {
      if (need === jobId) {
        errors.push(`job "${jobId}" cannot depend on itself`);
      } else if (!Object.prototype.hasOwnProperty.call(jobs, need)) {
        errors.push(`job "${jobId}" needs unknown job "${need}"`);
      }
    }
  }
  return errors;
}

function checkNeedsOutputs(workflow) {
  const jobs = jobsOf(workflow);
  const errors = [];
  const seen = new Set();
  for (const text of collectStrings(workflow)) {
    for (const match of text.matchAll(NEEDS_OUTPUT)) {
      const [, jobId, output] = match;
      const key = `${jobId}.${output}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!Object.prototype.hasOwnProperty.call(jobs, jobId)) continue;
      const outputs =
        isObject(jobs[jobId]) && isObject(jobs[jobId].outputs) ? jobs[jobId].outputs : {};
      if (!Object.prototype.hasOwnProperty.call(outputs, output)) {
        errors.push(
          `job "${jobId}" is referenced as needs.${jobId}.outputs.${output} but does not declare that output`
        );
      }
    }
  }
  return errors;
}

function checkStepOutputs(workflow) {
  const errors = [];
  for (const [jobId, job] of Object.entries(jobsOf(workflow))) {
    if (!isObject(job)) continue;
    const steps = Array.isArray(job.steps) ? job.steps : [];
    const stepIds = new Set(
      steps.filter(step => isObject(step) && typeof step.id === 'string').map(step => step.id)
    );
    const seen = new Set();
    for (const text of collectStrings(job)) {
      for (const match of text.matchAll(STEP_OUTPUT)) {
        const [, stepId, output] = match;
        const key = `${stepId}.${output}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (!stepIds.has(stepId)) {
          errors.push(
            `job "${jobId}" references steps.${stepId}.outputs.${output} but no step declares id "${stepId}"`
          );
        }
      }
    }
  }
  return errors;
}

function checkActionPins(workflow) {
  return collectUses(workflow)
    .filter(({ uses }) => !isPinned(uses))
    .map(
      ({ where, uses }) =>
        `${where} uses "${uses}", which is not pinned to a full 40-hex commit SHA`
    );
}

function checkRunInterpolations(workflow) {
  const errors = [];
  for (const [jobId, job] of Object.entries(jobsOf(workflow))) {
    const steps = isObject(job) && Array.isArray(job.steps) ? job.steps : [];
    steps.forEach((step, index) => {
      if (!isObject(step) || typeof step.run !== 'string') return;
      if (!INPUT_INTERPOLATION.test(step.run)) return;
      const label = typeof step.name === 'string' ? step.name : `steps[${index}]`;
      errors.push(
        `job "${jobId}" step "${label}" interpolates a workflow input inside run; pass it through env instead`
      );
    });
  }
  return errors;
}

function checkCiRequired(workflow) {
  const jobs = jobsOf(workflow);
  const aggregator = jobs['ci-required'];
  if (!isObject(aggregator)) return ['missing job "ci-required"'];

  const errors = [];
  const condition = typeof aggregator.if === 'string' ? aggregator.if.replace(/\s+/g, '') : '';
  if (condition !== 'always()' && condition !== '${{always()}}') {
    errors.push('job "ci-required" must use "if: always()"');
  }

  const needs = new Set(normalizeNeeds(aggregator));
  const expected = Object.keys(jobs).filter(jobId => jobId !== 'ci-required');
  const missing = expected.filter(jobId => !needs.has(jobId));
  if (missing.length > 0) {
    errors.push(`job "ci-required" must need every job; missing: ${missing.join(', ')}`);
  }
  return errors;
}

function patternCovers(codePattern, targetPattern) {
  if (typeof codePattern !== 'string' || typeof targetPattern !== 'string') return false;
  if (codePattern.startsWith('!') || targetPattern.startsWith('!')) return false;
  if (codePattern === '**' || codePattern === targetPattern) return true;
  if (!codePattern.endsWith('/**')) return false;
  const prefix = codePattern.slice(0, -3);
  return targetPattern === prefix || targetPattern.startsWith(`${prefix}/`);
}

function findPathsFilterStep(workflow) {
  for (const [jobId, job] of Object.entries(jobsOf(workflow))) {
    const steps = isObject(job) && Array.isArray(job.steps) ? job.steps : [];
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index];
      if (
        isObject(step) &&
        typeof step.uses === 'string' &&
        step.uses.startsWith('dorny/paths-filter@')
      ) {
        return { jobId, index, step };
      }
    }
  }
  return null;
}

function checkFilterCoverage(workflow) {
  const found = findPathsFilterStep(workflow);
  if (!found) return ['no dorny/paths-filter step found'];
  const withBlock = isObject(found.step.with) ? found.step.with : {};
  if (typeof withBlock.filters !== 'string') {
    return [`paths-filter step in job "${found.jobId}" must define with.filters as a YAML string`];
  }

  let filters;
  try {
    filters = yaml.load(withBlock.filters);
  } catch (error) {
    return [`paths-filter filters in job "${found.jobId}" are not valid YAML: ${error.message}`];
  }
  if (!isObject(filters)) {
    return [`paths-filter filters in job "${found.jobId}" must be a YAML mapping`];
  }

  const errors = [];
  for (const name of ['any_service', 'code']) {
    if (!Object.prototype.hasOwnProperty.call(filters, name)) {
      errors.push(`paths-filter is missing the "${name}" filter`);
    } else if (!Array.isArray(filters[name]) && typeof filters[name] !== 'string') {
      errors.push(`paths-filter "${name}" must be a list of path patterns`);
    }
  }
  if (errors.length > 0) return errors;

  const code = normalizePatterns(filters.code);
  for (const pattern of normalizePatterns(filters.any_service)) {
    if (!code.some(codePattern => patternCovers(codePattern, pattern))) {
      errors.push(`any_service pattern "${pattern}" is not covered by the "code" filter`);
    }
  }
  return errors;
}

function checkWorkflow(workflow) {
  if (!isObject(workflow)) return ['workflow is not a YAML mapping'];
  if (!isObject(workflow.jobs)) return ['workflow has no jobs mapping'];
  return [
    ...checkJobTimeouts(workflow),
    ...checkNeeds(workflow),
    ...checkNeedsOutputs(workflow),
    ...checkStepOutputs(workflow),
    ...checkActionPins(workflow),
    ...checkRunInterpolations(workflow),
    ...checkCiRequired(workflow),
    ...checkFilterCoverage(workflow),
  ];
}

function main(argv = process.argv) {
  const file = argv[2] || DEFAULT_WORKFLOW;
  let workflow;
  try {
    workflow = yaml.load(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    console.error(`ERROR: cannot read or parse ${file}: ${error.message}`);
    return 1;
  }

  const errors = checkWorkflow(workflow);
  if (errors.length > 0) {
    console.error(`Workflow policy check failed (${errors.length} error(s)):`);
    for (const error of errors) console.error(` - ${error}`);
    return 1;
  }

  console.log(`OK: ${file} satisfies the workflow policy.`);
  return 0;
}

if (require.main === module) {
  process.exitCode = main();
}

module.exports = {
  checkActionPins,
  checkCiRequired,
  checkFilterCoverage,
  checkJobTimeouts,
  checkNeeds,
  checkNeedsOutputs,
  checkRunInterpolations,
  checkStepOutputs,
  checkWorkflow,
  collectUses,
  isPinned,
  normalizeNeeds,
  patternCovers,
};
