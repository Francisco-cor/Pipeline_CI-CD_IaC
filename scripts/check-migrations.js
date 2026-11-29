#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Static checks for migrations/sql. Catches the mistakes the runner cannot see
// before opening a transaction: ordering, transaction wrappers, unsafe DDL and
// concurrent index builds without the no-transaction marker.
//
// Usage: node scripts/check-migrations.js [sql-dir]
'use strict';

/* eslint-disable no-console -- CLI diagnostics go to stdout/stderr */

const fs = require('fs');
const path = require('path');

const DEFAULT_DIR = path.join(__dirname, '..', 'migrations', 'sql');
const DESTRUCTIVE_MARKER = '-- lint:allow-destructive';
const NO_TRANSACTION_MARKER = '-- migrate:no-transaction';
const FILE_PATTERN = /^(\d{3})_[a-z0-9_]+\.sql$/;

/**
 * Splits a SQL file into statements while ignoring comments, string literals
 * and dollar-quoted bodies. Returns { statements, unterminated }.
 */
function splitStatements(source) {
  const statements = [];
  let buffer = '';
  let line = 1;
  let startLine = 1;
  let i = 0;

  function push() {
    const trimmed = buffer.trim();
    if (trimmed) statements.push({ sql: trimmed, line: startLine });
    buffer = '';
    startLine = line;
  }

  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];

    if (char === '-' && next === '-') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }

    if (char === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') {
          line += 1;
          buffer += '\n';
        }
        i += 1;
      }
      i += 2;
      continue;
    }

    if (char === "'" || char === '"') {
      const quote = char;
      buffer += char;
      i += 1;
      while (i < source.length) {
        const quoted = source[i];
        buffer += quoted;
        if (quoted === '\n') line += 1;
        if (quoted === quote) {
          if (source[i + 1] === quote) {
            buffer += source[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    if (char === '$') {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(source.slice(i));
      if (tag) {
        i += tag[0].length;
        while (i < source.length && !source.startsWith(tag[0], i)) {
          if (source[i] === '\n') line += 1;
          i += 1;
        }
        i += tag[0].length;
        buffer += ' /* dollar-quoted body */ ';
        continue;
      }
    }

    if (char === ';') {
      push();
      i += 1;
      continue;
    }

    if (!buffer.trim() && !/\s/.test(char)) startLine = line;
    if (char === '\n') line += 1;
    buffer += char;
    i += 1;
  }

  const unterminated = buffer.trim() !== '';
  if (unterminated) statements.push({ sql: buffer.trim(), line: startLine });
  return { statements, unterminated };
}

function header(source) {
  return source.split('\n').slice(0, 20).join('\n');
}

function normalize(statement) {
  return statement.replace(/\s+/g, ' ').trim().toLowerCase();
}

function lintFile(fileName, source) {
  const errors = [];
  const warnings = [];
  const report = (message, statement) => {
    const where = statement ? `:${statement.line}` : '';
    errors.push(`${fileName}${where}: ${message}`);
  };

  if (!source.endsWith('\n')) errors.push(`${fileName}: file must end with a newline`);

  const { statements, unterminated } = splitStatements(source);
  if (unterminated) errors.push(`${fileName}: last statement does not end with ';'`);
  if (statements.length === 0) errors.push(`${fileName}: file contains no statements`);

  const top = header(source);
  const allowDestructive = top.includes(DESTRUCTIVE_MARKER);
  const noTransaction = top.includes(NO_TRANSACTION_MARKER);
  let concurrentIndexes = 0;

  for (const statement of statements) {
    const sql = normalize(statement.sql);

    if (/^(begin|commit|rollback|start transaction)$/.test(sql)) {
      report('transaction control belongs to migrations/run.js, not the file', statement);
      continue;
    }

    const destructive =
      /^drop\s+(table|schema|database)\b/.test(sql) ||
      /^truncate\b/.test(sql) ||
      /^delete\s+from\b/.test(sql) ||
      /^alter\s+table\s+\S+\s+drop\s+column\b/.test(sql);
    if (destructive && !allowDestructive) {
      report(`destructive statement requires ${DESTRUCTIVE_MARKER} in the header`, statement);
    }

    if (/^create\s+table\b/.test(sql) && !/^create\s+table\s+if\s+not\s+exists\b/.test(sql)) {
      report('CREATE TABLE must use IF NOT EXISTS', statement);
    }

    if (/^create\s+(unique\s+)?index\b/.test(sql)) {
      if (/\bconcurrently\b/.test(sql)) {
        concurrentIndexes += 1;
        if (!noTransaction) {
          report(`CREATE INDEX CONCURRENTLY requires ${NO_TRANSACTION_MARKER}`, statement);
        }
      }
      if (
        !/^create\s+(unique\s+)?index\s+concurrently\s+if\s+not\s+exists\b/.test(sql) &&
        !/^create\s+(unique\s+)?index\s+if\s+not\s+exists\b/.test(sql)
      ) {
        report('CREATE INDEX must use IF NOT EXISTS', statement);
      }
    }

    if (
      /^create\s+extension\b/.test(sql) &&
      !/^create\s+extension\s+if\s+not\s+exists\b/.test(sql)
    ) {
      report('CREATE EXTENSION must use IF NOT EXISTS', statement);
    }

    if (/^alter\s+table\b.*\badd\s+column\b/.test(sql)) {
      if (!/\badd\s+column\s+if\s+not\s+exists\b/.test(sql)) {
        report('ADD COLUMN should use IF NOT EXISTS', statement);
      }
      if (/\bnot\s+null\b/.test(sql) && !/\bdefault\b/.test(sql) && !/\bgenerated\b/.test(sql)) {
        report('ADD COLUMN NOT NULL needs a DEFAULT on a non-empty table', statement);
      }
    }

    if (/^alter\s+table\b.*\balter\s+column\b.*\bset\s+not\s+null\b/.test(sql)) {
      warnings.push(`${fileName}:${statement.line}: SET NOT NULL scans the table`);
    }

    if (
      /^(vacuum|create\s+database|drop\s+database|alter\s+system)\b/.test(sql) &&
      !noTransaction
    ) {
      report(
        `statement cannot run inside a transaction; requires ${NO_TRANSACTION_MARKER}`,
        statement
      );
    }
  }

  if (noTransaction && concurrentIndexes === 0) {
    errors.push(`${fileName}: ${NO_TRANSACTION_MARKER} is only for CONCURRENTLY operations`);
  }

  return { errors, warnings };
}

function lintDirectory(directory = DEFAULT_DIR) {
  const errors = [];
  const warnings = [];
  const files = fs
    .readdirSync(directory)
    .filter(name => name.endsWith('.sql'))
    .sort();

  files.forEach((fileName, index) => {
    const match = FILE_PATTERN.exec(fileName);
    if (!match) {
      errors.push(`${fileName}: name must match NNN_snake_case.sql`);
      return;
    }
    const version = Number(match[1]);
    if (version !== index + 1) {
      errors.push(`${fileName}: expected version ${String(index + 1).padStart(3, '0')}`);
    }
    const source = fs.readFileSync(path.join(directory, fileName), 'utf8');
    const result = lintFile(fileName, source);
    errors.push(...result.errors);
    warnings.push(...result.warnings);
  });

  return { files: files.length, errors, warnings };
}

if (require.main === module) {
  const directory = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_DIR;
  let result;
  try {
    result = lintDirectory(directory);
  } catch (err) {
    console.error(`check-migrations: ${err.message}`);
    process.exit(2);
  }

  for (const warning of result.warnings) console.warn(`warning: ${warning}`);
  for (const error of result.errors) console.error(`error: ${error}`);

  if (result.errors.length > 0) {
    console.error(`check-migrations: ${result.errors.length} error(s) in ${result.files} file(s)`);
    process.exit(1);
  }
  console.log(
    `check-migrations: ok — ${result.files} file(s), ${result.warnings.length} warning(s)`
  );
}

module.exports = { lintFile, lintDirectory, splitStatements, DEFAULT_DIR };
