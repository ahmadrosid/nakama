#!/usr/bin/env bash
# Start, stop or show the verify-bs dev app for one worktree.
#
# The app runs on a snapshot of ~/.nakama, never on the live folder:
#   - SQLite files are copied with the online backup API, so a running app
#     cannot give a torn copy.
#   - Channel and automation workers are set to "off" in the snapshot, and the
#     API gets its own PM2_HOME, so it cannot restart or stop the live workers.
#   - Automation runs that were `running` are settled in the snapshot, so the
#     API does not run them a second time with real credentials.
#   - The web app is served on verify.localhost, not localhost. A browser keeps
#     cookies per host, not per port, so a sign-in here never replaces the
#     session cookie of the live app on localhost:3003.
#   - Sign-ins made in a snapshot are kept in $ROOT/sessions.sqlite when it
#     stops, and put back into the next snapshot, so one sign-in lasts until it
#     expires.
#
# Usage: verify-env.sh start|stop|status [worktree]
set -euo pipefail
umask 077

SOURCE="${NAKAMA_VERIFY_SOURCE:-$HOME/.nakama}"
ROOT="${XDG_CACHE_HOME:-$HOME/.cache}/nakama-verify"
MARKER=".nakama-verify-snapshot"
WEB_HOST="verify.localhost"
KEPT_SESSIONS="$ROOT/sessions.sqlite"
WEB_PORT_FROM=3010
API_PORT_FROM=4311
READY_SECONDS=90

die() {
  echo "verify-env: $*" >&2
  exit 1
}

command="${1:-}"
worktree="$(cd "${2:-.}" && git rev-parse --show-toplevel 2>/dev/null)" ||
  die "not in a git worktree"
id="$(printf '%s' "$worktree" | shasum | cut -c1-10)"
state="$ROOT/$id"
data="$state/data"

alive() {
  [[ -n "${1:-}" ]] && kill -0 "$1" 2>/dev/null
}

port_free() {
  [[ -z "$(lsof -nP -iTCP:"$1" -sTCP:LISTEN 2>/dev/null)" ]] &&
    ! nc -z 127.0.0.1 "$1" 2>/dev/null
}

pick_port() {
  local port="$1"
  local last=$((port + 50))

  while ((port < last)); do
    if port_free "$port"; then
      echo "$port"
      return
    fi
    port=$((port + 1))
  done

  die "no free port from $1 to $last"
}

# Deletes one snapshot folder. It refuses every path that this script did not
# make, so a wrong variable can never remove ~/.nakama.
remove_state() {
  [[ -e "$state" ]] || return 0
  [[ "$state" == "$ROOT"/?* && ! -L "$state" && -f "$state/$MARKER" ]] ||
    die "refusing to delete $state: not a verify-bs snapshot"
  rm -rf -- "$state"
}

# Stops a process group this script started. `expect` must be in the command
# line, so a reused pid of another program is left alone.
stop_group() {
  local pid="$1" expect="$2"

  alive "$pid" || return 0
  [[ "$(ps -o command= -p "$pid" 2>/dev/null)" == *"$expect"* ]] || return 0
  kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true

  for _ in $(seq 1 50); do
    alive "$pid" || return 0
    sleep 0.2
  done

  kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
}

descendants() {
  local child

  for child in $(pgrep -P "$1" 2>/dev/null); do
    descendants "$child"
    echo "$child"
  done
}

# The API starts a PM2 daemon in its own PM2_HOME. Stop it and its workers.
stop_private_pm2() {
  local pid_file="$state/pm2/pm2.pid" pid pids

  [[ -f "$pid_file" ]] || return 0
  pid="$(cat "$pid_file")"
  alive "$pid" || return 0
  # A reused pid must not end another program, least of all the live daemon.
  [[ "$(ps -o command= -p "$pid" 2>/dev/null)" == *pm2* ]] || return 0
  [[ "$pid" != "$(cat "$HOME/.pm2/pm2.pid" 2>/dev/null)" ]] || return 0
  pids="$(descendants "$pid") $pid"
  # shellcheck disable=SC2086
  kill -TERM $pids 2>/dev/null || true
  sleep 1
  # shellcheck disable=SC2086
  kill -KILL $pids 2>/dev/null || true
}

load_state() {
  API_PID="" WEB_PID="" API_PORT="" WEB_PORT="" TAKEN_AT=""
  # Written by this script only; holds no secret.
  # shellcheck disable=SC1091
  [[ -f "$state/env" ]] && . "$state/env"
  return 0
}

print_state() {
  cat <<EOF
web=http://$WEB_HOST:$WEB_PORT
api=http://127.0.0.1:$API_PORT
data=$data
snapshot_of=$SOURCE
snapshot_taken_at=$TAKEN_AT
logs=$state/api.log $state/web.log
EOF
}

stop_all() {
  load_state
  stop_group "$WEB_PID" "vite"
  stop_group "$API_PID" "apps/server/src/index.ts"
  stop_private_pm2
}

