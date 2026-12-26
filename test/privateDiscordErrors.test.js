import fs from 'node:fs';
import { inspect } from 'node:util';
import { DiscordAPIError, HTTPError } from 'discord.js';
import { describe, expect, it } from 'vitest';
import '../src/utils/privateDiscordErrors.js';

const request = {
  files: [{ name: 'tai-khoan.txt', data: 'MAT_KHAU_TRONG_TEP' }],
  body: { content: 'Email: khach@example.test\nMật khẩu: MAT_KHAU_GIA', embeds: [{ description: 'PIN MAT_KHAU_GIA' }] },
};
const webhook = 'https://discord.com/api/v10/webhooks/123/MA_WEBHOOK/messages/@original?wait=true';
const refused = () => new DiscordAPIError({ message: 'Cannot send messages to this user', code: 50007 }, 50007, 403, 'POST', webhook, request);
const secrets = /MAT_KHAU|khach@example|tai-khoan|MA_WEBHOOK|MA_THAO_TAC/;

describe('Discord errors in the bot log', () => {
  it('hide the message and access tokens, and keep what is needed to find the cause', () => {
    const text = inspect(refused());
    expect(text).not.toMatch(secrets);
    for (const kept of ['Cannot send messages to this user', '50007', '403', 'POST', '/webhooks/123/[ẩn]/messages/@original', 'privateDiscordErrors.test.js']) {
      expect(text).toContain(kept);
    }
    const down = inspect(new HTTPError(503, 'Service Unavailable', 'POST', 'https://discord.com/api/v10/interactions/9/MA_THAO_TAC/callback', request));
    expect(down).not.toMatch(secrets);
    expect(down).toContain('503');
  });

  it('stay private inside other errors, lists, rejected promises and at any depth', async () => {
    const rejected = Promise.reject(refused());
    rejected.catch(() => {});
    for (const value of [new Error('wrapped', { cause: refused() }), new AggregateError([refused()], 'many'), { error: refused() }, [refused()], rejected]) {
      expect(inspect(value, { depth: 10 })).not.toMatch(secrets);
    }
  });

  it('leave the error itself unchanged for the code that handles it', () => {
    const error = refused();
    inspect(error);
    expect(error).toMatchObject({ code: 50007, status: 403, url: webhook, requestBody: { json: request.body } });
    expect(inspect(new DiscordAPIError({ message: 'Unknown Message', code: 10008 }, 10008, 404, 'GET', 'https://discord.com/api/v10/channels/1', {})))
      .not.toContain('requestBody');
  });

  it('are loaded before anything else in the bot', () => {
    expect(fs.readFileSync('src/bootstrap.js', 'utf8').trimStart()).toMatch(/^import '\.\/utils\/privateDiscordErrors\.js';/);
  });
});
