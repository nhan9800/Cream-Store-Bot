import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

const dirs = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : '/bin/bash';
const source = fs.readFileSync('scripts/vibehost-supervisor.sh', 'utf8').split('trap shutdown_supervisor')[0];
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cenar-dependency-test-'));
  dirs.push(dir);
  fs.mkdirSync(path.join(dir, '.vibehost'));
  fs.mkdirSync(path.join(dir, 'node_modules'));
  fs.writeFileSync(path.join(dir, 'node_modules', 'original'), 'working');
  fs.writeFileSync(path.join(dir, 'package.json'), '{"dependencies":{"nonexistent-cenar-test-package":"1.0.0"}}');
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}');
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.writeFileSync(path.join(dir, 'scripts', 'patch-dependency-compat.js'), '// test fixture');
  fs.mkdirSync(path.join(dir, 'vendor'));
  fs.copyFileSync('vendor/discord-voip-7.2.0-cenar.1.tgz', path.join(dir, 'vendor/discord-voip-7.2.0-cenar.1.tgz'));
  fs.writeFileSync(path.join(dir, 'functions.sh'), source);
  return dir;
}
describe('supervisor dependency recovery', () => {
  it.each(['ok', 'bad install', 'changed inputs', 'rollback'])('stages before drain with live modules intact: %s', scenario => {
    const dir = setup();
    const result = spawnSync(bash, ['-c', [
      'export VIBEHOST_APP_ROOT="$PWD"',
      'source functions.sh',
      'target=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      'git() { case "$1" in diff) return 1;; show) cat "${2#*:}";; rev-parse) echo "$target";; reset) return 0;; *) return 99;; esac; }',
      'run_staged_npm() { mkdir "$1/node_modules" && touch "$1/node_modules/new" && [[ "$scenario" != "bad install" ]]; }',
      'node() { return 0; }',
      'if ! prepare_dependencies_online previous "$target"; then [[ "$scenario" == "bad install" && -z "$PREPARED_STAGE" ]] && exit 0; exit 22; fi',
      '[[ -f node_modules/original && -f "$PREPARED_STAGE/node_modules/new" && -z "$DEPENDENCY_STAGE" ]] || exit 23',
      'if [[ "$scenario" == "changed inputs" ]]; then echo "{}" >> package-lock.json; fi',
      'if ! install_dependencies_for_transition previous "$target"; then [[ "$scenario" == "changed inputs" ]] && exit 0; exit 24; fi',
      '[[ -f node_modules/new && -f "$DEPENDENCY_STAGE/previous-node_modules/original" ]] || exit 25',
      'if [[ "$scenario" == rollback ]]; then install_dependencies() { return 77; }; rollback_source previous || exit 26; fi',
    ].join('\n')], { cwd: dir, encoding: 'utf8', env: { ...process.env, scenario } });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(fs.existsSync(path.join(dir, 'node_modules', 'original'))).toBe(scenario !== 'ok');
    if (scenario === 'rollback') expect(fs.readFileSync(path.join(dir, 'REVISION'), 'utf8').trim()).toBe('previous');
  });
  it.each([0, 23])('discards only this install cache on npm exit %i', code => {
    const dir = setup();
    const result = spawnSync(bash, ['-c', [
      'export VIBEHOST_APP_ROOT="$PWD"',
      'source functions.sh',
      'mkdir -p stage/previous-node_modules shared-cache',
      'export npm_config_cache="$PWD/shared-cache"',
      'timeout() { [[ "$npm_config_cache" == "$PWD"/./npm-downloads-* ]] || return 99; touch "$npm_config_cache/archive"; return ' + code + '; }',
      'run_staged_npm stage',
    ].join('; ')], { cwd: dir, encoding: 'utf8' });
    expect(result.status).toBe(code);
    expect(fs.readdirSync(path.join(dir, 'stage'))).toEqual(['previous-node_modules']);
    expect(fs.readdirSync(path.join(dir, 'shared-cache'))).toEqual([]);
  });
  it('periodic cleanup is throttled and requires the exclusive supervisor lock', () => {
    const dir = setup();
    fs.writeFileSync(path.join(dir, 'scripts', 'cleanup-dependency-stages.mjs'), '// fixture');
    const result = spawnSync(bash, ['-c', [
      'export VIBEHOST_APP_ROOT="$PWD"',
      'source functions.sh',
      'timeout() { printf "%s\\n" "$*" >> cleanup-calls; return 0; }',
      'LAST_DEPENDENCY_CLEANUP_SECONDS=$((SECONDS - 3600))',
      'cleanup_dependency_stages_if_due',
      '[[ ! -f cleanup-calls ]] || exit 21',
      'SUPERVISOR_EXCLUSIVE=true',
      'cleanup_dependency_stages_if_due',
      'cleanup_dependency_stages_if_due',
    ].join('; ')], { cwd: dir, encoding: 'utf8' });
    expect(result.status).toBe(0);
    const calls = fs.readFileSync(path.join(dir, 'cleanup-calls'), 'utf8').trim().split('\n');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('cleanup-dependency-stages.mjs');
    expect(calls[0]).toContain('--apply');
  });
  it('a failed staged install leaves the working directory untouched', () => {
    const dir = setup();
    const result = spawnSync(bash, ['-c', 'export VIBEHOST_APP_ROOT="$PWD"; source functions.sh; timeout() { mkdir -p node_modules; return 23; }; install_dependencies'], { cwd: dir, encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(fs.readFileSync(path.join(dir, 'node_modules/original'), 'utf8')).toBe('working');
  });
  it('does not activate a completed install that fails runtime validation', () => {
    const dir = setup();
    const result = spawnSync(bash, ['-c', 'export VIBEHOST_APP_ROOT="$PWD"; source functions.sh; timeout() { mkdir -p node_modules; return 0; }; node() { return 1; }; install_dependencies'], { cwd: dir, encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(fs.existsSync(path.join(dir, 'node_modules/original'))).toBe(true);
  });
  it('rejects a nonempty but incomplete node_modules directory', () => {
    const dir = setup();
    const result = spawnSync(process.execPath, ['scripts/check-runtime-dependencies.mjs', dir], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('[runtime-deps] invalid');
  });
  it('does not accept dependencies inherited from the parent application', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cenar-parent-dependencies-'));
    dirs.push(dir);
    fs.symlinkSync(path.resolve('node_modules'), path.join(dir, 'node_modules'), 'junction');
    const stage = path.join(dir, 'stage');
    fs.mkdirSync(stage);
    fs.copyFileSync('package.json', path.join(stage, 'package.json'));
    fs.copyFileSync('package-lock.json', path.join(stage, 'package-lock.json'));
    const result = spawnSync(process.execPath, ['scripts/check-runtime-dependencies.mjs', stage], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('[runtime-deps] invalid');
  });

  it('backs up when the panel pre-pulled the target but the installed marker is older', () => {
    const dir = setup();
    fs.writeFileSync(path.join(dir, '.vibehost', 'installed-revision'), 'previoussha\n');
    const result = spawnSync(bash, ['-c', [
      'export VIBEHOST_APP_ROOT="$PWD"',
      'source functions.sh',
      'git() { if [[ "$1" == rev-parse && "$2" == HEAD ]]; then printf targetsha; return 0; fi; if [[ "$1" == reset && "$2" == --hard && "${3:-}" == targetsha ]]; then return 0; fi; return 0; }',
      'runtime_valid() { return 0; }',
      'install_dependencies_for_transition() { return 0; }',
      'validate_environment() { return 0; }',
      'backup_databases() { printf "%s" "$1" > backup-revision; }',
      'SUPERVISOR_HASH=supervisor-hash',
      'sha256sum() { printf "%s  scripts/vibehost-supervisor.sh\\n" "$SUPERVISOR_HASH"; }',
      'install_revision targetsha',
    ].join('; ')], { cwd: dir, encoding: 'utf8' });

    expect(result.status).toBe(0);
    expect(fs.readFileSync(path.join(dir, 'backup-revision'), 'utf8')).toBe('previoussha');
    expect(fs.readFileSync(path.join(dir, '.vibehost', 'installed-revision'), 'utf8').trim()).toBe('targetsha');
  });
});

describe('planned outage budget', () => {
  it.each(['ok', 'first fails', 'second fails'])('joins independent store tasks before returning: %s', scenario => {
    const dir = setup();
    fs.writeFileSync(path.join(dir, 'scripts/backup-production.js'), '');
    const result = spawnSync(bash, ['-c', [
      'export VIBEHOST_APP_ROOT="$PWD"',
      'source functions.sh',
      'touch .env .env.store2',
      'node() {',
      '  [[ "$1" == scripts/backup-production.js && "$DEPLOY_REVISION" == before ]] || return 11',
      '  touch "$ENV_FILE.started"',
      '  for n in {1..30}; do [[ -f .env.started && -f .env.store2.started ]] && break; sleep 0.05; done',
      '  [[ -f .env.started && -f .env.store2.started ]] || return 12',
      '  if [[ "$ENV_FILE" == .env && "$scenario" == "first fails" ]]; then return 13; fi',
      '  if [[ "$ENV_FILE" == .env.store2 && "$scenario" == "second fails" ]]; then return 14; fi',
      '  sleep 0.1; touch "$ENV_FILE.done"',
      '}',
      'backup_databases before',
      'code=$?',
      '[[ "$scenario" == "first fails" || -f .env.done ]] || exit 20',
      '[[ "$scenario" == "second fails" || -f .env.store2.done ]] || exit 21',
      'exit "$code"',
    ].join('\n')], { cwd: dir, env: { ...process.env, scenario }, encoding: 'utf8', timeout: 8000 });
    expect(result.status, result.stderr + result.stdout).toBe(scenario === 'ok' ? 0 : 1);
  });

  it('fails preflight before drain and still checks the activated runtime on a source-only update', () => {
    const dir = setup();
    const result = spawnSync(bash, ['-c', [
      'export VIBEHOST_APP_ROOT="$PWD"',
      'source functions.sh',
      'git() { case "$1" in rev-parse) echo before;; diff|reset) return 0;; *) return 99;; esac; }',
      'write_marker "$INSTALLED_REVISION_FILE" before',
      'runtime_valid() { return 0; }',
      'preflight_update before && exit 30',
      'touch .env .env.store2 scripts/backup-production.js',
      'preflight_update unrelated && exit 31',
      'runtime_valid() { return 1; }',
      'preflight_update before && exit 32',
      '[[ -z "$PREFLIGHT_SHA" ]] || exit 33',
      'runtime_valid() { echo checked >> checks; }',
      'preflight_update before || exit 34',
      'backup_databases() { echo backup >> checks; }',
      'validate_environment() { return 0; }',
      'sha256sum() { echo supervisor; }',
      'SUPERVISOR_HASH=supervisor',
      'install_revision after || exit 35',
      '[[ "$CHECKED_SHA" == after ]] || exit 36',
    ].join('\n')], { cwd: dir, encoding: 'utf8' });
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(fs.readFileSync(path.join(dir, 'checks'), 'utf8').trim().split(/\r?\n/)).toEqual(['checked', 'backup', 'checked']);
  });
});