snapshot() {
  local file target link key

  [[ -d "$SOURCE" ]] || die "$SOURCE does not exist"
  mkdir -p "$data"

  rsync -a \
    --exclude '/pm2/' \
    --exclude '/server.log' \
    --exclude '/runtime/server-url.txt' \
    --exclude '*.sqlite' --exclude '*.sqlite-wal' --exclude '*.sqlite-shm' \
    --exclude '*.db' --exclude '*.db-wal' --exclude '*.db-shm' \
    --exclude '*.tmp' \
    "$SOURCE/" "$data/"

  # A link that leaves the snapshot would let a write reach live data.
  while IFS= read -r link; do
    target="$(readlink "$link")"
    if [[ "$target" == /* || "$target" == *..* ]]; then
      rm -f -- "$link"
      echo "verify-env: dropped link ${link#"$data"/} -> $target" >&2
    fi
  done < <(find "$data" -type l)

  while IFS= read -r file; do
    target="$data/${file#"$SOURCE"/}"
    mkdir -p "$(dirname "$target")"
    # Read-only keeps this script from writing in the live folder. A WAL
    # database that no process has open cannot be opened read-only, and then
    # it is safe to read it as an immutable file.
    sqlite3 -readonly "$file" ".timeout 5000" ".backup '$target'" 2>/dev/null ||
      sqlite3 "file:$file?immutable=1" ".backup '$target'" ||
      die "could not copy ${file#"$SOURCE"/}"
  done < <(find "$SOURCE" -path "$SOURCE/pm2" -prune -o -type f \
    \( -name '*.sqlite' -o -name '*.db' \) ! -name 'worker-lock.sqlite' -print)

  # Workers off: the live workers keep the channel logins and the schedule.
  mkdir -p "$data/runtime"
  printf '%s\n' '{"automation":false,"discord":false,"slack":false,"teams":false,"telegram":false,"whatsapp":false}' \
    >"$data/runtime/worker-desired-state.json"
  while IFS= read -r file; do
    printf 'false' >"$file"
  done < <(find "$data/orgs" -path '*/channels/*' -name desired.json 2>/dev/null)

  file="$data/data/sqlite/nakama.sqlite"
  if [[ -f "$file" ]] && [[ -n "$(sqlite3 "$file" \
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='automation_runs'")" ]]; then
    sqlite3 "$file" "UPDATE automation_runs
      SET status = 'failed', completed_at = datetime('now'),
          error = 'Stopped in the verify-bs snapshot', input = NULL
      WHERE status = 'running'" ||
      die "could not settle automation runs in the snapshot"
  fi

  restore_sessions "$file"
  cp "$data/config.ini" "$state/config.ini.at-start" 2>/dev/null || true
}

has_sessions_table() {
  [[ -f "$1" ]] && [[ -n "$(sqlite3 "$1" \
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='browser_sessions'")" ]]
}

# Puts the sign-ins kept from earlier snapshots into this one. Only live
# sessions of users that still exist go in; the ids the snapshot had at start
# are saved, so `stop` keeps only the sign-ins made in a snapshot.
restore_sessions() {
  local db="$1"

  has_sessions_table "$db" || return 0
  sqlite3 "$state/sessions-at-start.sqlite" \
    "ATTACH '$db' AS snap; CREATE TABLE ids AS SELECT id FROM snap.browser_sessions"
  has_sessions_table "$KEPT_SESSIONS" || return 0
  sqlite3 "$db" "ATTACH '$KEPT_SESSIONS' AS kept;
    INSERT OR IGNORE INTO browser_sessions
      SELECT k.* FROM kept.browser_sessions k
      WHERE k.revoked_at IS NULL
        AND k.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        AND k.user_id IN (SELECT id FROM users);" ||
    echo "verify-env: could not restore kept sign-ins; sign in again" >&2
}

# Saves the sign-ins made in this snapshot, so the next one has them. A session
# the snapshot had at start came from the live data and is not kept.
keep_sessions() {
  local db="$data/data/sqlite/nakama.sqlite" ids="$state/sessions-at-start.sqlite"

  has_sessions_table "$db" && [[ -f "$ids" ]] || return 0
  sqlite3 "$KEPT_SESSIONS" "ATTACH '$db' AS snap; ATTACH '$ids' AS start;
    CREATE TABLE IF NOT EXISTS browser_sessions AS
      SELECT * FROM snap.browser_sessions WHERE 0;
    DELETE FROM browser_sessions
      WHERE id IN (SELECT id FROM snap.browser_sessions)
        OR revoked_at IS NOT NULL
        OR expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now');
    INSERT INTO browser_sessions
      SELECT * FROM snap.browser_sessions
      WHERE id NOT IN (SELECT id FROM start.ids)
        AND revoked_at IS NULL;" ||
    echo "verify-env: could not keep the sign-ins of this snapshot" >&2
}

read_secrets_key() {
  local path="${XDG_CONFIG_HOME:-$HOME/.config}/nakama/dev-secrets.env" key

  [[ -f "$path" ]] || die "$path is missing; start your own dev server once to create it"
  key="$(sed -n 's/^NAKAMA_SECRETS_KEY=//p' "$path" | head -n 1)"
  [[ -n "$key" ]] || die "$path has no NAKAMA_SECRETS_KEY line"
  printf '%s' "$key"
}

wait_until() {
  local pid="$1" log="$2"
  shift 2

  for _ in $(seq 1 $((READY_SECONDS * 2))); do
    if "$@"; then
      return 0
    fi
    alive "$pid" || break
    sleep 0.5
  done

  echo "verify-env: did not become ready. Last lines of $log:" >&2
  tail -n 30 "$log" >&2 || true
  return 1
}

api_ready() {
  grep -q "Nakama server listening on http://127.0.0.1:$API_PORT" "$state/api.log" 2>/dev/null
}

web_ready() {
  [[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "http://localhost:$WEB_PORT/")" == 200 ]]
}

start() {
  local key

  [[ -f "$worktree/apps/server/src/index.ts" ]] || die "$worktree is not a nakama checkout"
  [[ "$(cd "$SOURCE" 2>/dev/null && pwd -P)" != "$(cd "$ROOT" 2>/dev/null && pwd -P)"* || ! -d "$ROOT" ]] ||
    die "the source cannot be a snapshot"

  load_state
  if alive "$API_PID" && alive "$WEB_PID"; then
    print_state
    return
  fi

  stop_all
  remove_state
  key="$(read_secrets_key)"
  mkdir -p "$state"
  touch "$state/$MARKER"
  # A start that fails leaves no server and no copy of the data.
  trap 'stop_all; remove_state' EXIT
  snapshot
  TAKEN_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  API_PORT="$(pick_port "$API_PORT_FROM")"
  WEB_PORT="$(pick_port "$WEB_PORT_FROM")"

  # Job control gives each server its own process group, so `stop` can end the
  # whole tree and the servers outlive this script.
  set -m
  (
    cd "$worktree"
    # These would point the API at live data, the live server or live backups.
    unset DATABASE_URL NAKAMA_SERVER_URL NAKAMA_BACKUP_DIR NAKAMA_DESKTOP
    export NAKAMA_CONFIG_DIR="$data" NAKAMA_HOST=127.0.0.1 NAKAMA_PORT="$API_PORT"
    export PM2_HOME="$state/pm2" NAKAMA_SECRETS_KEY="$key"
    exec nohup bun run apps/server/src/index.ts
  ) >"$state/api.log" 2>&1 </dev/null &
  API_PID=$!
  (
    cd "$worktree/apps/web"
    export NAKAMA_CONFIG_DIR="$data" NAKAMA_SERVER_URL="http://127.0.0.1:$API_PORT"
    exec nohup bun x vite --port "$WEB_PORT" --strictPort
  ) >"$state/web.log" 2>&1 </dev/null &
  WEB_PID=$!
  set +m

  cat >"$state/env" <<EOF
API_PID=$API_PID
WEB_PID=$WEB_PID
API_PORT=$API_PORT
WEB_PORT=$WEB_PORT
TAKEN_AT=$TAKEN_AT
EOF

  if ! wait_until "$API_PID" "$state/api.log" api_ready ||
    ! wait_until "$WEB_PID" "$state/web.log" web_ready; then
    die "start failed; servers stopped and snapshot removed"
  fi

  trap - EXIT
  print_state
}

# A provider login that refreshed in the snapshot may have made the token in
# the live config.ini stale. Name the keys; never print a value.
warn_changed_tokens() {
  local changed

  [[ -f "$state/config.ini.at-start" && -f "$data/config.ini" ]] || return 0
  # diff exits 1 when the files differ; with pipefail that would end `stop`
  # before it removes the snapshot.
  changed="$({ diff "$state/config.ini.at-start" "$data/config.ini" 2>/dev/null || true; } |
    sed -n 's/^> \([A-Za-z0-9_]*token[A-Za-z0-9_]*\)=.*/\1/p' | sort -u | tr '\n' ' ')"
  [[ -z "$changed" ]] ||
    echo "warning: these logins refreshed in the snapshot, the live app may ask you to sign in again: $changed"
}

case "$command" in
  start)
    start
    ;;
  stop)
    stop_all
    keep_sessions
    warn_changed_tokens
    remove_state
    echo "stopped; snapshot removed"
    ;;
  status)
    load_state
    [[ -n "$API_PORT" ]] || die "no verify app for $worktree"
    print_state
    alive "$API_PID" && echo "api_running=yes" || echo "api_running=no"
    alive "$WEB_PID" && echo "web_running=yes" || echo "web_running=no"
    ;;
  *)
    die "usage: verify-env.sh start|stop|status [worktree]"
    ;;
esac
