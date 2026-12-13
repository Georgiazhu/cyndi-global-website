#!/bin/bash
# LOCAL ONLY. Rebuilds the scratch local D1 (wrangler --local --persist-to <state>), applies every migration to that local file,
# and seeds two companies. Stops the server it started first. Never touches anything remote.
set -e
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
STATE="${E2E_STATE:-/Users/gufe/WorkSpaces/.worktrees/cyndi-portal-testplan-state}"
NODE=/Users/gufe/.nvm/versions/node/v24.15.0/bin/node
case "$STATE" in *-state) ;; *) echo "refusing state dir $STATE" >&2; exit 1;; esac
bash "$ROOT/tests/e2e-portal/stop-server.sh" || true
rm -rf "$STATE"; mkdir -p "$STATE"
cd "$ROOT"
/Users/gufe/.nvm/versions/node/v20.19.3/bin/wrangler d1 execute cyndi-logistics --local --persist-to "$STATE" --command "select 1" >/dev/null
DB="$(find "$STATE" -name '*.sqlite' ! -name metadata.sqlite | head -1)"
M=migrations
$NODE scripts/apply-local-migrations.mjs "$DB" $M/*.sql > "$STATE/migrate-1.log" 2>&1 || true
# files whose names sort in the wrong order (0027 parts, 0031 parts): apply them in the documented A, B, C, D order
$NODE scripts/apply-local-migrations.mjs "$DB" $M/0027_mockup_options.sql $M/0027_mockup_options_columns.sql $M/0027_mockup_options_finish.sql $M/0027_mockup_options_after_deploy.sql $M/0031_public_link_tables.sql $M/0031_public_link_columns.sql $M/0031_public_link_finish.sql > "$STATE/migrate-2.log" 2>&1
grep -E "BAD|FAILED" "$STATE/migrate-1.log" "$STATE/migrate-2.log" || echo "migrations: no BAD/FAILED line"
$NODE tests/e2e-portal/seed.mjs "$DB" "$STATE/seed.json"
echo "$DB" > "$STATE/db.path"
