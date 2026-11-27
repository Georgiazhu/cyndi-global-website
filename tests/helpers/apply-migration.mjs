// Applies the 0019 migration files to a node:sqlite database the way the owner pastes them into D1 Studio:
// A, C and D whole, B one statement at a time (duplicate column = skipped, as the file header says).
import { readFileSync } from 'node:fs';

export const MIGRATIONS = {
  A: '0019_redemption_hardening.sql',
  B: '0019_redemption_hardening_columns.sql',
  C: '0019_redemption_hardening_finish.sql',
  D: '0019b_redemption_hardening_after_deploy.sql',
};

export function readMigration(file) {
  return readFileSync(new URL(`../../migrations/${file}`, import.meta.url), 'utf8');
}

const stripComments = (sql) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

/** Statements before the VERIFICATION marker, split on ';' (only valid for files without triggers). */
export function statementsOf(file) {
  const sql = readMigration(file);
  const marker = sql.indexOf('-- VERIFICATION');
  const body = stripComments(marker >= 0 ? sql.slice(0, marker) : sql);
  return body.split(';').map((s) => s.trim()).filter(Boolean);
}

/** The read-only verification query at the end of a file: rows of { check_name, found, expected }. */
export function verificationRows(sqlite, file) {
  const sql = readMigration(file);
  const marker = sql.indexOf('-- VERIFICATION');
  if (marker < 0) throw new Error(`${file}: no verification query`);
  const query = stripComments(sql.slice(marker)).split(';').map((s) => s.trim()).filter(Boolean)[0];
  return sqlite.prepare(query).all();
}

export function applyWhole(sqlite, file) {
  sqlite.exec(readMigration(file));
}

/** B: run every ALTER separately. Returns [{ sql, error }]; the caller decides what errors are acceptable. */
export function applyOneByOne(sqlite, file) {
  return statementsOf(file).map((sql) => {
    try { sqlite.exec(sql); return { sql, error: null }; } catch (e) { return { sql, error: String(e.message) }; }
  });
}

/** Whole-database snapshot used to prove a replay changes nothing. */
export function snapshot(sqlite) {
  const objects = sqlite.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
  const rows = {};
  for (const o of objects.filter((x) => x.type === 'table')) {
    rows[o.name] = sqlite.prepare(`SELECT * FROM "${o.name}" ORDER BY rowid`).all();
  }
  return JSON.stringify({ objects, rows });
}
