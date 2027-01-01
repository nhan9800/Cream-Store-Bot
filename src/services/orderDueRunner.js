import { MessageFlags } from 'discord.js';
import { STORE_ONE_GUILD_ID as STORE } from '../utils/locale.js';
import { getGuildConfig } from './guildConfigService.js';
import { buildDueWarning } from './orderDueCards.js';
import { promiseOrders, releaseWarnings, takeWarnings } from './orderDueDates.js';
import { STORE_ONE_REMINDER_CHANNEL_ID } from './reminderRoutingService.js';
import { restrictedToManagers } from './supplierAutobuyAlertService.js';

const EVERY = 10 * 60000;
/** Gives new paid orders their date and tells the managers which dates are close. Buyers are never messaged here. */
export function dueRunner({ db, client, now = Date.now, settings = getGuildConfig, warn = console.warn }) {
  let busy = false;
  return async function tick() {
    if (busy) return;
    busy = true;
    let rows = [];
    try {
      const time = now(), hour = new Date(time + 7 * 3600000).getUTCHours();
      promiseOrders(db, { now: time });
      const guild = client.guilds.cache.get(STORE);
      const channel = await guild?.channels.fetch(STORE_ONE_REMINDER_CHANNEL_ID).catch(() => null);
      if (!channel || !restrictedToManagers(channel, guild, settings(STORE)?.manager_role_id, client.user.id)) return;
      rows = takeWarnings(db, time);
      if (!rows.length) return;
      const card = buildDueWarning(rows);
      await channel.send({ ...card, flags: card.flags | (hour >= 22 || hour < 8 ? MessageFlags.SuppressNotifications : 0) });
    } catch (error) {
      // A numbered Discord error means nothing was posted, so the next round may try again.
      if (rows.length && Number.isSafeInteger(error?.code)) releaseWarnings(db, rows);
      warn('[ORDER-DUE] CHECK_REQUIRED', error?.code || error?.name);
    } finally { busy = false; }
  };
}

let timer = null;
export function startDueDates(db, client) {
  if (timer) return;
  timer = setInterval(dueRunner({ db, client }), EVERY);
  timer.unref();
}
export function stopDueDates() {
  clearInterval(timer);
  timer = null;
}
