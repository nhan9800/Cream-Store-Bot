import { Client } from 'discord.js';
import { expect, it } from 'vitest';
import { getClientOptions } from '../src/events/interactionCreate.js';

it('disables implicit mentions and enables bounded invalid-request diagnostics in the actual Discord client', async () => {
  const client = new Client(getClientOptions());
  try {
    expect(client.options.allowedMentions).toEqual({ parse: [], repliedUser: false });
    expect(client.rest.options.invalidRequestWarningInterval).toBe(50);
  } finally { await client.destroy(); }
});
