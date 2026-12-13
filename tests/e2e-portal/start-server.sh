#!/bin/bash
# LOCAL ONLY. Starts a fresh local Pages dev server (local D1 + R2 simulation, never remote) with state in the
# sibling "-state" folder. Refuses to start when the port is taken. Stop with stop-server.sh (kills only the pid it wrote).
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
STATE="${E2E_STATE:-/Users/gufe/WorkSpaces/.worktrees/cyndi-portal-testplan-state}"
PORT="${E2E_PORT:-8889}"
if lsof -i ":$PORT" >/dev/null 2>&1; then echo "port $PORT is in use; not starting" >&2; exit 1; fi
cd "$ROOT" || exit 1
nohup /Users/gufe/.nvm/versions/node/v20.19.3/bin/wrangler pages dev product-showcase/dist --port "$PORT" --ip 127.0.0.1 --persist-to "$STATE" > "$STATE/server.log" 2>&1 &
echo $! > "$STATE/server.pid"
echo "started pid $(cat "$STATE/server.pid")"
