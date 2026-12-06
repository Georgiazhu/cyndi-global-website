#!/usr/bin/env node
// LOCAL ONLY: applies migration files to a local SQLite file (a copy of the local D1 state, or a scratch database) the way the
// owner pastes them into D1 Studio, and prints the verification rows of every file. Never point it at anything but a local file.
//   ~/.nvm/versions/node/v24.15.0/bin/node scripts/apply-local-migrations.mjs <sqlite-file> <migration file> [...]
// Files whose name contains "_columns" are run one statement at a time ("duplicate column name" = skipped); every other file is
// run whole. A file named "*_copy.sql" that fails with "no such column" after part C is reported as expected and changes nothing.
// Exit code 1 when a statement fails or a verification row has found <> expected.
import { readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const [file, ...migrations] = process.argv.slice(2);
if (!file || !migrations.length) {
  console.error('usage: apply-local-migrations.mjs <sqlite-file> <migration file> [...]');
  process.exit(2);
}
const stripComments = (sql) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
const sqlite = new DatabaseSync(resolve(file));
sqlite.exec('PRAGMA foreign_keys = ON');
let failed = false;
for (const m of migrations) {
  const name = basename(m);
  const sql = readFileSync(resolve(m), 'utf8');
  const marker = sql.indexOf('-- VERIFICATION');
  const body = marker >= 0 ? sql.slice(0, marker) : sql;
  console.log(`== ${name}`);
  try {
    if (/_columns\.sql$/.test(name)) {
      for (const stmt of stripComments(body).split(';').map((s) => s.trim()).filter(Boolean)) {
        try { sqlite.exec(stmt); console.log(`   ok: ${stmt.slice(0, 70)}`); } catch (e) {
          if (/duplicate column name/i.test(e.message)) console.log(`   skipped (exists): ${stmt.slice(0, 70)}`);
          else throw e;
        }
      }
    } else {
      sqlite.exec(body);
    }
  } catch (e) {
    if (/_copy\.sql$/.test(name) && /no such column/i.test(e.message)) {
      console.log('   the copy file after part C: "no such column", nothing was written (expected)');
      continue;
    }
    console.error(`   FAILED: ${e.message}`);
    failed = true;
    break;
  }
  if (marker >= 0) {
    const query = stripComments(sql.slice(marker)).split(';').map((s) => s.trim()).filter(Boolean)[0];
    for (const r of sqlite.prepare(query).all()) {
      const ok = r.found === r.expected;
      if (!ok) failed = true;
      console.log(`   ${ok ? 'ok ' : 'BAD'} ${r.check_name}: found ${r.found}, expected ${r.expected}`);
    }
  }
}
sqlite.close();
process.exit(failed ? 1 : 0);
