#!/usr/bin/env bash

set -uo pipefail

APP_ROOT="${VIBEHOST_APP_ROOT:-/home/container}"
GIT_REMOTE="${VIBEHOST_GIT_REMOTE:-origin}"
GIT_BRANCH="${VIBEHOST_GIT_BRANCH:-bot-production}"
POLL_SECONDS="${VIBEHOST_UPDATE_INTERVAL_SECONDS:-60}"
RESTART_DELAY_SECONDS="${VIBEHOST_RESTART_DELAY_SECONDS:-5}"
STATE_DIR="${APP_ROOT}/.vibehost"
INSTALLED_REVISION_FILE="${STATE_DIR}/installed-revision"
FAILED_REVISION_FILE="${STATE_DIR}/failed-revision"
REVISION_FILE="${APP_ROOT}/REVISION"
BOT_PID=""
TARGET_SHA=""
STOPPING=false
SUPERVISOR_EXCLUSIVE=false
DEPENDENCY_STAGE=""
PREPARED_STAGE=""
PREPARED_SHA=""
UPDATE_STARTED=0
PREFLIGHT_SHA=""
CHECKED_SHA=""
RUNTIME_CHECK="${STATE_DIR}/check-runtime-dependencies.mjs"
SUPERVISOR_HASH=""
LAST_DEPENDENCY_CLEANUP_SECONDS=0

export NODE_ENV="${NODE_ENV:-production}"
export GIT_TERMINAL_PROMPT=0

log() {
  printf '[vibehost-supervisor] %s\n' "$*"
}

fail() {
  log "ERROR: $*"
  return 1
}

is_positive_integer() {
  [[ "$1" =~ ^[1-9][0-9]*$ ]]
}

read_marker() {
  local marker_file="$1"
  if [[ -f "$marker_file" ]]; then
    tr -d '[:space:]' < "$marker_file"
  fi
}

write_marker() {
  local marker_file="$1"
  local value="$2"
  printf '%s\n' "$value" > "$marker_file"
}

# Run independent store jobs together, but always join BOTH, even on error.
# Each backup owns only its store-prefixed files. No writer may run during
# these snapshots and a failed check must never race rollback or startup.
run_store_pair() {
  local script="$1" first second failed=0
  ENV_FILE=.env node "$script" &
  first=$!
  ENV_FILE=.env.store2 node "$script" &
  second=$!
  wait "$first" || { fail "Store 1 failed: $script"; failed=1; }
  wait "$second" || { fail "Store 2 failed: $script"; failed=1; }
  return "$failed"
}

backup_databases() {
  local revision="$1"
  if [[ ! -f scripts/backup-production.js || ! -f .env || ! -f .env.store2 ]]; then
    fail "Missing production backup tool or store environment; refusing to update"
    return 1
  fi
  log "Creating verified backups for both stores before source update"
  DEPLOY_REVISION="$revision" run_store_pair scripts/backup-production.js
}

validate_environment() {
  log "Validating both store environments"
  run_store_pair scripts/check-env.js
}

# Read-only preflight while Discord and both stores are still available.
# Never reuse this result to validate the NEW checkout.
preflight_update() {
  PREFLIGHT_SHA=""
  [[ -n "$1" && "$1" == "$(git rev-parse HEAD)" && "$1" == "$(read_marker "$INSTALLED_REVISION_FILE")" ]] || return 1
  [[ -f .env && -f .env.store2 && -f scripts/backup-production.js ]] || return 1
  runtime_valid || return 1
  PREFLIGHT_SHA="$1"
}

run_staged_npm() (
  # The caller just created this private directory under .vibehost. Never
  # reuse or purge a user's npm cache. Keep rollback modules outside the cache.
  cd "$1" || exit 1
  local cache
  cache="$(mktemp -d ./npm-downloads-XXXXXXXX)" || exit 1
  [[ "$cache" =~ ^\./npm-downloads-[a-zA-Z0-9]{8}$ && -d "$cache" && ! -L "$cache" ]] || exit 1
  trap 'if [[ -d "$cache" && ! -L "$cache" ]]; then rm -rf --one-file-system -- "$cache" || log "Temporary npm cache retained"; fi' EXIT
  npm_config_cache="$PWD/$cache" timeout --foreground 5m npm ci --omit=dev --no-audit --no-fund 9>&-
)

