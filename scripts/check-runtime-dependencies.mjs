import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// Check the actual installation, including transitive and native dependencies.
// Directory existence alone does not prove npm ci finished successfully.
const root = path.resolve(process.argv[2] || '.');
const requireFromRoot = createRequire(path.join(root, 'package.json'));
try {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  // Node 22.12 crashes in the native SQLite 13 binding before JS can catch it.
  // Pin the verified VibeHost floor before opening even an in-memory database.
  const [major, minor, patch] = process.versions.node.split('.').map(Number);
  if (Number.parseInt(manifest.dependencies?.['better-sqlite3'], 10) >= 13 &&
      !(major >= 24 || (major === 22 && (minor > 23 || (minor === 23 && patch >= 4))))) {
    throw Object.assign(new Error('Unsupported Node runtime for SQLite'), { code: 'SQLITE_NODE_VERSION' });
  }
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  // A stage lives below the application directory. Node can otherwise silently
  // resolve missing packages from the OLD installation in its parent directory.
  for (const [location, entry] of Object.entries(lock.packages || {})) {
    if (!location || entry.dev || entry.optional || entry.devOptional) continue;
    if (!location.startsWith('node_modules/') || location.split('/').includes('..')) {
      throw new Error('Invalid dependency lock location');
    }
    const installed = JSON.parse(fs.readFileSync(path.join(root, location, 'package.json'), 'utf8'));
    if (entry.version && installed.version !== entry.version) throw new Error('Dependency version mismatch');
  }
  for (const [name, specifier] of Object.entries(manifest.dependencies || {})) {
    const directory = path.join(root, 'node_modules', name);
    if (specifier.startsWith('file:') && specifier.endsWith('.tgz') && !fs.lstatSync(directory).isDirectory()) {
      throw new Error('Packed runtime dependency must be installed as a directory');
    }
    fs.accessSync(path.join(directory, 'package.json'));
    requireFromRoot.resolve(name);
  }
  for (const name of ['discord.js', '@google/genai', 'express', 'dotenv', 'sharp']) {
    await import(pathToFileURL(requireFromRoot.resolve(name)).href);
  }
  // Exercise the extractor's CommonJS -> ESM selector path on the actual
  // hosting Node version before replacing working modules. No network I/O.
  const fromExtractor = createRequire(requireFromRoot.resolve('@discord-player/extractor'));
  const { parse } = fromExtractor('node-html-parser');
  const song = parse('<div class="song-subtitles__artists"><a href="/artist">Cenar</a></div>');
  if (song.querySelector('.song-subtitles__artists>a[href]')?.textContent !== 'Cenar') {
    throw new Error('Music metadata selector failed');
  }
  const protobuf = createRequire(requireFromRoot.resolve('@google/genai'))('protobufjs');
  const { Track } = protobuf.parse('message Track { optional string title = 1; }').root.nested;
  if (Track.decode(Track.encode({ title: 'Cenar' }).finish()).title !== 'Cenar') {
    throw new Error('Protobuf runtime failed');
  }
  const Database = requireFromRoot('better-sqlite3');
  const db = new Database(':memory:');
  try { db.prepare('SELECT 1').get(); } finally { db.close(); }
  console.log('[runtime-deps] verified');
} catch (error) {
  console.error(`[runtime-deps] invalid code=${error?.code || error?.name || 'UNKNOWN'}`);
  process.exitCode = 1;
}
