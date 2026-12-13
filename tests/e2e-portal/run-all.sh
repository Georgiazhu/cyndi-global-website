#!/bin/bash
# LOCAL ONLY. Fresh state, fresh server on 8889, all scenario files in order (single run, no watch), server stopped afterwards.
# usage: run-all.sh [file pattern]   e.g. run-all.sh '0[1-3]*.test.mjs'
HERE="$(cd "$(dirname "$0")" && pwd)"
STATE="${E2E_STATE:-/Users/gufe/WorkSpaces/.worktrees/cyndi-portal-testplan-state}"
NODE=/Users/gufe/.nvm/versions/node/v24.15.0/bin/node
bash "$HERE/reset-state.sh" || exit 1
bash "$HERE/start-server.sh" || exit 1
for i in $(seq 1 40); do curl -s -o /dev/null http://127.0.0.1:8889/api/me && break; sleep 1; done
cd "$HERE"
$NODE --test --test-concurrency=1 ${1:-*.test.mjs} > "$STATE/test-output.txt" 2>&1
echo "node exit: $?"
bash "$HERE/stop-server.sh"