install_dependencies() {
  local stage=""
  stage="$(mktemp -d "${STATE_DIR}/dependencies-XXXXXXXX")" || return 1
  cp package.json package-lock.json "$stage/" || return 1
  # Install the vendored runtime as a tarball, not a directory link. A linked
  # lock entry is outside node_modules and fails the strict runtime check;
  # a packed package remains self-contained when this stage is promoted.
  if [[ -f vendor/discord-voip-7.2.0-cenar.1.tgz ]]; then
    mkdir -p "$stage/vendor" || return 1
    cp vendor/discord-voip-7.2.0-cenar.1.tgz "$stage/vendor/" || return 1
  fi
  # npm ci runs the root postinstall hook from the isolated stage. Keep the
  # compatibility patch available there; the application checkout itself is
  # intentionally not copied into the stage.
  mkdir -p "$stage/scripts" || return 1
  cp scripts/patch-dependency-compat.js "$stage/scripts/" || return 1
  build_stage "$stage" && activate_stage "$stage"
}

build_stage() {
  local stage="$1"
  log 'Installing dependencies in an isolated staging directory'
  if ! run_staged_npm "$stage"; then
    log "Dependency staging failed; existing node_modules preserved (stage: ${stage})"
    return 1
  fi
  if ! (cd "$stage" && node scripts/patch-dependency-compat.js); then
    log "Dependency compatibility patch failed; existing node_modules preserved (stage: ${stage})"
    return 1
  fi
  node "$RUNTIME_CHECK" "$stage" || return 1
}

activate_stage() {
  local stage="$1"
  [[ -d "$stage/node_modules" && ! -L "$stage/node_modules" ]] || return 1
  if [[ -d node_modules ]]; then
    mv node_modules "${stage}/previous-node_modules" || return 1
  fi
  if ! mv "${stage}/node_modules" node_modules; then
    [[ ! -d "${stage}/previous-node_modules" ]] || mv "${stage}/previous-node_modules" node_modules
    return 1
  fi
  DEPENDENCY_STAGE="$stage"
  return 0
}

runtime_valid() {
  node "$RUNTIME_CHECK" "$APP_ROOT" >/dev/null 2>&1
}

# Materialize only the install inputs from the verified commit. No checkout,
# active modules, database, environment file or launcher is changed here.
prepare_dependencies_online() {
  local current="$1" target="$2" stage file status
  local started=$SECONDS
  PREPARED_STAGE=""
  PREPARED_SHA=""
  local inputs=(package.json package-lock.json scripts/patch-dependency-compat.js vendor/discord-voip-7.2.0-cenar.1.tgz)
  git diff --quiet "$current" "$target" -- "${inputs[@]}"
  status=$?
  [[ "$status" -ne 0 ]] || return 0
  [[ "$status" -eq 1 && "$target" =~ ^[0-9a-f]{40}$ ]] || return 1
  stage="$(mktemp -d "${STATE_DIR}/dependencies-XXXXXXXX")" || return 1
  mkdir -p "$stage/scripts" "$stage/vendor" || return 1
  for file in "${inputs[@]}"; do
    git show "$target:$file" > "$stage/$file" || return 1
  done
  build_stage "$stage" || return 1
  PREPARED_STAGE="$stage"
  PREPARED_SHA="$target"
  log "Dependencies verified online for $target in $((SECONDS - started))s"
}

cleanup_old_dependency_stages() {
  # No installer/other managed supervisor can race cleanup while this flock is held.
  [[ "$SUPERVISOR_EXCLUSIVE" == true && -f scripts/cleanup-dependency-stages.mjs ]] || return 0
  LAST_DEPENDENCY_CLEANUP_SECONDS=$SECONDS
  timeout --foreground 300s node scripts/cleanup-dependency-stages.mjs \
    --root "$APP_ROOT" --active-stage "$DEPENDENCY_STAGE" --apply 9>&- \
    || log 'Dependency cleanup skipped/stopped; protected data and runtime retained'
}

cleanup_dependency_stages_if_due() {
  # Let recently failed stages age out without needing another deploy/restart.
  # The running bots keep their live modules; apply still validates all guards.
  if [[ "$SUPERVISOR_EXCLUSIVE" == true ]] && (( SECONDS - LAST_DEPENDENCY_CLEANUP_SECONDS >= 3600 )); then
    cleanup_old_dependency_stages
  fi
  return 0
}

