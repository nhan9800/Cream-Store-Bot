import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { temporarilyUnavailable } from '../src/utils/launcherResponse.js';

const supervisorPath = new URL('../scripts/vibehost-supervisor.sh', import.meta.url);

describe('VibeHost supervisor dependency staging', () => {
  it('never acknowledges a write while updating or exposes an upstream error', () => {
    const response = { writeHead: vi.fn(), end: vi.fn(), destroy: vi.fn() };
    temporarilyUnavailable(response);
    expect(response.writeHead).toHaveBeenCalledWith(503, expect.objectContaining({ 'Retry-After': '5', 'Cache-Control': 'no-store' }));
    expect(JSON.parse(response.end.mock.calls[0][0])).toEqual({ ok: false, error: 'SERVICE_TEMPORARILY_UNAVAILABLE' });
    response.headersSent = true;
    temporarilyUnavailable(response);
    expect(response.writeHead).toHaveBeenCalledTimes(1);
    expect(response.destroy).toHaveBeenCalledOnce();
  });

  it('skips crash delay and a second remote fetch for planned changes, retaining backups and rollback', async () => {
    const source = await readFile(supervisorPath, 'utf8');
    const loop = source.slice(source.indexOf('while [[ "$STOPPING" == false ]]'));
    expect(loop).toMatch(/if \[\[ "\$UPDATE_REQUESTED" == true \]\]; then[^]*?install_revision "\$TARGET_SHA" \|\| true[^]*?UPDATE_REQUESTED=false\s+elif \[\[ -n "\$RESUME_SHA"[^]*?elif refresh_target/);
    expect(loop).toMatch(/if ! prepare_dependencies_online[^]*?continue\s+fi[^]*?prepare_update/);
    expect(loop).toMatch(/! runtime_valid; \}; then[^]*?fi[^]*?stop_bot\s+log "Starting bot[^]*?BOT_PID=\$!\s+cleanup_old_dependency_stages/);
    expect(loop).toMatch(/UPDATE_REQUESTED=true\s+prepare_update\s+break/);
    expect(loop).toMatch(/if \[\[ "\$UPDATE_REQUESTED" == true \]\]; then\s+continue\s+fi[^]*sleep "\$RESTART_DELAY_SECONDS"/);
    expect(source).toContain('if ! backup_databases "$backup_revision"');
    expect(source).toContain('rollback_source "$current_sha"');
  });

  it('copies the packed vendor runtime before isolated npm ci', async () => {
    const source = await readFile(supervisorPath, 'utf8');

    expect(source).toContain('cp vendor/discord-voip-7.2.0-cenar.1.tgz "$stage/vendor/" || return 1');
    expect(source.indexOf('cp vendor/discord-voip-7.2.0-cenar.1.tgz')).toBeLessThan(
      source.indexOf('if ! run_staged_npm "$stage"'),
    );
    expect(source).toContain('npm ci --omit=dev --no-audit --no-fund');
  });
});
