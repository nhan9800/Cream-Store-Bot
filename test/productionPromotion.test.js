import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';

it('keeps both bots online for docs and tests only, without hiding pending runtime changes', () => {
  const workflow = readFileSync(new URL('../.github/workflows/deploy-production.yml', import.meta.url), 'utf8');
  // Run the real Git pathspecs, never the workflow's shell or push commands.
  const diff = workflow.replace(/\\\r?\n\s+/g, '')
    .match(/git diff --quiet --no-renames "\$deployed" "\$VERIFIED_SHA" -- \. (.*?); then/);
  expect(diff).not.toBeNull();
  const exclusions = diff[1].split(' ').map(value => {
    expect(value).toMatch(/^':\(exclude(?:,glob)?\)[^']+'$/);
    return value.slice(1, -1);
  });
  const cwd = mkdtempSync(join(tmpdir(), 'cenar-promotion-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    if (result.status !== 0 && !(args[0] === 'diff' && result.status === 1)) {
      throw result.error || new Error(result.stderr);
    }
    return result;
  };
  const tree = files => {
    git('read-tree', '--empty');
    for (const file of files) {
      const path = join(cwd, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, 'fixture\n');
    }
    git('add', '--', ...files);
    return git('write-tree').stdout.trim();
  };
  try {
    git('init', '--quiet');
    const code = 'src/bootstrap.js';
    const deployed = tree([code]);
    const changed = files => git('diff', '--quiet', '--no-renames', deployed, tree(files), '--', '.', ...exclusions).status;
    const docs = ['README.md', 'docs/ops/guide.md', 'test/productionPromotion.test.js', 'tests/nested/api.test.js'];
    expect(changed([code, ...docs])).toBe(0);
    expect(changed([code, ...docs, 'src/index.js'])).toBe(1);
    expect(changed(docs)).toBe(1);
    expect(changed([code, 'package-lock.json'])).toBe(1);
    expect(changed([code, 'test/fixtures/price.json'])).toBe(1);
    expect(changed([code, 'src/new.test.js'])).toBe(1);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 20_000);