install_dependencies_for_transition() {
  local from_sha="$1"
  local to_sha="$2"
  local diff_status=0

  if [[ -n "$PREPARED_STAGE" && "$to_sha" == "$PREPARED_SHA" ]]; then
    local file
    for file in package.json package-lock.json scripts/patch-dependency-compat.js vendor/discord-voip-7.2.0-cenar.1.tgz; do
      # Only Git and coreutils are guaranteed on the hosting image.
      local expected actual
      expected="$(sha256sum < "$PREPARED_STAGE/$file")" || return 1
      actual="$(sha256sum < "$file")" || return 1
      [[ "$expected" == "$actual" ]] || return 1
    done
    activate_stage "$PREPARED_STAGE" || return 1
    PREPARED_STAGE=""
    PREPARED_SHA=""
    return 0
  fi

  git diff --quiet "$from_sha" "$to_sha" -- package.json package-lock.json scripts/patch-dependency-compat.js vendor/
  diff_status=$?
  if [[ "$diff_status" -eq 0 ]] && { [[ "${3:-}" == verified-before-reset ]] || runtime_valid; }; then
    log "Dependency manifests are unchanged; reusing verified node_modules"
    return 0
  fi
  if [[ "$diff_status" -ne 1 ]]; then
    log "Cannot compare dependency manifests; using a clean dependency install"
  else
    log "Dependency manifests changed; installing production dependencies"
  fi
  install_dependencies
}

rollback_source() {
  local previous_sha="$1"
  local failed_sha=""

  failed_sha="$(git rev-parse HEAD 2>/dev/null || true)"

  log "Rolling source back to ${previous_sha}"
  git reset --hard "$previous_sha" || return 1
  if [[ -n "$DEPENDENCY_STAGE" && -d "${DEPENDENCY_STAGE}/previous-node_modules" ]]; then
    [[ ! -d node_modules ]] || mv node_modules "${DEPENDENCY_STAGE}/rejected-node_modules" || return 1
    mv "${DEPENDENCY_STAGE}/previous-node_modules" node_modules || return 1
    DEPENDENCY_STAGE=""
  fi
  # Failed activation can leave the old modules intact. Avoid taking the
  # already-restored bot offline for another download during rollback.
  if runtime_valid; then
    log 'Rollback runtime verified'
  elif [[ -z "$failed_sha" ]]; then
    install_dependencies || return 1
  else
    install_dependencies_for_transition "$failed_sha" "$previous_sha" || return 1
  fi
  write_marker "$INSTALLED_REVISION_FILE" "$previous_sha"
  write_marker "$REVISION_FILE" "$previous_sha"
}

install_revision() {
  local target_sha="$1"
  local current_sha
  local installed_sha
  local failed_sha

  CHECKED_SHA=""
  current_sha="$(git rev-parse HEAD 2>/dev/null)" || return 1
  installed_sha="$(read_marker "$INSTALLED_REVISION_FILE")"
  failed_sha="$(read_marker "$FAILED_REVISION_FILE")"

  if [[ "$target_sha" == "$failed_sha" ]]; then
    log "Revision ${target_sha} previously failed installation; waiting for a newer revision"
    return 0
  fi

  if [[ "$target_sha" == "$current_sha" && "$installed_sha" == "$target_sha" ]] && runtime_valid; then
    return 0
  fi

  # Repair a partial installation before running dependency-backed backup tools.
  if [[ "$current_sha" != "$PREFLIGHT_SHA" || "$installed_sha" != "$current_sha" ]] && ! runtime_valid; then
    write_marker "$INSTALLED_REVISION_FILE" ''
    install_dependencies || return 1
  fi

  # The panel may pull the target revision before the supervisor starts. In that
  # first-run case the source is already at target, but the database still needs
  # a verified backup before dependencies and runtime validation can proceed.
  # Do not install here: package.json still belongs to current_sha when target_sha
  # is newer. Installing before git reset leaves new runtime packages missing.
  if [[ "$target_sha" != "$current_sha" || "$installed_sha" != "$target_sha" ]]; then
    # A panel may pull the target into the worktree before this process runs.
    # In that case current_sha already equals target_sha, so the marker is the
    # only reliable record of the last validated revision to label the backup.
    local backup_revision="$installed_sha"
    [[ -n "$backup_revision" ]] || backup_revision="$current_sha"
    if ! backup_databases "$backup_revision"; then
      write_marker "$FAILED_REVISION_FILE" "$target_sha"
      return 1
    fi
  fi

  log "Installing verified revision ${target_sha}"
  write_marker "$INSTALLED_REVISION_FILE" ''
  DEPENDENCY_STAGE=""
  local install_failed=false
  if ! git reset --hard "$target_sha"; then
    install_failed=true
  elif ! install_dependencies_for_transition "$current_sha" "$target_sha" verified-before-reset; then
    install_failed=true
  elif ! runtime_valid || ! validate_environment; then
    install_failed=true
  fi

  if [[ "$install_failed" == true ]]; then
    log "Revision ${target_sha} failed installation"

    if [[ "$target_sha" != "$current_sha" ]]; then
      write_marker "$FAILED_REVISION_FILE" "$target_sha"
      rollback_source "$current_sha" \
        || fail "Automatic rollback to ${current_sha} failed; manual recovery is required"
    fi
    return 1
  fi

  write_marker "$INSTALLED_REVISION_FILE" "$target_sha"
  write_marker "$REVISION_FILE" "$target_sha"
  rm -f "$FAILED_REVISION_FILE"
  CHECKED_SHA="$target_sha"
  log "Revision ${target_sha} is ready"
  if [[ "$SUPERVISOR_HASH" != "$(sha256sum scripts/vibehost-supervisor.sh | cut -d' ' -f1)" ]]; then
    log 'Reloading updated supervisor before starting stores'
    stop_bot
    exec bash "$APP_ROOT/scripts/vibehost-supervisor.sh" --resume-verified "$target_sha" 9>&-
  fi
}

