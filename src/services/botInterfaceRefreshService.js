import { config } from '../config.js';
import { autoSetupPriceBoard } from './autoSetupPriceBoardService.js';
import { refreshBoostPanel } from './boostServerService.js';
import { startHistoricalBoostPresentationRepair } from './historicalBoostPresentationRepairService.js';
import { getCoreEmojiPackStatus } from './coreEmojiPackService.js';
import { refreshMembershipPresentation } from './membershipPresentationService.js';

const summaries=new WeakMap();
const priceArtwork=new WeakMap();
const completedPanel=new WeakMap();
export function getBotInterfaceRefreshStatus(client) {
  return summaries.get(client) || {status:'not_started'};
}
export async function refreshBotInterfaces(client) {
  summaries.set(client,{status:'in_progress'});
  let issue = 'HISTORY';
  try {
    // The log channel can still be repaired when a removed public panel or
    // catalog channel requires operational recovery.
    startHistoricalBoostPresentationRepair(client,{guildId:config.guildId});
    const artwork=getCoreEmojiPackStatus(client).created || 0;
    issue = 'PRICE_BOARD';
    const products=await autoSetupPriceBoard(client,{
      targetGuildId:config.guildId,force:priceArtwork.get(client)!==artwork,
    });
    if (!products.length || products.some(result=>!['published','current','paused'].includes(result.status))) throw new Error('PRICE_BOARD_REFRESH_FAILED');
    // A failed Boost panel must not republish an already refreshed catalog on
    // every retry. New icon uploads still require one new catalog refresh.
    priceArtwork.set(client,artwork);
    issue = 'BOOST_PANEL';
    const previous = completedPanel.get(client);
    const panel = previous?.artwork === artwork ? previous.panel : await refreshBoostPanel(client,config.guildId);
    if (!['updated','not_configured'].includes(panel?.status)) {
      if (panel?.status === 'error' && /^\d{3,6}$/.test(panel.error)) issue = 'BOOST_' + panel.error;
      if (['guild_not_found','channel_not_found','message_not_found','message_not_owned','thread_unavailable'].includes(panel?.status)) {
        issue = 'BOOST_' + panel.status.toUpperCase();
      }
      throw new Error('BOOST_PANEL_REFRESH_FAILED');
    }
    completedPanel.set(client, {artwork, panel});
    // Membership permissions or artwork failures must not stop the existing
    // catalog and Boost repairs. Keep the whole job retryable afterwards.
    issue = 'MEMBERSHIP';
    await refreshMembershipPresentation(client);
    completedPanel.delete(client);
    const summary={status:'ready',priceBoard:products[0]?.status || 'not_configured',boostPanel:panel.status,updatedAt:new Date().toISOString()};
    summaries.set(client,summary);
    return summary;
  } catch {
    summaries.set(client,{status:'retry_required'});
    throw Object.assign(new Error('BOT_UI_REFRESH_FAILED'), { refreshIssue: issue });
  }
}
