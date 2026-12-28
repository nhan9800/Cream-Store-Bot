import './utils/privateDiscordErrors.js';
import { Client, Events, PermissionFlagsBits, REST, Routes } from 'discord.js';
import { assertRuntimeConfig, collectPaymentConfigIssues, config } from './config.js';
import { db, initDatabase } from './database/db.js';
import { backfillRefundLedger } from './services/refundLedgerService.js';
import { getClientOptions, loadCommands, registerInteractionHandler } from './events/interactionCreate.js';
import { startScheduler } from './services/schedulerService.js';
import { adoptStoreOneReminderRouting } from './services/reminderRoutingService.js';
import { startWebhookServer } from './services/webhookServer.js';
import { startPresenceRotation } from './services/presenceService.js';
import { startOtpAutoCheck } from './services/otpAutoCheckService.js';
import { backfillRecentDeliverySubscriptions } from './services/deliverySubscriptionService.js';
import {
  applySubscriptionProgressRepairOnce,
  markSubscriptionProgressRepairCleanupComplete,
  migrateSubscriptionMonthlyCycles,
  repairNetflixDeliveryStartDates,
} from './services/subscriptionService.js';
import {
  cleanupAdminRenewalMessagesForRepair,
  cleanupStaleAdminRenewalPanels,
} from './services/adminRenewalReminderService.js';
import {
  cleanupExpiredTranscripts,
  cleanupTranscriptArchiveStorage,
  migrateLegacyTranscriptsToGzip,
} from './services/transcriptService.js';
import { reconcileWalletPaidOrders } from './services/orderService.js';
import { resetLegacyWarrantyAgingStateOnce } from './services/adminOrderCenterService.js';

import { initErrorLogger } from './services/errorLogService.js';
import { autoSetupDiscountBoard } from './services/autoSetupDiscountBoardService.js';
import { isInternationalGuild, STORE_ONE_GUILD_ID, STORE_TWO_GUILD_ID } from './utils/locale.js';
import { localizeCommandsForInternationalStore } from './utils/internationalCommands.js';
import { initializeMusicPlayer } from './services/musicPlayerService.js';
import { installDiscordEmojiBoundary } from './utils/discordEmojiBoundary.js';
import { startCoreEmojiMaintenance, getCoreEmojiPackStatus } from './services/coreEmojiPackService.js';
import { refreshBotInterfaces } from './services/botInterfaceRefreshService.js';
import { pauseAutomaticMarketing } from './services/marketingPauseService.js';
import { supplierAutobuyRuntime } from './services/supplierAutobuyRuntime.js';
import { getSupplierOffers, supplierSalesConfigured, watchSupplierPricing, watchSupplierStock } from './services/supplierAutobuyCatalogService.js';
import { startSupplierAutobuyWorker } from './services/supplierAutobuyOrderService.js';
import { ensureSupplierAutobuyChannel } from './services/supplierAutobuyPanelService.js';
import { repairSupplierTicketOrderNotices, startSupplierTicketNoticeMaintenance } from './services/supplierAutobuyTicketNoticeService.js';
import { repairSupplierPaymentNotices, startSupplierPaymentNoticeMaintenance } from './services/supplierAutobuyPaymentNoticeService.js';
import { runShopRelaunchRelease } from './services/shopRelaunchReleaseService.js';
import { runCompactSaleRelease } from './services/compactSaleReleaseService.js';
import { installDiscordRateLimitHealth } from './services/discordRateLimitHealthService.js';
import { installDiscordSafetyBoundary, startDiscordSafetyMonitor } from './services/discordSafetyService.js';
import { runDopermindCatalogReview } from './services/dopermindCatalogReview20261114.js';
import { runNitroPriceUpdate } from './services/nitroPriceUpdateService.js';
import { startVinhDanhMaintenance } from './services/vinhDanhService.js';

function commandDefinitions(commands) {
  const found = [...commands.values()].filter(command =>
    (!command.bookingOnly || String(config.guildId) === STORE_TWO_GUILD_ID)
    && (!command.storeOnly || String(config.guildId) === STORE_ONE_GUILD_ID));
  const base = found.map(command => command.data.toJSON());
  if (!isInternationalGuild(config.guildId)) return base;
  // Keep the Cenar Booking UI in Vietnamese, including the slash command descriptions.
  return [
    ...localizeCommandsForInternationalStore(found.filter(command => !command.bookingOnly).map(command => command.data.toJSON())),
    ...found.filter(command => command.bookingOnly).map(command => command.data.toJSON()),
  ];
}