refresh_target() {
  if ! timeout --foreground 30s git -c http.lowSpeedLimit=1024 -c http.lowSpeedTime=20 fetch --quiet "$GIT_REMOTE" "$GIT_BRANCH" 9>&-; then
    log "Cannot reach ${GIT_REMOTE}/${GIT_BRANCH}; keeping the current bot online"
    return 1
  fi

  TARGET_SHA="$(git rev-parse "${GIT_REMOTE}/${GIT_BRANCH}" 2>/dev/null)" || {
    fail "Cannot resolve ${GIT_REMOTE}/${GIT_BRANCH}"
    return 1
  }
}

stop_bot() {
  if [[ -n "$BOT_PID" ]] && kill -0 "$BOT_PID" 2>/dev/null; then
    log "Stopping bot process ${BOT_PID}"
    kill -TERM "$BOT_PID" 2>/dev/null || true
    wait "$BOT_PID" 2>/dev/null || true
  fi
  BOT_PID=""
}

prepare_update() {
  local marker="${STATE_DIR}/drained-${BOT_PID}"
  local attempt
  # Only the supervised Linux launcher understands this drain protocol.
  # Fall back to the original stop-and-wait path on earlier revisions.
  if [[ "$SUPERVISOR_EXCLUSIVE" == true && ! -e "$marker" && -d /proc ]] &&
     grep -Fq "process.on('SIGUSR2'" src/index.js && kill -USR2 "$BOT_PID" 2>/dev/null; then
    for attempt in {1..100}; do
      if [[ -f "$marker" ]] && [[ "$(read_marker "$marker")" == ready ]]; then
        rm -f "$marker"
        log 'Both stores drained. Maintenance listener active during installation'
        return 0
      fi
      process_is_running "$BOT_PID" || break
      sleep 0.1
    done
  fi
  stop_bot
}

process_is_running() {
  local pid="$1"
  local state=""

  kill -0 "$pid" 2>/dev/null || return 1
  if [[ -r "/proc/${pid}/stat" ]]; then
    state="$(awk '{ print $3 }' "/proc/${pid}/stat" 2>/dev/null || true)"
    [[ "$state" == "Z" || "$state" == "X" ]] && return 1
  fi
  return 0
}

