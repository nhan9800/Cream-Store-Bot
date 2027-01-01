import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterAll, beforeAll, expect, it } from 'vitest';

const original = { ...process.env };
let root, db, server, base;

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cenar-service-status-'));
  Object.assign(process.env, { ENV_FILE: path.join(root, 'none'), DATABASE_PATH: path.join(root, 'db.sqlite'), BOT_API_KEY: 'status-test', ENCRYPTION_KEY: 'status-test-key' });
  const database = await import('../src/database/db.js');
  db = database.db; database.initDatabase();
  const app = express(); app.use(express.json());
  (await import('../src/services/botApiRoutes.js')).registerBotApiRoutes(app);
  server = app.listen(0, '127.0.0.1'); await new Promise((done) => server.once('listening', done));
  base = `http://127.0.0.1:${server.address().port}/api/bot`;
}, 30_000);
afterAll(async () => {
  await new Promise((done) => server.close(done));
  db.close(); fs.rmSync(root, { recursive: true, force: true }); process.env = original;
});

it('gives the website the saved service notes and nothing private', async () => {
  const read = async () => (await (await fetch(`${base}/settings`, { headers: { 'x-bot-api-key': 'status-test' } })).json()).data;
  expect(await read()).not.toHaveProperty('service_status');
  const notes = JSON.stringify({ updatedAt: '2027-01-02T03:00:00.000Z', general: '', services: [] });
  const save = db.prepare('INSERT OR REPLACE INTO system_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)');
  save.run('service_status', notes);
  save.run('private_setting', 'secret');
  const settings = await read();
  expect(settings.service_status).toBe(notes);
  expect(settings).not.toHaveProperty('private_setting');
});