export async function buildClient({ serveStartupReads = false, connect = false, onListening } = {}) {
  initDatabase();
  console.log('[MARKETING-PAUSE]', JSON.stringify(pauseAutomaticMarketing()));
  const adminOrderAgingMigration = resetLegacyWarrantyAgingStateOnce();
  console.log(`[ADMIN-ORDER-AGING-MIGRATION] changed=${adminOrderAgingMigration.changed} skipped=${adminOrderAgingMigration.skipped}`);
  try {
    const refundBackfill = backfillRefundLedger(db);
    console.log(`[REFUND-LEDGER] backfilled=${refundBackfill}`);
  } catch (error) {
    console.error('[REFUND-LEDGER] backfill failed:', error.code || error.name);
  }
  const walletReconciliation = reconcileWalletPaidOrders();
  console.log(`[WALLET-RECONCILIATION] scanned=${walletReconciliation.scanned} repaired=${walletReconciliation.repaired.length}`);
  for (const repaired of walletReconciliation.repaired) {
    console.log(`[WALLET-RECONCILIATION] restored=${repaired.orderCode} ledger=${repaired.walletTransactionId}`);
  }
  const transcriptMigration = migrateLegacyTranscriptsToGzip();
  console.log(`[TRANSCRIPT-MIGRATION] scanned=${transcriptMigration.scanned} migrated=${transcriptMigration.migrated} saved=${transcriptMigration.bytesSaved}`);
  const transcriptCleanup = cleanupExpiredTranscripts();
  const archiveCleanup = cleanupTranscriptArchiveStorage();
  console.log(`[TRANSCRIPT-CLEANUP] legacyScanned=${transcriptCleanup.scanned} legacyRemoved=${transcriptCleanup.removed} expired=${archiveCleanup.expired} cacheRemoved=${archiveCleanup.cacheRemoved}`);
  const subscriptionMigration = migrateSubscriptionMonthlyCycles();
  console.log(`[SUBSCRIPTION-MIGRATION] scanned=${subscriptionMigration.scanned} normalized=${subscriptionMigration.normalized} needsReview=${subscriptionMigration.needsReview} history=${subscriptionMigration.historyCreated}`);
  const netflixDateRepair = repairNetflixDeliveryStartDates();
  console.log(`[NETFLIX-DATE-REPAIR] scanned=${netflixDateRepair.scanned} repaired=${netflixDateRepair.repaired.length}`);
  for (const repaired of netflixDateRepair.repaired) {
    console.log(`[NETFLIX-DATE-REPAIR] order=${repaired.orderCode} oldExpiry=${repaired.previousExpiryAt} newExpiry=${repaired.expiryAt}`);
  }
  const subscriptionBackfill = backfillRecentDeliverySubscriptions({ lookbackDays: 3650 });
  console.log(`[SUBSCRIPTION-SYNC] scanned=${subscriptionBackfill.scanned} created=${subscriptionBackfill.created} skipped=${subscriptionBackfill.skipped} failed=${subscriptionBackfill.failed.length}`);
  for (const failure of subscriptionBackfill.failed) {
    console.error(`[SUBSCRIPTION-SYNC] ${failure.orderCode}: ${failure.error}`);
  }
  const ownerConfirmedRepairMigrationId = '2026-09-04-cr615637-restore-nitro-cycle-3-of-6';
  const ownerConfirmedRenewalRepair = applySubscriptionProgressRepairOnce({
    migrationId: ownerConfirmedRepairMigrationId,
    orderCode: 'CR_615637',
    fulfilledMonths: 6,
    note: 'Chủ shop xác nhận Nitro gia hạn 2 tháng/kỳ: khách đã hoàn tất kỳ 3/6 (6/12 tháng) và chưa tới kỳ 4.',
  });
  console.log(`[SUBSCRIPTION-PROGRESS-REPAIR] order=${ownerConfirmedRenewalRepair.orderCode} skipped=${Boolean(ownerConfirmedRenewalRepair.skipped)} changed=${Boolean(ownerConfirmedRenewalRepair.changed)} next=${ownerConfirmedRenewalRepair.nextRenewalAt || 'unchanged'}`);

  // All database migrations, reconciliations and retention checks are complete.
  // Let the site read the catalog and check its session while the gateway connects.
  if (serveStartupReads) {
    await startWebhookServer(null, { startupReadsOnly: true });
    onListening?.();
    console.log('[BOOT] Storefront reads available after %d ms', Math.round(process.uptime() * 1000));
  }
  const client = new Client(getClientOptions());
  global.discordClient = client;
  installDiscordEmojiBoundary(client);
  let ticketOwner;
  installDiscordSafetyBoundary(client, {
    applicationId: config.clientId,
    findTicketOwner: (guildId, channelId) => {
      ticketOwner ??= db.prepare(`SELECT customer_id FROM tickets
        WHERE guild_id = ? AND channel_id = ? AND status = 'OPEN' ORDER BY id DESC LIMIT 1`);
      return ticketOwner.get(guildId, channelId)?.customer_id;
    },
  });

  installDiscordRateLimitHealth(client, { guildId: config.guildId, envFile: process.env.ENV_FILE });
  initErrorLogger(client);
  // The gateway handshake can overlap command imports, but neither operation
  // alone permits processing an interaction or opening the write routes.
  // Defer login one microtask so all synchronous listeners are installed first.
  const startup = Promise.all([
    loadCommands(),
    connect ? Promise.resolve().then(() => client.login(config.botToken)) : undefined,
  ]).then(([loaded]) => {
    client.salesCommands = loaded;
    return loaded;
  });
  // Early events fail closed. The caller still receives the original failure.
  const available = startup.catch(() => null);
  registerInteractionHandler(client, available);

  client.once(Events.ClientReady, async (readyClient) => {
    const commands = client.salesCommands ?? await available;
    if (!commands) return;
    console.log(`[READY] Logged in as ${readyClient.user.tag}`);
    console.log(`[READY] Loaded ${commands.size} slash commands`);

    startPresenceRotation(readyClient);
    try {
      await startWebhookServer(readyClient);
      console.log('[BOOT] Discord + HTTP ready after %d ms', Math.round(process.uptime() * 1000));
    } catch (error) {
      // A port collision means another launcher/store process is already
      // serving this instance. Staying logged in would create two Discord bot
      // sessions with the same token, so fail this child fast and let the
      // supervisor recover cleanly.
      console.error(`[WEBHOOK] Không thể mở HTTP server trên cổng ${config.httpPort}:`, error);
      readyClient.destroy();
      setTimeout(() => process.exit(1), 50).unref();
      return;
    }
    // Defer optional FFmpeg/extractor setup until the store is online.
    void initializeMusicPlayer(readyClient).catch(() => null);
    const discordSafety = await startDiscordSafetyMonitor(readyClient);
    if (config.supportToWarrantyEnabled) {
      void import('./services/supportWarrantyTransferService.js')
        .then(({ resumeWarrantyTransfers }) => resumeWarrantyTransfers(readyClient))
        .catch(() => console.warn('[SUPPORT-WARRANTY] Không thể tiếp tục chuyển ticket.'));
    }
    console.log('[DISCORD-SAFETY]', JSON.stringify(discordSafety));
    // Probe from this hosting process only after it owns the HTTP port. The
    // runtime restricts credentials to Store 1 and never submits a purchase.
    // Supplier downtime must not block commerce or Discord startup.
    const separateSupplierSources = config.guildId === STORE_ONE_GUILD_ID && process.env.ENV_FILE === '.env';
    if (separateSupplierSources) {
      // Independent of supplier probes, funds, purchase flags and fulfillment
      // latency. Local paid-notice repair never polls PayOS or buys a product.
      try { startSupplierPaymentNoticeMaintenance(readyClient, { limit: 3 }); repairSupplierPaymentNotices(readyClient, { limit: 3 }); }
      catch { console.warn('[SUPPLIER-PAYMENT-NOTICE] MAINTENANCE_PENDING'); }
      // Same catalog, orders and payments, shown in Telegram. Off without its own token.
      void import('./telegram/index.js').then(({ startTelegramShop }) => startTelegramShop(readyClient))
        .catch(() => console.warn('[TELEGRAM-SHOP] START_FAILED'));
    }
    const activeSupplierProvider = process.env.SUPPLIER_AUTOBUY_PROVIDER || 'daiphuc';
    const supplierProviders = separateSupplierSources ? ['cdkvietnam', 'dopermind'] : [activeSupplierProvider];
    const supplierSnapshots = new Map();
    let supplierWorker;
    const supplierSalesSetup = Promise.all(supplierProviders.map(async provider => {
      const runtime = separateSupplierSources ? supplierAutobuyRuntime.forProvider(provider) : supplierAutobuyRuntime;
      let snapshot;
      try {
        snapshot = await runtime.start({ guildId: config.guildId, envFile: process.env.ENV_FILE, provider,
          apiKey: provider === 'dopermind' ? process.env.DOPERMIND_API_KEY
            : provider === 'cdkvietnam' ? process.env.CDKVIETNAM_API_KEY : process.env.DAIPHUC_PARTNER_API_KEY });
      } catch {
        console.warn('[SUPPLIER-AUTOBUY] STARTUP_PROBE_FAILED');
        supplierSnapshots.set(provider, null);
        return null;
      }
      try {
        if (supplierSalesConfigured(process.env, config.guildId, provider)) {
          const catalog = await getSupplierOffers({ provider });
          watchSupplierPricing(provider);
          watchSupplierStock(provider);
          if (provider === 'dopermind') runDopermindCatalogReview(readyClient, {
            guildId: config.guildId, envFile: process.env.ENV_FILE,
          });
          supplierWorker ||= startSupplierAutobuyWorker(readyClient);
          const worker = await supplierWorker;
          snapshot = runtime.setSalesEnabled(worker.workerRunning === true && catalog.offers.some(offer => offer.available));
        }
      } catch {
        console.warn('[SUPPLIER-AUTOBUY] SALES_NOT_READY');
        snapshot = runtime.setSalesEnabled(false);
      }
      supplierSnapshots.set(provider, snapshot);
      return snapshot;
    })).then(snapshots => supplierSnapshots.get(activeSupplierProvider) || snapshots[0]);

    // Chỉ một tiến trình giữ được cổng HTTP production mới được chạy
    // scheduler. Điều này loại bỏ cửa sổ vài giây mà một bot trùng phiên có
    // thể gửi reminder trước khi bị cơ chế khóa launcher dừng lại.
    adoptStoreOneReminderRouting(config.guildId);
    startScheduler(readyClient);
    startOtpAutoCheck(readyClient);

    // Restore the owned application icon set independently of slow optional
    // setup. Partial uploads/Discord failures retry; commerce stays available.
    const iconSetup=startCoreEmojiMaintenance(readyClient,{guildId:config.guildId,afterSync:refreshBotInterfaces});
    // The internal queue must be available even while a supplier check is slow.
    if (String(config.guildId) === STORE_ONE_GUILD_ID) {
      setTimeout(() => {
        if (!readyClient.isReady()) return;
        import('./services/nitroBoard.js').then(m => m.syncNitroBoard(readyClient))
          .catch(error => console.warn('[NITRO-BOARD]', error.code || error.name));
      }, 30000).unref();
    }
    // Calendar rollover must not wait for payment reconciliation, backups or
    // optional interface refreshes. The timer waits for usable custom icons.
    startVinhDanhMaintenance(readyClient, {
      isReady: () => getCoreEmojiPackStatus(readyClient).status === 'ready',
    });
    if (separateSupplierSources) void iconSetup.then(() => runNitroPriceUpdate(readyClient))
      .catch(() => console.warn('[NITRO-PRICE-UPDATE] UPDATE_PENDING'));
    void iconSetup.then(() => runShopRelaunchRelease(readyClient))
      .catch(() => console.warn('[SHOP-RELAUNCH] RELEASE_FAILED'));
    void iconSetup.then(() => runCompactSaleRelease(readyClient))
      .catch(() => console.warn('[COMPACT-SALE] RELEASE_FAILED'));
    // Recover the already-created customer tickets without creating orders,
    // payment links or supplier purchases. Optional repair never blocks startup.
    if (separateSupplierSources) void iconSetup.then(async () => {
      if (getCoreEmojiPackStatus(readyClient).status !== 'ready') return;
      startSupplierTicketNoticeMaintenance(readyClient, {
        guildId: config.guildId, envFile: process.env.ENV_FILE, limit: 25,
      });
      const repaired = await repairSupplierTicketOrderNotices(readyClient, {
        guildId: config.guildId, envFile: process.env.ENV_FILE, limit: 25,
      });
      console.log('[SUPPLIER-TICKET-REPAIR]', JSON.stringify(repaired));
    }).catch(() => console.warn('[SUPPLIER-TICKET-REPAIR] REPAIR_FAILED'));
    // The owner requested this dedicated channel. Persist and reuse its one
    // panel; other marketing and price-board publication stays paused.
    void Promise.all([supplierSalesSetup, iconSetup]).then(async ([snapshot]) => {
      if (getCoreEmojiPackStatus(readyClient).status !== 'ready') return;
      if (separateSupplierSources) {
        const results = await Promise.all(supplierProviders.map(provider => ensureSupplierAutobuyChannel(readyClient, {
          guildId: config.guildId, envFile: process.env.ENV_FILE,
          snapshot: supplierSnapshots.get(provider), provider,
        })));
        for (let index = 0; index < results.length; index++) {
          console.log('[SUPPLIER-STOREFRONT]', JSON.stringify({ provider: supplierProviders[index], ...results[index] }));
        }
        return results;
      }
      return ensureSupplierAutobuyChannel(readyClient, {
        guildId: config.guildId, envFile: process.env.ENV_FILE, snapshot,
      });
    }).catch(() => console.warn('[SUPPLIER-AUTOBUY] PANEL_SETUP_FAILED'));
    void iconSetup.then(() => import('./services/storeForumAdoptionService.js'))
      .then(({ adoptStoreForums }) => adoptStoreForums(readyClient))
      .catch(error => console.error('[FORUM-ADOPTION]', error.message));

    // Start publication as soon as this process owns the HTTP port. It must
    // not wait for optional marketing, admin or warranty Discord operations,
    // and a slow/failing publication must not block commerce startup either.
    void import('./services/autoSetupPriceBoardService.js')
      .then(async ({ autoSetupPriceBoard }) => {
        await iconSetup;
        if (getCoreEmojiPackStatus(readyClient).status!=='ready') return;
        const { startPriceMonitor } = await import('./services/priceSync.js');
        startPriceMonitor(readyClient);
        const { startRetailWorker } = await import('./services/retailSync.js');
        startRetailWorker(readyClient);
        return autoSetupPriceBoard(readyClient,{targetGuildId:config.guildId});
      })
      .catch((error) => {
        const code = String(error?.code || error?.status || error?.name || 'PUBLICATION_FAILED')
          .replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40);
        console.error(`[AUTO-SETUP-PRICE] Không thể khởi động đồng bộ bảng giá: ${code}`);
      });

    if (ownerConfirmedRenewalRepair.cleanupPending && ownerConfirmedRenewalRepair.subscriptionId) {
      const cleanup = await cleanupAdminRenewalMessagesForRepair(readyClient, {
        subscriptionId: ownerConfirmedRenewalRepair.subscriptionId,
        orderCode: ownerConfirmedRenewalRepair.orderCode,
        channelId: ownerConfirmedRenewalRepair.staleReminder?.channelId,
      }).catch((error) => ({ scanned: 0, deleted: [], error: error.message }));
      console.log(`[SUBSCRIPTION-REMINDER-CLEANUP] order=${ownerConfirmedRenewalRepair.orderCode} scanned=${cleanup.scanned || 0} deleted=${cleanup.deleted?.length || 0}${cleanup.error ? ` error=${cleanup.error}` : ''}`);
      if (!cleanup.error && !cleanup.reason) {
        markSubscriptionProgressRepairCleanupComplete(ownerConfirmedRepairMigrationId, cleanup.deleted);
      }
    }
    const stalePanelCleanup = await cleanupStaleAdminRenewalPanels(readyClient)
      .catch((error) => ({ scanned: 0, deleted: [], reset: [], error: error.message }));
    console.log(`[SUBSCRIPTION-PANEL-SWEEP] scanned=${stalePanelCleanup.scanned || 0} deleted=${stalePanelCleanup.deleted?.length || 0} reset=${stalePanelCleanup.reset?.length || 0}${stalePanelCleanup.error ? ` error=${stalePanelCleanup.error}` : ''}`);

    // Probe Store 1 once per process start so production can distinguish a
    // configured key from a key that Google actually accepts. This never posts
    // to Discord and deliberately logs no response content or credential data.
    if (process.env.ENV_FILE === '.env') {
      import('./services/aiService.js')
        .then(({ probeConfiguredAiProvider }) => probeConfiguredAiProvider())
        .then((probe) => {
          if (probe.ok) {
            console.log(`[AI-PROBE] provider=${probe.provider} model=${probe.model} status=ready`);
          } else {
            console.warn(`[AI-PROBE] provider=${probe.provider || 'none'} status=failed code=${probe.code}`);
          }
        })
        .catch((error) => {
          const code = String(error?.status || error?.code || error?.name || 'REQUEST_FAILED')
            .replace(/[^A-Za-z0-9_-]/g, '_')
            .slice(0, 40);
          console.warn(`[AI-PROBE] provider=unknown status=failed code=${code}`);
        });
    }

    // Đồng bộ bảng giá im lặng; bài hằng ngày mới thông báo @everyone.
    if (String(config.guildId) === STORE_ONE_GUILD_ID) {
      try {
        const { publishPromotionBoard } = await import('./campaigns/promotionBoard2026.js');
        const promotionBoard = await publishPromotionBoard(readyClient);
        console.log(`[PROMOTION-BOARD] campaign=STORY-FLASH-SALE status=${promotionBoard.status} messages=${promotionBoard.messages?.length || 0} deletedOld=${promotionBoard.deletedOldMessages || 0} removedEmojis=${promotionBoard.removedEventEmojis?.length || 0}`);

        const { publishProfileEffectGiveaway } = await import('./campaigns/profileEffectGiveaway2026.js');
        const profileGiveaway = await publishProfileEffectGiveaway(readyClient);
        console.log(`[PROFILE-EFFECT-GIVEAWAY] action=${profileGiveaway.action} message=${profileGiveaway.messageId} proofChannel=${profileGiveaway.proofChannelId}`);

        const { refreshBoostPanel } = await import('./services/boostServerService.js');
        const boostPanel = await refreshBoostPanel(readyClient, STORE_ONE_GUILD_ID);
        console.log(`[BOOST-PANEL] status=${boostPanel?.status || 'unknown'} message=${boostPanel?.messageId || 'none'}`);
      } catch (error) {
        console.error('[PROMOTION-BOARD] Không thể đồng bộ Story Flash Sale/giveaway:', error);
      }
    }

    // Slash-command definitions live in Discord, not in the running process.
    // Republish them on every production restart so newly added options (for
    // example so_ngay on /order) always match the deployed source.
    try {
      const commandData = commandDefinitions(commands);
      const rest = new REST({ version: '10' }).setToken(config.botToken);
      await rest.put(Routes.applicationGuildCommands(config.clientId, config.guildId), { body: commandData });
      console.log(`[COMMANDS] Published ${commandData.length} guild commands from the active source revision.`);
    } catch (error) {
      console.error('[COMMANDS] Failed to publish guild commands:', error);
    }

    await autoSetupDiscountBoard(readyClient);

    import('./services/roleService.js').then(({ syncCustomerActivityRoles }) => {
      syncCustomerActivityRoles(readyClient)
        .then((result) => console.log(`[PATRON-SYNC] scanned=${result.scanned} synced=${result.synced} skipped=${result.skipped}`))
        .catch((error) => console.error('[PATRON-SYNC] Failed:', error));
    }).catch((error) => console.error('[PATRON-SYNC] Failed to load role service:', error));

    // Đồng bộ mapping emoji trước khi dựng lại panel để Components V2 luôn dùng
    // đúng tên cenar_<ten> và không render literal :emoji_name:.
    try {
      const { autoSyncGuildEmojis } = await import('./services/emojiService.js');
      for (const guild of readyClient.guilds.cache.values()) {
        await guild.emojis.fetch().catch(() => null);
        if (guild.id === STORE_ONE_GUILD_ID && config.guildId === STORE_ONE_GUILD_ID) {
          try {
            const { syncYoutubeGuideEmojis } = await import('../scripts/sync-youtube-guide-emojis.js');
            const syncedYoutube = await syncYoutubeGuideEmojis(guild);
            const createdYoutube = syncedYoutube.filter((item) => item.status === 'created').length;
            if (createdYoutube) console.log(`[EMOJI-YOUTUBE] Created ${createdYoutube} refreshed YouTube emoji(s) in ${guild.name}`);
          } catch (error) {
            console.warn(`[EMOJI-YOUTUBE] Sync skipped for ${guild.name}: ${error.message}`);
          }
        }
        const result = autoSyncGuildEmojis(guild);
        console.log(`[EMOJI-SYNC] Synced ${result.syncedCount} emojis for guild: ${guild.name}`);
      }

      const { autoSetupPartnerAndCtv } = await import('./services/autoSetupService.js');
      await autoSetupPartnerAndCtv(readyClient);
      if (isInternationalGuild(config.guildId)) {
        const { BOOKING_APP_ID, bookingPortal, markBookingOperationsReady, setupBookingStore } = await import('./services/bookingStoreSetupService.js');
        void setupBookingStore(readyClient, config.guildId)
          .then(async result => {
            console.log('[BOOKING-SETUP]', result);
            const portal = bookingPortal(readyClient);
            if (!portal || readyClient.user?.id !== BOOKING_APP_ID) return;
            const [{ createBookingLedger }, { createBookingVoiceTick }, { registerBookingCommunity }] = await Promise.all([
              import('./services/bookingLedgerService.js'), import('./services/bookingVoiceService.js'), import('./events/bookingCommunityEvents.js'),
            ]);
            const ledger = createBookingLedger(db);
            const tick = createBookingVoiceTick({ db, ledger, onError: code => console.warn('[BOOKING-VOICE]', code) });
            const guild = readyClient.guilds.cache.get(STORE_TWO_GUILD_ID);
            const run = () => { void tick(guild, portal.voiceCategory).catch(error => console.warn('[BOOKING-VOICE]', error.code || error.name)); };
            registerBookingCommunity(readyClient);
            const { refreshPublishedBookingProfileLayouts } = await import('./services/bookingProfilePublication.js');
            const refresh = await refreshPublishedBookingProfileLayouts({ guild, portal, db: db }).catch(error => ({ failed: [error.code || error.name] }));
            console.log(`[BOOKING-PROFILES] updated=${refresh.updated || 0} skipped=${refresh.skipped || 0} failed=${refresh.failed?.length || 0}`);
            run();
            setInterval(run, 30_000).unref();
            markBookingOperationsReady(readyClient, {
              voicePermissions: Boolean(guild?.members.me?.permissions.has([
                PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageRoles, PermissionFlagsBits.MoveMembers,
              ])),
              payosEnabled: process.env.BOOKING_PAYOS_ENABLED === 'true' && config.paymentProvider === 'PAYOS'
                && collectPaymentConfigIssues().length === 0,
            });
          })
          .catch(error => console.error('[BOOKING-SETUP]', error.code || error.message));
      }

      // Promotion and terms channels are Store 1 campaigns. Store 2 has its
      // own international price board and does not belong to these guild IDs.
      if (String(config.guildId) === STORE_ONE_GUILD_ID) {
        const { publishTermsBoard, publishGeminiTermsAddendum } = await import('./campaigns/termsBoard2026.js');
        await publishTermsBoard(readyClient)
          .then(board => console.log(`[TERMS-BOARD] status=${board.status} message=${board.messageId} removed=${board.removed}`))
          .catch(error => console.error('[TERMS-BOARD]', error.code ?? error.name));
        // Rewards `/referral` promises, paid into the shop wallet once the friend's first order is settled.
        const { settleFriendRewards } = await import('./services/commissionService.js');
        const settle = () => { try { settleFriendRewards(); } catch (error) { console.error('[REFERRAL]', error.code || error.name); } };
        settle();
        setInterval(settle, 30 * 60_000).unref();
        await publishGeminiTermsAddendum(readyClient)
          .then(messageId => console.log(`[GEMINI-TERMS] message=${messageId}`))
          .catch(error => console.error('[GEMINI-TERMS]', error.code || error.message));
      } else {
        console.log(`[PROMOTION-BOARD] status=skipped guild=${config.guildId} reason=store2-international`);
        console.log(`[TERMS-BOARD] status=skipped guild=${config.guildId} reason=store2-international`);
      }

      if (String(config.guildId) === STORE_ONE_GUILD_ID) {
        try {
          const { publishCustomServicesLaunch } = await import('./campaigns/customServicesLaunch2026.js');
          const customServices = await publishCustomServicesLaunch(readyClient);
          console.log(`[CUSTOM-SERVICES] status=${customServices.status} message=${customServices.messageId} removed=${customServices.removed}`);
        } catch (error) {
          console.error('[CUSTOM-SERVICES] Campaign setup failed:', error?.message);
        }
      }

      const { reconcileRecentCtvOrderLogs } = await import('./services/ctvOrderLogService.js');
      for (const guild of readyClient.guilds.cache.values()) {
        try {
          const ctvLogs = await reconcileRecentCtvOrderLogs(readyClient, guild.id);
          console.log(`[CTV-ORDER-LOG] guild=${guild.id} scanned=${ctvLogs.scanned} linked=${ctvLogs.linked} updated=${ctvLogs.updated} eligible=${ctvLogs.eligibleOrders} backfilled=${ctvLogs.backfilled} failed=${ctvLogs.failed} missing=${ctvLogs.missingOrders}`);
        } catch (error) {
          console.error(`[CTV-ORDER-LOG] guild=${guild.id} reconciliation failed:`, error);
        }
      }

      const { autoSetupCardChannel } = await import('./services/autoSetupCardService.js');
      await autoSetupCardChannel(readyClient);

      const { autoRefreshOtpPanel } = await import('./services/autoSetupOtpService.js');
      await autoRefreshOtpPanel(readyClient);

      const { publishPremiumProductsForGuild } = await import('./services/premiumProductSetupService.js');
      for (const guild of readyClient.guilds.cache.values()) {
        await publishPremiumProductsForGuild(guild);
      }

      const { refreshOpenWarrantyActionPanels } = await import('./services/warrantyService.js');
      const warrantyActions = await refreshOpenWarrantyActionPanels(readyClient);
      console.log(`[WARRANTY-ACTIONS] scanned=${warrantyActions.scanned} published=${warrantyActions.published} current=${warrantyActions.current} missing=${warrantyActions.missingChannels}`);

      const { refreshAdminOrderCenter, refreshExistingAdminAgingReminderCards } = await import('./services/adminOrderCenterService.js');
      const storeOneGuild = readyClient.guilds.cache.get(config.storeOneGuildId);
      if (storeOneGuild) {
        const adminCenter = await refreshAdminOrderCenter(storeOneGuild, { force: true });
        if (adminCenter) console.log(`[ADMIN-ORDER-CENTER] Ready in #${adminCenter.channel.name}`);
        const compactCards = await refreshExistingAdminAgingReminderCards(storeOneGuild);
        console.log(`[ADMIN-ORDER-CENTER] Cards scanned=${compactCards.scanned} updated=${compactCards.updated} deleted=${compactCards.deleted || 0} failed=${compactCards.failed} skipped=${compactCards.skipped}`);
      }
    } catch (error) {
      console.error('[AUTO-SETUP] Không thể đồng bộ emoji/panel:', error);
    }

    // Warranty reconciliation is intentionally isolated from optional
    // marketing/admin panels. A failure in any other auto-setup must not stop
    // existing YouTube warranty tickets from receiving their Gmail form.
    try {
      const { syncYoutubeWarrantyClaimsAcrossGuilds } = await import('./services/youtubeWarrantyClaimService.js');
      const youtubeWarranty = await syncYoutubeWarrantyClaimsAcrossGuilds(readyClient, { guildIds: [config.guildId] });
      console.log(`[YOUTUBE-WARRANTY] scanned=${youtubeWarranty.scanned} created=${youtubeWarranty.created} published=${youtubeWarranty.published} current=${youtubeWarranty.current} missing=${youtubeWarranty.missingChannels} skipped=${youtubeWarranty.skipped} failed=${youtubeWarranty.failed}`);
    } catch (error) {
      console.error('[YOUTUBE-WARRANTY] Không thể đồng bộ form bảo hành:', error);
    }

    // Khởi tạo Invite Tracker (Cache link mời)
    import('./services/inviteTrackerService.js').then(({ initInviteCache, handleInviteCreate, handleInviteDelete }) => {
      initInviteCache(readyClient).catch(err => console.error('[INVITE-TRACKER] Init error:', err));
      readyClient.on('inviteCreate', invite => handleInviteCreate(invite));
      readyClient.on('inviteDelete', invite => handleInviteDelete(invite));
    }).catch(err => console.error('Failed to import inviteTrackerService', err));

    // Remove legacy auto-created giveaways. Manual /giveaway events are preserved.
    import('./services/giveawayService.js').then(({ cancelBotHostedGiveaways }) => {
      cancelBotHostedGiveaways(readyClient).catch(err => {
        console.log(`[GIVEAWAY] Failed to cancel legacy automatic giveaway: ${err.message}`);
      });
    }).catch(err => console.error('Failed to import giveawayService', err));

    // Gửi thông báo bảng giá (Đã gửi xong, tắt auto-run mỗi lần restart để tránh gửi lặp lại thông báo)
    /*
    const ANNOUNCE_CHANNEL_ID = '1514598369597587546';
    setTimeout(async () => { ... }, 8000);
    */

  }); // end client.once ClientReady

  const attach = (module) => {
    client.on(module.name, async (...args) => {
      if (!client.salesCommands && !await available) return;
      return module.execute(...args);
    });
  };
  import('./events/messageCreate.js').then(attach).catch(err => console.error('Failed to load messageCreate event', err));
  import('./events/guildMemberAdd.js').then(attach).catch(err => console.error('Failed to load guildMemberAdd event', err));
  import('./events/guildMemberRemove.js').then(attach).catch(err => console.error('Failed to load guildMemberRemove event', err));

  try {
    await startup;
  } catch (error) {
    try { await client.destroy(); } catch { /* preserve the startup error */ }
    throw error;
  }
  return client;
}

export async function startBot({ onListening } = {}) {
  assertRuntimeConfig();
  return buildClient({ serveStartupReads: process.env.IS_CHILD_BOT === 'true', connect: true, onListening });
}

export async function deployCommands() {
  if (!config.botToken || !config.clientId || !config.guildId) {
    throw new Error('Thiếu BOT_TOKEN, CLIENT_ID hoặc GUILD_ID để deploy slash command.');
  }

  initDatabase();

  const commands = await loadCommands();
  const commandData = commandDefinitions(commands);

  const rest = new REST({ version: '10' }).setToken(config.botToken);
  await rest.put(Routes.applicationGuildCommands(config.clientId, config.guildId), {
    body: commandData,
  });

  return commandData.length;
}