reclaim_orphaned_launcher() {
  local lock_file="${STATE_DIR}/launcher.lock"
  local launcher_pid=""
  local launcher_command=""
  local attempt=0

  [[ "$SUPERVISOR_EXCLUSIVE" == true && -f "$lock_file" ]] || return 0

  launcher_pid="$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$lock_file" | head -n 1)"
  if [[ ! "$launcher_pid" =~ ^[1-9][0-9]*$ ]]; then
    log "Removing malformed launcher lock left by an earlier run"
    rm -f "$lock_file"
    return 0
  fi

  if ! process_is_running "$launcher_pid"; then
    log "Removing stale launcher lock for inactive PID ${launcher_pid}"
    rm -f "$lock_file"
    return 0
  fi

  if [[ -r "/proc/${launcher_pid}/cmdline" ]]; then
    launcher_command="$(tr '\000' ' ' < "/proc/${launcher_pid}/cmdline" 2>/dev/null || true)"
  fi
  if [[ "$launcher_command" != *node*src/index.js* ]]; then
    fail "Launcher lock points to active PID ${launcher_pid}, but its command is not the Cenar launcher; refusing to signal it"
    return 1
  fi
  if [[ "$(readlink "/proc/${launcher_pid}/cwd" 2>/dev/null)" != "$APP_ROOT" ]]; then
    fail "PID ${launcher_pid} belongs to a different working directory; refusing to signal it"
    return 1
  fi

  # Holding supervisor.lock proves that no managed supervisor owns this Node
  # launcher anymore. Stop the orphan before starting a replacement so the
  # public/internal ports and Discord sessions cannot overlap.
  log "Stopping orphaned Cenar launcher PID ${launcher_pid}"
  kill -TERM "$launcher_pid" 2>/dev/null || true
  for attempt in {1..32}; do
    process_is_running "$launcher_pid" || break
    sleep 0.25
  done

  if process_is_running "$launcher_pid"; then
    log "Orphaned launcher PID ${launcher_pid} ignored SIGTERM; sending SIGKILL"
    kill -KILL "$launcher_pid" 2>/dev/null || true
    for attempt in {1..8}; do
      process_is_running "$launcher_pid" || break
      sleep 0.25
    done
  fi

  if process_is_running "$launcher_pid"; then
    fail "Orphaned launcher PID ${launcher_pid} is still active; refusing duplicate startup"
    return 1
  fi

  rm -f "$lock_file"
  log "Orphaned launcher cleanup completed"
}

shutdown_supervisor() {
  STOPPING=true
  log "Shutdown requested"
  stop_bot
  exit 0
}

trap shutdown_supervisor SIGINT SIGTERM

if ! is_positive_integer "$POLL_SECONDS"; then
  fail "VIBEHOST_UPDATE_INTERVAL_SECONDS must be a positive integer"
  exit 1
fi

if ! is_positive_integer "$RESTART_DELAY_SECONDS"; then
  fail "VIBEHOST_RESTART_DELAY_SECONDS must be a positive integer"
  exit 1
fi

