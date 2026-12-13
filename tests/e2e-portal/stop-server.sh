#!/bin/bash
# Stops only the process tree started by start-server.sh (pid file), nothing else.
STATE="${E2E_STATE:-/Users/gufe/WorkSpaces/.worktrees/cyndi-portal-testplan-state}"
PID="$(cat "$STATE/server.pid" 2>/dev/null)"
[ -z "$PID" ] && { echo "no pid file"; exit 0; }
kill_tree() { for c in $(pgrep -P "$1"); do kill_tree "$c"; done; kill "$1" 2>/dev/null; }
kill_tree "$PID"
rm -f "$STATE/server.pid"
echo "stopped $PID"