if [[ "$APP_ROOT" != /* || "$APP_ROOT" == "/" ]]; then
  fail "VIBEHOST_APP_ROOT must be an absolute application directory and cannot be /"
  exit 1
fi

mkdir -p "$STATE_DIR"

# VibeHost can overlap startup commands during a panel restart. Keep a
# supervisor-level advisory lock where util-linux flock is available; the Node
# launcher also owns an atomic PID lock as a portable second layer.
if command -v flock >/dev/null 2>&1; then
  SUPERVISOR_LOCK_FILE="${STATE_DIR}/supervisor.lock"
  exec 9>"$SUPERVISOR_LOCK_FILE"
  if ! flock -n 9; then
    log "Another VibeHost supervisor is already active; duplicate startup stopped"
    exit 0
  fi
  SUPERVISOR_EXCLUSIVE=true
fi

cd "$APP_ROOT" || exit 1
cp scripts/check-runtime-dependencies.mjs "$RUNTIME_CHECK" || exit 1
SUPERVISOR_HASH="$(sha256sum scripts/vibehost-supervisor.sh | cut -d' ' -f1)"

if ! reclaim_orphaned_launcher; then
  exit 1
fi

git config --global --add safe.directory "$APP_ROOT" >/dev/null 2>&1 || true

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  fail "${APP_ROOT} is not a Git clone. Bootstrap it from the bot repository first"
  exit 1
fi

if ! git remote get-url "$GIT_REMOTE" >/dev/null 2>&1; then
  fail "Git remote ${GIT_REMOTE} is missing"
  exit 1
fi

if [[ -f "$FAILED_REVISION_FILE" ]]; then
  log "Clearing the previous failure marker for one supervised retry"
  rm -f "$FAILED_REVISION_FILE"
fi

log "Watching ${GIT_REMOTE}/${GIT_BRANCH} every ${POLL_SECONDS}s"

UPDATE_REQUESTED=false
RESUME_SHA=""
if [[ "${1:-}" == --resume-verified ]]; then RESUME_SHA="${2:-}"; fi
while [[ "$STOPPING" == false ]]; do
  CHECKED_SHA=""
  if [[ "$UPDATE_REQUESTED" == true ]]; then
    # Install the exact SHA already fetched while both stores were online.
    # Keep the maintenance socket until all offline validation is complete.
    install_revision "$TARGET_SHA" || true
    PREFLIGHT_SHA=""
    log "Offline validation completed after $((SECONDS - UPDATE_STARTED))s"
    PREPARED_STAGE=""
    PREPARED_SHA=""
    UPDATE_REQUESTED=false
  elif [[ -n "$RESUME_SHA" && "$RESUME_SHA" == "$(read_marker "$INSTALLED_REVISION_FILE")" && "$RESUME_SHA" == "$(git rev-parse HEAD)" ]]; then
    # Same checked-out SHA after supervisor exec. Still run the runtime gate.
    RESUME_SHA=""
  elif refresh_target; then
    install_revision "$TARGET_SHA" || true
  fi

  CURRENT_READY_SHA="$(git rev-parse HEAD 2>/dev/null || true)"
  INSTALLED_READY_SHA="$(read_marker "$INSTALLED_REVISION_FILE")"
  # Only a successful install in this iteration already ran the final
  # runtime check. Rollback, supervisor exec, crashes and retries always recheck.
  if [[ -z "$CURRENT_READY_SHA" || "$CURRENT_READY_SHA" != "$INSTALLED_READY_SHA" ]] ||
     { [[ "$CURRENT_READY_SHA" != "$CHECKED_SHA" ]] && ! runtime_valid; }; then
    stop_bot
    log "No validated revision is ready; retrying in ${POLL_SECONDS}s"
    sleep "$POLL_SECONDS" &
    WAIT_PID=$!
    wait "$WAIT_PID" 2>/dev/null || true
    continue
  fi

  # Keep serving Retry-After until the final runtime gate has passed.
  stop_bot
  log "Starting bot from revision ${CURRENT_READY_SHA}"
  node src/index.js 9>&- &
  BOT_PID=$!
  cleanup_old_dependency_stages
  UPDATE_REQUESTED=false

  while kill -0 "$BOT_PID" 2>/dev/null; do
    sleep "$POLL_SECONDS" &
    WAIT_PID=$!
    wait "$WAIT_PID" 2>/dev/null || true

    if [[ "$STOPPING" == true ]]; then
      break
    fi

    if refresh_target; then
      CURRENT_SHA="$(git rev-parse HEAD 2>/dev/null || true)"
      FAILED_SHA="$(read_marker "$FAILED_REVISION_FILE")"
      if [[ "$TARGET_SHA" != "$CURRENT_SHA" && "$TARGET_SHA" != "$FAILED_SHA" ]]; then
        log "New verified revision detected: ${TARGET_SHA}"
        if ! prepare_dependencies_online "$CURRENT_SHA" "$TARGET_SHA"; then
          log "Online dependency preparation failed for $TARGET_SHA; preserving both stores and waiting for a new revision"
          write_marker "$FAILED_REVISION_FILE" "$TARGET_SHA"
          continue
        fi
        [[ "$STOPPING" == false ]] || break
        kill -0 "$BOT_PID" 2>/dev/null || break
        if ! preflight_update "$CURRENT_SHA"; then
          log "Runtime preflight failed; keeping stores online and retrying next poll"
          continue
        fi
        UPDATE_STARTED=$SECONDS
        UPDATE_REQUESTED=true
        prepare_update
        break
      fi
    fi
    cleanup_dependency_stages_if_due
  done

  if [[ "$STOPPING" == true ]]; then
    break
  fi

  # Backoff is for crashes only, not a verified, planned replacement.
  if [[ "$UPDATE_REQUESTED" == true ]]; then
    continue
  fi
  if [[ -n "$BOT_PID" ]]; then
    BOT_EXIT_CODE=0
    wait "$BOT_PID" 2>/dev/null || BOT_EXIT_CODE=$?
    BOT_PID=""
    if [[ "$BOT_EXIT_CODE" -eq 75 ]]; then
      log "Launcher lock is owned by another active supervisor; stopping this duplicate supervisor"
      exit 0
    fi
    log "Bot exited; restarting after ${RESTART_DELAY_SECONDS}s"
  fi

  sleep "$RESTART_DELAY_SECONDS" &
  WAIT_PID=$!
  wait "$WAIT_PID" 2>/dev/null || true
done

stop_bot
