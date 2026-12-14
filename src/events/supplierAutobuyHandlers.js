import { AttachmentBuilder, ActionRowBuilder, ChannelType, MessageFlags, ModalBuilder, PermissionFlagsBits, TextInputBuilder, TextInputStyle } from 'discord.js';
import { config } from '../config.js';
import { STORE_ONE_GUILD_ID } from '../utils/locale.js';
import { isManager } from '../utils/permissions.js';
import { supplierAutobuyRuntime } from '../services/supplierAutobuyRuntime.js';
import * as presentation from '../services/supplierAutobuyPanelService.js';
import { isSupplierAutobuyProductKey } from '../utils/supplierAutobuyIdentifiers.js';
import { isSupplierCategoryKey, resolveSupplierCategorySelection } from '../utils/supplierAutobuyCategory.js';
import { createSupplierSearches, historyPageSize, isOrderFilter, parseSupplierOrderCode, parseSupplierSearch } from '../utils/supplierAutobuyFinder.js';

const PREFIX = 'supplier-autobuy:';
const INVALID_PANEL = 'Bảng autobuy này không còn khả dụng. Vui lòng mở bảng mới nhất trong kênh autobuy của Cenar Store.';
const UNAVAILABLE = 'Chưa thể hiển thị thông tin autobuy. Vui lòng thử lại sau; chưa có đơn hàng hoặc thanh toán nào được tạo.';
const NO_MENTIONS = Object.freeze({ parse: [], users: [], roles: [], repliedUser: false });
const CUSTOMER_ID = /^\d{17,20}$/;
const QUOTE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ORDER_CODE = /^CN_\d{6,12}$/;
const INTEGER = /^(?:0|[1-9]\d{0,3})$/;
const HISTORY_ACTIONS = new Set(['orders','history','filter','lookup','lookupmodal','order','orderselect','delivery','cancel','void','ops']);
const PRIVATE_ACTIONS = new Set([...HISTORY_ACTIONS, 'page', 'category', 'select', 'qty', 'qtymodal', 'confirm', 'pay', 'editprice', 'pricemodal', 'find', 'findmodal', 'result']);
const TICKET_ACTIONS = new Set(['pay', 'order', 'delivery', 'cancel', 'void']);
const PRIVATE_VIEW_ACTIONS = new Set(['pay', 'page', 'category', 'select', 'orders', 'order', 'orderselect', 'cancel', 'void', 'ops', 'result', 'history', 'filter']);
const BROWSE_ACTIONS = new Set(['catalog', 'page', 'category', 'select', 'qtymodal', 'findmodal', 'result']);

async function replyInvalid(interaction) {
  if (interaction.deferred || interaction.replied) return;
  try { await interaction.reply({ content: INVALID_PANEL, flags: MessageFlags.Ephemeral, allowedMentions: NO_MENTIONS }); } catch { /* No public fallback. */ }
}

function isEphemeral(message) {
  try {
    return typeof message?.flags?.has === 'function' ? message.flags.has(MessageFlags.Ephemeral)
      : Boolean(BigInt(message?.flags?.bitfield ?? message?.flags ?? 0) & BigInt(MessageFlags.Ephemeral));
  } catch { return false; }
}

const sourceUserOf = message => message?.interactionMetadata?.user?.id ?? message?.interaction?.user?.id;
function botAuthoredMessage(interaction, owner, { ephemeralWebhook = false } = {}) {
  const message = interaction.message, botId = interaction.client?.user?.id;
  if (message?.author?.id !== botId) return false;
  if (!message.webhookId) return true;
  // Discord's own interaction replies are application webhooks. Admit only the
  // exact current app's private response with explicit customer provenance.
  return ephemeralWebhook && isEphemeral(message) && message.webhookId === botId && message.applicationId === botId
    && [interaction.applicationId, interaction.client?.application?.id].every(id => id == null || id === botId)
    && sourceUserOf(message) === owner;
}

function scopedOrigin(interaction) {
  if (interaction.guildId !== STORE_ONE_GUILD_ID || config.guildId !== STORE_ONE_GUILD_ID || process.env.ENV_FILE !== '.env') return null;
  const botId = interaction.client?.user?.id;
  if (!CUSTOMER_ID.test(botId || '')) return null;
  const matches = ['cdkvietnam', 'dopermind'].map(provider => ({ provider,
    panel: presentation.getSupplierAutobuyPanelHealth(provider),
  })).filter(({ provider, panel }) => (provider === 'cdkvietnam' || panel?.provider === provider)
    && (!panel?.provider || panel.provider === provider) && panel?.status === 'READY'
    && CUSTOMER_ID.test(panel.channelId || '') && CUSTOMER_ID.test(panel.messageId || '')
    && interaction.channelId === panel.channelId);
  return matches.length === 1 ? { ...matches[0], botId, kind: 'storefront' } : null;
}

function privateTicketChannel(interaction, owner, botId) {
  const channel = interaction.channel;
  if (channel?.id !== interaction.channelId || channel.guildId !== STORE_ONE_GUILD_ID || channel.type !== ChannelType.GuildText) return false;
  const everyone = channel.permissionOverwrites?.cache?.get(STORE_ONE_GUILD_ID);
  const customer = channel.permissionOverwrites?.cache?.get(owner);
  return everyone?.deny?.has(PermissionFlagsBits.ViewChannel) && customer?.allow?.has(PermissionFlagsBits.ViewChannel)
    && channel.permissionsFor?.(botId)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory]);
}

function ticketContextInput(interaction, owner, args) {
  return { guildId: interaction.guildId, channelId: interaction.channelId,
    messageId: interaction.message?.id, customerId: owner, orderCode: args[0], ephemeral: isEphemeral(interaction.message) };
}

function validTicketEnvelope(interaction, { action, owner, args }) {
  if (!TICKET_ACTIONS.has(action) || !validArguments(action, args) || interaction.isButton?.() !== true
    || interaction.guildId !== STORE_ONE_GUILD_ID || config.guildId !== STORE_ONE_GUILD_ID || process.env.ENV_FILE !== '.env'
    || !CUSTOMER_ID.test(owner || '') || interaction.user?.id !== owner) return false;
  const botId = interaction.client?.user?.id;
  const message = interaction.message, channel = interaction.channel;
  if (!CUSTOMER_ID.test(botId || '') || !CUSTOMER_ID.test(message?.id || '')
    || !botAuthoredMessage(interaction, owner, { ephemeralWebhook: true }) || !privateTicketChannel(interaction, owner, botId)) return false;
  const ephemeral = isEphemeral(message);
  const sourceUser = sourceUserOf(message);
  return !ephemeral || sourceUser === owner;
}

function validatedTicketOrigin(interaction, options, context) {
  if (!validTicketEnvelope(interaction, options)) return null;
  const { owner, args } = options, channel = interaction.channel, botId = interaction.client.user.id;
  if (!context || !['cdkvietnam', 'dopermind'].includes(context.provider) || context.orderCode !== args[0]
    || context.customerId !== owner || context.channelId !== interaction.channelId
    || (context.expectedTopic && context.expectedTopic !== channel.topic)
    || (context.categoryId && context.categoryId !== channel.parentId) || !privateTicketChannel(interaction, owner, botId)) return null;
  return { ...context, botId, kind: 'ticket' };
}

async function scopedTicketOrigin(interaction, options) {
  // Validate the local envelope before allowing a persisted-context lookup.
  if (!validTicketEnvelope(interaction, options)) return null;
  return validatedTicketOrigin(interaction, options, await options.getTicketContext(ticketContextInput(interaction, options.owner, options.args)));
}

function validPrivateOrigin(interaction, scope, owner, modal) {
  if (!CUSTOMER_ID.test(owner || '') || interaction.user?.id !== owner) return false;
  if (scope.kind === 'ticket') return !modal && botAuthoredMessage(interaction, owner, { ephemeralWebhook: true });
  if (modal) return interaction.isModalSubmit?.() === true && (!interaction.message || botAuthoredMessage(interaction, owner, { ephemeralWebhook: true }));
  if (!botAuthoredMessage(interaction, owner, { ephemeralWebhook: true }) || !isEphemeral(interaction.message)) return false;
  const sourceUser = sourceUserOf(interaction.message);
  return !sourceUser || sourceUser === owner;
}

function validArguments(action, args) {
  if (action === 'ops') return args.length === 2 && ['1', '7', 'review'].includes(args[0]) && INTEGER.test(args[1]);
  if (['orders','find','findmodal','lookup','lookupmodal','filter'].includes(action)) return args.length === 0;
  if (action === 'history') return args.length === 2 && isOrderFilter(args[0]) && INTEGER.test(args[1]);
  if (action === 'result') return args.length === 2 && QUOTE_ID.test(args[0]) && INTEGER.test(args[1]);
  if (action === 'page') return args.length === 2 && (INTEGER.test(args[0]) || isSupplierCategoryKey(args[0])) && INTEGER.test(args[1]);
  if (['select', 'category', 'orderselect'].includes(action)) return args.length === 0;
  if (['qty', 'qtymodal', 'editprice', 'pricemodal'].includes(action)) return args.length === 1 && isSupplierAutobuyProductKey(args[0]);
  if (action === 'confirm') return args.length === 1 && QUOTE_ID.test(args[0]);
  if (['order', 'delivery', 'cancel', 'void'].includes(action)) return args.length === 1 && ORDER_CODE.test(args[0]);
  return action === 'pay' && args.length === 2 && ORDER_CODE.test(args[0]) && ['payos', 'wallet'].includes(args[1]);
}

const dataContext = (interaction, provider) => ({ guildId: interaction.guildId, customerId: interaction.user.id, provider });
const safeText = value => typeof value === 'string' && value.length <= 200 ? value : '';
const inputError = code => Object.assign(new Error('Autobuy input is invalid.'), { code });
function errorCode(error) {
  try { return safeText(error?.code); } catch { return ''; }
}
function errorText(code) {
  if (code === 'INVALID_BUDGET') return 'Nhập giá tối đa bằng đồng, ví dụ 59000, 59.000đ hoặc 59k. Bỏ trống nếu không giới hạn giá.';
  if (code === 'INVALID_SEARCH') return 'Nhập tên gói hoặc thời hạn, ví dụ Spotify 1 tháng. Bạn cũng có thể chỉ nhập ngân sách.';
  if (code === 'SEARCH_EXPIRED') return 'Bộ lọc đã hết hạn. Bấm Tìm lại để xem các gói còn hàng với giá mới nhất.';
  if (code === 'INVALID_LOOKUP') return 'Nhập mã đơn dạng CN_123456 hoặc chỉ nhập phần số. Mỗi kênh tra cứu đơn riêng của nguồn đó.';
  if (code === 'INVALID_QUANTITY') return 'Số lượng hợp lệ từ 1 đến 10 sản phẩm. Vui lòng chọn lại số lượng trước khi xem báo giá.';
  if (code === 'TICKET_SCOPE_CHANGED') return 'Ticket đã đóng hoặc quyền truy cập thẻ đơn đã thay đổi. Vui lòng mở Đơn của tôi trong kênh AutoBuy để kiểm tra lại.';
  if (/QUOTE.*(?:EXPIRED|CHANGED)|PRICE_CHANGED|QUOTE_EXPIRED|QUOTE_CHANGED/.test(code)) return 'Báo giá đã hết hạn hoặc thay đổi. Vui lòng chọn lại sản phẩm và xác nhận giá mới; đơn đã thanh toán giữ nguyên số tiền được ghi nhận.';
  if (/STOCK|PRODUCT_UNAVAILABLE|PRODUCT_NOT_FOUND|NOT_AVAILABLE/.test(code)) return 'Gói vừa hết hàng hoặc tạm dừng bán. Vui lòng quay lại Danh mục để chọn gói khác.';
  if (code === 'SUPPLIER_UNFUNDED') return 'Đơn có thể đang chờ shop bổ sung nguồn. Nếu đã thanh toán, hệ thống ghi nhận khoản thanh toán và tự tiếp tục khi nguồn sẵn sàng. Bấm Kiểm tra đơn để theo dõi; không thanh toán lại.';
  if (code === 'PAYMENT_METHOD_LOCKED') return 'Đơn đã chọn một phương thức thanh toán. Vui lòng dùng phương thức đó hoặc bấm Kiểm tra đơn; tránh thanh toán lại qua phương thức khác.';
  if (['ORDER_NOT_PAYABLE', 'ORDER_CHANGED'].includes(code)) return 'Trạng thái đơn vừa thay đổi. Mở Đơn của tôi để kiểm tra trước khi thao tác tiếp.';
  if (code === 'PAYMENT_RECONCILIATION_REQUIRED') return 'Hóa đơn cũ cần cập nhật trạng thái. Bấm Kiểm tra đơn trước khi tiếp tục; không thanh toán lại bằng QR cũ.';
  if (/INSUFFICIENT.*BALANCE|WALLET.*(?:LOW|INSUFFICIENT)|INSUFFICIENT_FUNDS/.test(code)) return 'Số dư ví chưa đủ hoặc nguồn hàng chưa thể xử lý. Bạn có thể kiểm tra đơn, chọn phương thức thanh toán phù hợp hoặc tạo ticket hỗ trợ.';
  if (/NOT_READY|NOT_DELIVERED|DELIVERY_PENDING|DELIVERY_UNAVAILABLE|FULFILLMENT_PENDING|PAYMENT_REQUIRED|UNPAID/.test(code)) return 'Đơn chưa có hàng để nhận. Nếu đã thanh toán, hệ thống đang xử lý hoặc đối soát; bấm Kiểm tra đơn để xem trạng thái. Không cần tạo đơn mới cho cùng lần thanh toán.';
  if (/OWNER|CUSTOMER|ACCESS|FORBIDDEN|NOT_FOUND/.test(code)) return 'Không tìm thấy đơn hoặc báo giá thuộc tài khoản của bạn.';
  if (/PRICE|MARGIN|LOSS|BELOW|OVERRIDE/.test(code)) return 'Giá mới chưa hợp lệ hoặc thấp hơn ngưỡng bảo vệ của sản phẩm. Vui lòng kiểm tra lại trước khi cập nhật.';
  return 'Chưa thể hoàn tất thao tác này. Vui lòng kiểm tra đơn trước khi thử lại; shop giữ nguyên thông tin thanh toán đã ghi nhận. Bạn có thể tạo ticket để được hỗ trợ.';
}

async function freshManager(interaction) {
  try {
    const member = await interaction.guild?.members?.fetch({ user: interaction.user.id, force: true });
    return member?.id === interaction.user.id && isManager(member);
  } catch { return false; }
}

// This controls button visibility only. Opening/submitting a price change still
// uses freshManager; browsing must not wait for a forced member REST request.
function managerPresentationHint(interaction) {
  try {
    const permissions = interaction.memberPermissions;
    if (typeof permissions?.has === 'function') return permissions.has(PermissionFlagsBits.Administrator) || permissions.has(PermissionFlagsBits.ManageGuild);
    const member = interaction.guild?.members?.cache?.get(interaction.user.id);
    return member?.id === interaction.user.id && isManager(member);
  } catch { return false; }
}

function canUpdatePrivateView(interaction, action, owner) {
  const sourceUser = sourceUserOf(interaction.message);
  return PRIVATE_VIEW_ACTIONS.has(action) && typeof interaction.deferUpdate === 'function'
    && isEphemeral(interaction.message) && sourceUser === owner && botAuthoredMessage(interaction, owner, { ephemeralWebhook: true });
}

function providerSnapshot(provider) {
  const current = supplierAutobuyRuntime.forProvider?.(provider)?.getHealth() || supplierAutobuyRuntime.getHealth();
  return !current?.provider || current.provider === provider ? current
    : { status: 'NOT_STARTED', provider, purchasesEnabled: false };
}

function deliveryAttachment(delivery, orderCode) {
  if (!Array.isArray(delivery?.items) || !delivery.items.length || !delivery.items.every(item => typeof item === 'string' && item.length > 0)) throw new Error('DELIVERY_PENDING');
  const content = delivery.items.join('\n\n');
  if (Buffer.byteLength(content, 'utf8') > 1024 * 1024) throw new Error('DELIVERY_TOO_LARGE');
  return new AttachmentBuilder(Buffer.from(content, 'utf8'), { name: orderCode + '-hang-da-mua.txt' });
}

const defaults = {
  getOperations: async options => (await import('../services/supplierAutobuyOperations.js')).getSupplierOperations(options),
  getCatalog: async options => (await import('../services/supplierAutobuyCatalogService.js')).getSupplierOffers(options),
  prepareCheckout: async options => (await import('../services/supplierAutobuyOrderService.js')).prepareSupplierCheckout(options),
  confirmCheckout: async options => (await import('../services/supplierAutobuyCheckoutService.js')).confirmSupplierCheckoutWithTicket(options),
  cancelOrder: async options => (await import('../services/supplierAutobuyCheckoutService.js')).cancelSupplierCheckout(options),
  createPayment: async options => (await import('../services/supplierAutobuyCheckoutService.js')).createSupplierPayment(options),
  getOrder: async options => (await import('../services/supplierAutobuyCheckoutService.js')).getSupplierCheckoutStatus(options),
  listOrders: async options => (await import('../services/supplierAutobuyOrderService.js')).listSupplierOrdersForCustomer(options),
  getDelivery: async options => (await import('../services/supplierAutobuyOrderService.js')).getSupplierDeliveryForCustomer(options),
  prepareDeliveryPublication: async options => (await import('../services/supplierAutobuyOrderService.js')).prepareSupplierDeliveryPublication(options),
  acknowledgeDelivery: async options => (await import('../services/supplierAutobuyOrderService.js')).acknowledgeSupplierDeliveryRetrieval(options),
  setPrice: async options => (await import('../services/supplierAutobuyCatalogService.js')).setSupplierPriceOverride(options),
  canManage: freshManager,
  getTicketContext: async options => (await import('../services/supplierAutobuyTicketNoticeService.js')).getSupplierTicketOrderNoticeContext(options),
  prepareTicketPublication: async options => {
    const notices = await import('../services/supplierAutobuyTicketNoticeService.js');
    const bound = { ...options };
    return () => notices.getSupplierTicketOrderNoticeContext(bound);
  },
};

/** Every commerce action resolves its durable quote/order by the current user. */
export function createSupplierAutobuyInteractionHandler(dependencies = {}) {
  const deps = { ...defaults, ...dependencies };
  const searches = createSupplierSearches();
  const catalogReads = new WeakMap();
  const navigationViews = new WeakMap();
  function catalogFor(client, provider) {
    let pending = catalogReads.get(client);
    if (!pending) { pending = new Map(); catalogReads.set(client, pending); }
    if (pending.has(provider)) return pending.get(provider);
    // Public catalog data is common to customers. Share only work already in
    // progress; subsequent reads still go through the backend freshness rules.
    const task = Promise.resolve().then(() => deps.getCatalog({ provider }));
    pending.set(provider, task);
    const release = () => { if (pending.get(provider) === task) pending.delete(provider); };
    task.then(release, release);
    return task;
  }
  function beginNavigation(interaction, provider) {
    let views = navigationViews.get(interaction.client);
    if (!views) { views = new Map(); navigationViews.set(interaction.client, views); }
    const key = `${interaction.guildId}:${provider}:${interaction.user.id}:${interaction.message.id}`;
    const view = views.get(key) || { latest: 0, publishing: Promise.resolve() };
    views.set(key, view);
    const revision = ++view.latest;
    const current = () => views.get(key) === view && view.latest === revision;
    return {
      current,
      publish: async send => {
        const previous = view.publishing;
        let release;
        view.publishing = new Promise(resolve => { release = resolve; });
        await previous;
        try { return current() ? await send() : null; }
        finally { release(); }
      },
      finish: () => { if (views.get(key) === view && view.latest === revision) views.delete(key); },
    };
  }
  return async function handle(interaction) {
    const customId = interaction?.customId;
    if (typeof customId !== 'string' || !customId.startsWith(PREFIX)) return false;
    const [action, owner, ...args] = customId.slice(PREFIX.length).split(':');
    let scope;
    const publicAction = ['catalog', 'status'].includes(action) && owner === undefined;
    const modal = ['qtymodal', 'pricemodal', 'findmodal', 'lookupmodal'].includes(action);
    try {
      // A namespaced provider key contains ':', the custom-ID separator. Only
      // the product argument is URI-encoded; validate its decoded identity.
      if (['qty', 'qtymodal', 'editprice', 'pricemodal'].includes(action) && args.length === 1) args[0] = decodeURIComponent(args[0]);
      scope = scopedOrigin(interaction) || await scopedTicketOrigin(interaction, { action, owner, args, getTicketContext: deps.getTicketContext });
      const publicValid = publicAction && interaction.isButton?.() === true
        && interaction.message?.id === scope?.panel.messageId && interaction.message?.author?.id === scope?.botId && !interaction.message?.webhookId;
      const privateValid = PRIVATE_ACTIONS.has(action) && validArguments(action, args)
        && scope && validPrivateOrigin(interaction, scope, owner, modal)
        && (modal || (['select', 'category', 'orderselect', 'filter'].includes(action) ? interaction.isStringSelectMenu?.() === true : interaction.isButton?.() === true));
      if (!scope || (!publicValid && !privateValid)) { await replyInvalid(interaction); return true; }
      if (interaction.deferred || interaction.replied) return true;
    } catch { await replyInvalid(interaction); return true; }

    const snapshot = providerSnapshot(scope.provider);
    // Pausing sales cannot strand a previously issued invoice. The service
    // still validates ownership, source and zero receipts before any void.
    if (!publicAction && !HISTORY_ACTIONS.has(action) && snapshot?.purchasesEnabled !== true) { await replyInvalid(interaction); return true; }

    if (action === 'find' || action === 'lookup') {
      const field = (id, label, placeholder, limit, required = false) => new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short)
          .setRequired(required).setMaxLength(limit).setPlaceholder(placeholder));
      const lookup = action === 'lookup';
      const form = new ModalBuilder().setCustomId(`${PREFIX}${action}modal:${owner}`)
        .setTitle(lookup ? 'Tra đơn của tôi' : 'Tìm gói · Giá thấp trước');
      if (lookup) form.addComponents(field('code', 'Mã đơn trong kênh này', 'CN_123456 hoặc 123456', 20, true));
      else form.addComponents(field('term', 'Tên gói hoặc thời hạn', 'Ví dụ Spotify, ChatGPT hoặc 1 thang', 48),
        field('budget', 'Giá tối đa mỗi gói', 'Ví dụ 100k hoặc 100.000đ', 20));
      try { await interaction.showModal(form); } catch { await replyInvalid(interaction); }
      return true;
    }

    if (['qty', 'editprice'].includes(action)) {
      try {
        if (action === 'editprice' && !await deps.canManage(interaction)) { await replyInvalid(interaction); return true; }
        const price = action === 'editprice';
        const field = new TextInputBuilder().setCustomId(price ? 'price' : 'quantity')
          .setLabel(price ? 'Giá mới (VNĐ, chỉ nhập số)' : 'Số lượng (từ 1 đến 10)')
          .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(price ? 10 : 2)
          .setPlaceholder(price ? '55000' : '1');
        await interaction.showModal(new ModalBuilder().setCustomId(PREFIX + (price ? 'pricemodal' : 'qtymodal') + ':' + owner + ':' + encodeURIComponent(args[0]))
          .setTitle(price ? 'Cập nhật giá autobuy' : 'Chọn số lượng').addComponents(new ActionRowBuilder().addComponents(field)));
      } catch { /* Failed modals cannot produce a transaction. */ }
      return true;
    }

    const inPlace = !publicAction && !modal && (action !== 'pay' || args[1] === 'payos') && canUpdatePrivateView(interaction, action, owner);
    // Reserve click order before Discord acknowledges it: a slower older ACK
    // must not become a new revision after the newer view already completed.
    const navigation = inPlace ? beginNavigation(interaction, scope.provider) : null;
    try {
      if (inPlace) await interaction.deferUpdate();
      else await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    } catch { navigation?.finish(); return true; }
    if (navigation && !navigation.current()) { navigation.finish(); return true; }
    let payload;
    let files;
    let knownPayment = null, paymentRenderInputs = null, ticketRevoked = false, deliveryPublished = false;
    let readTicketPublication, readDeliveryPublication;
    const ticketCurrent = () => {
      if (scope.kind !== 'ticket') return true;
      if (ticketRevoked) return false;
      try {
        const current = typeof readTicketPublication === 'function'
          ? validatedTicketOrigin(interaction, { action, owner, args }, readTicketPublication()) : null;
        ticketRevoked = !current || ['provider', 'orderCode', 'customerId', 'channelId', 'ticketId'].some(key => current[key] !== scope[key]);
      } catch { ticketRevoked = true; }
      return !ticketRevoked;
    };
    const renderPayment = options => { paymentRenderInputs = options; return presentation.buildSupplierPaymentView(options); };
    const changedTicketNotice = () => presentation.buildSupplierNoticeView({ title: 'Cần mở lại thẻ đơn',
      text: errorText('TICKET_SCOPE_CHANGED'), customerId: owner, warning: true, ticketContext: true });
    const paidTicketReceipt = () => {
      const amount = Number.isSafeInteger(knownPayment?.totalAmount) && knownPayment.totalAmount > 0
        ? `${new Intl.NumberFormat('vi-VN').format(knownPayment.totalAmount)}đ` : 'Đã ghi nhận';
      return presentation.buildSupplierNoticeView({ title: 'Đã ghi nhận thanh toán', customerId: owner, ticketContext: true,
        order: { provider: scope.provider }, text: `Mã đơn: ${args[0]}. Nguồn: ${scope.provider === 'dopermind' ? 'Dopermind' : 'CDK Việt Nam'}. Số tiền: ${amount}.\n`
          + 'Khoản thanh toán đã được ghi nhận. Ticket đã đóng hoặc đổi quyền; mở Đơn của tôi trong kênh AutoBuy để kiểm tra. Không thanh toán lại.' });
    };
    try {
      if (scope.kind === 'ticket') readTicketPublication = await deps.prepareTicketPublication(ticketContextInput(interaction, owner, args));
      if (action === 'delivery') {
        readDeliveryPublication = await deps.prepareDeliveryPublication({ ...dataContext(interaction, scope.provider), orderCode: args[0] });
        if (typeof readDeliveryPublication !== 'function') throw inputError('DELIVERY_UNAVAILABLE');
      }
      if (!ticketCurrent()) throw inputError('TICKET_SCOPE_CHANGED');
      if (action === 'ops') {
        if (scope.kind !== 'storefront' || sourceUserOf(interaction.message) !== owner || !await deps.canManage(interaction)) {
          payload = presentation.buildSupplierNoticeView({ title: 'Quyền quản lý', customerId: owner,
            text: 'Chỉ quản lý máy chủ mới xem được báo cáo AutoBuy.', warning: true });
        } else {
          const report = await deps.getOperations({ guildId: interaction.guildId, ...(args[0] === 'review' ? { exceptions: true } : { days: Number(args[0]) }), page: Number(args[1]) });
          payload = presentation.buildSupplierOperationsView({ report, customerId: owner });
        }
      } else if (publicAction && (snapshot?.purchasesEnabled !== true || action === 'status')) {
        payload = presentation.buildSupplierAutobuyReply({ client: interaction.client, snapshot, action,
          provider: scope.provider, ...(managerPresentationHint(interaction) ? { manager: true } : {}),
          ...(CUSTOMER_ID.test(interaction.user?.id || '') ? { customerId: interaction.user.id } : {}) });
      } else {
        const context = dataContext(interaction, scope.provider);
        if (action === 'findmodal' || action === 'result') {
          const search = action === 'findmodal'
            ? searches.save(context, parseSupplierSearch(interaction.fields.getTextInputValue('term'), interaction.fields.getTextInputValue('budget')))
            : searches.get(context, args[0]);
          payload = presentation.buildSupplierCatalogView({ catalog: await catalogFor(interaction.client, scope.provider),
            customerId: context.customerId, page: action === 'result' ? Number(args[1]) : 0, search, provider: scope.provider });
        } else if (action === 'catalog' || action === 'page' || action === 'category') {
          let category = action === 'page' ? resolveSupplierCategorySelection(interaction.message, args[0], owner) : 0;
          const page = action === 'page' ? Number(args[1]) : 0;
          if (action === 'category') {
            if (interaction.values?.length !== 1 || !(INTEGER.test(interaction.values[0]) || isSupplierCategoryKey(interaction.values[0]))) throw new Error('INVALID_CATEGORY');
            category = resolveSupplierCategorySelection(interaction.message, interaction.values[0], owner);
          }
          payload = presentation.buildSupplierCatalogView({ catalog: await catalogFor(interaction.client, scope.provider),
            customerId: context.customerId, page, category, provider: scope.provider,
            ...(managerPresentationHint(interaction) ? { manager: true } : {}) });
        } else if (action === 'select' || action === 'qtymodal') {
          const productKey = action === 'select' ? interaction.values?.[0] : args[0];
          if ((action === 'select' && interaction.values?.length !== 1) || !isSupplierAutobuyProductKey(productKey)) throw new Error('INVALID_PRODUCT');
          const rawQuantity = action === 'qtymodal' ? interaction.fields?.getTextInputValue('quantity')?.trim() : '1';
          if (!/^(?:[1-9]|10)$/.test(rawQuantity || '')) throw inputError('INVALID_QUANTITY');
          const quote = await deps.prepareCheckout({ ...context, productKey, quantity: Number(rawQuantity) });
          payload = presentation.buildSupplierQuoteView({ quote, customerId: context.customerId, manager: managerPresentationHint(interaction) });
        } else if (action === 'confirm') {
          const order = await deps.confirmCheckout({ client: interaction.client, ...context, quoteId: args[0] });
          payload = await renderPayment({ order, customerId: context.customerId, ticketContext: scope.kind === 'ticket' });
        } else if (action === 'cancel' || action === 'void') {
          const request = { client: interaction.client, ...context, orderCode: args[0] };
          const order = action === 'cancel' ? await deps.getOrder(request) : await deps.cancelOrder(request);
          const view = { order, customerId: context.customerId, ticketContext: scope.kind === 'ticket' };
          payload = action === 'cancel' && order.status === 'PENDING_PAYMENT' && order.paymentStatus === 'UNPAID'
            ? presentation.buildSupplierCancelView(view) : await renderPayment(view);
        } else if (action === 'pay') {
          const orderCode = args[0];
          if (!presentation.hasSupplierPrepayDisclosure(interaction.message)) {
            // Buttons from before the policy change refresh the owned invoice
            // and disclose prepayment first; only a subsequent click can pay.
            const order = await deps.getOrder({ client: interaction.client, ...context, orderCode });
            payload = await renderPayment({ order, customerId: context.customerId, ticketContext: scope.kind === 'ticket' });
          } else {
            const payment = await deps.createPayment({ client: interaction.client, ...context, orderCode, method: args[1] });
            knownPayment = payment;
            // A successful invoice must remain visible even if its subsequent
            // status lookup fails. The server payment result contains no client price.
            // Read the owned persisted snapshot without polling the just-created
            // invoice again; the explicit order/status controls still reconcile.
            const order = await deps.getOrder({ ...context, orderCode }).catch(() => ({
              provider: scope.provider, orderCode, totalAmount: payment.totalAmount, status: payment.status,
              paymentStatus: payment.paid ? 'PAID' : 'UNPAID',
            }));
            payload = await renderPayment({ order, customerId: context.customerId, payment, ticketContext: scope.kind === 'ticket' });
          }
        } else if (['orders','history','filter'].includes(action)) {
          const filter = action === 'filter' ? interaction.values?.[0] : args[0] ?? 'all';
          if (!isOrderFilter(filter) || (action === 'filter' && interaction.values?.length !== 1)) throw inputError('INVALID_FILTER');
          const page = action === 'history' ? Number(args[1]) : 0;
          const orders = await deps.listOrders({ ...context, limit: historyPageSize + 1, offset: page * historyPageSize, filter });
          payload = presentation.buildSupplierOrderListView({ orders, filter, page, customerId: context.customerId, provider: scope.provider });
        } else if (action === 'order' || action === 'orderselect' || action === 'lookupmodal') {
          const orderCode = action === 'lookupmodal' ? parseSupplierOrderCode(interaction.fields.getTextInputValue('code'))
            : action === 'orderselect' ? interaction.values?.[0] : args[0];
          if ((action === 'orderselect' && interaction.values?.length !== 1) || !ORDER_CODE.test(orderCode || '')) throw new Error('INVALID_ORDER');
          payload = await renderPayment({ order: await deps.getOrder({ client: interaction.client, ...context, orderCode }), customerId: context.customerId, ticketContext: scope.kind === 'ticket' });
        } else if (action === 'delivery') {
          const delivery = await deps.getDelivery({ ...context, orderCode: args[0] });
          files = [deliveryAttachment(delivery, args[0])];
          payload = presentation.buildSupplierDeliveryView({ delivery, orderCode: args[0],
            customerId: context.customerId, ticketContext: scope.kind === 'ticket' });
        } else if (action === 'pricemodal') {
          if (!await deps.canManage(interaction)) throw new Error('FORBIDDEN');
          const value = interaction.fields?.getTextInputValue('price')?.trim();
          if (!/^[1-9]\d{0,9}$/.test(value || '') || Number(value) > 1_000_000_000) throw inputError('INVALID_PRICE');
          await deps.setPrice({ client: interaction.client, guildId: context.guildId, provider: scope.provider,
            productKey: args[0], priceVnd: Number(value), actorId: context.customerId });
          payload = presentation.buildSupplierNoticeView({ title: 'Đã cập nhật giá', text: 'Giá mới đã được lưu. Báo giá mới sử dụng mức giá đã cập nhật; đơn đã thanh toán giữ nguyên giá đã xác nhận.', customerId: context.customerId });
        }
      }
      if (!Array.isArray(payload?.components) || !payload.components.length) throw new Error('INVALID_PRESENTATION');
    } catch (error) {
      try {
        // Preserve a fixed private fallback for the original preparing card.
        if (!CUSTOMER_ID.test(interaction.user?.id || '')) {
          await interaction.editReply({ content: UNAVAILABLE, allowedMentions: NO_MENTIONS });
          navigation?.finish();
          return true;
        }
        const code = errorCode(error);
        const missing = action === 'lookupmodal' && ['ORDER_NOT_FOUND', 'PROVIDER_MISMATCH'].includes(code);
        let retry = null;
        if (missing || (action === 'lookupmodal' && code === 'INVALID_LOOKUP')) retry = 'lookup';
        if ((action === 'findmodal' && ['INVALID_SEARCH', 'INVALID_BUDGET'].includes(code))
          || (action === 'result' && code === 'SEARCH_EXPIRED')) retry = 'find';
        payload = presentation.buildSupplierNoticeView({
          title: missing ? 'Chưa tìm thấy đơn trong kênh này' : 'Cần kiểm tra lại',
          text: missing ? 'Kiểm tra lại mã đơn và tài khoản Discord bạn dùng khi mua. Nếu đặt ở kênh AutoBuy khác, hãy mở Đơn của tôi trong kênh đó.' : errorText(code),
          retry, customerId: interaction.user.id,
          warning: true, ticketContext: scope.kind === 'ticket',
          recoverOrderCode: ['pay','cancel','void'].includes(action) ? args[0] : null });
      } catch { navigation?.finish(); return true; }
      files = undefined;
    }
    try {
      // A slower prior navigation must not overwrite the latest selected view.
      if (navigation && !navigation.current()) return true;
      const send = async () => {
        let currentPayload = payload;
        let currentFiles = files;
        if (!ticketCurrent()) { currentPayload = knownPayment?.paid === true ? paidTicketReceipt() : changedTicketNotice(); currentFiles = undefined; }
        if (navigation && !navigation.current()) return null;
        if (action === 'delivery' && currentFiles?.length) {
          try {
            // Both readers use current local persisted state. Loading finishes
            // before effects; no await may split the final publication fence.
            const currentDelivery = readDeliveryPublication();
            currentFiles = [deliveryAttachment(currentDelivery, args[0])];
            currentPayload = presentation.buildSupplierDeliveryView({ delivery: currentDelivery, orderCode: args[0],
              customerId: owner, ticketContext: scope.kind === 'ticket' });
          } catch (error) {
            currentPayload = presentation.buildSupplierNoticeView({ title: 'Không thể hiển thị hàng', text: errorText(errorCode(error)),
              customerId: owner, warning: true, ticketContext: scope.kind === 'ticket' });
            currentFiles = undefined;
          }
        }
        if (BROWSE_ACTIONS.has(action) && snapshot?.purchasesEnabled === true) {
          const latest = providerSnapshot(scope.provider);
          if (latest?.purchasesEnabled !== true) currentPayload = presentation.buildSupplierAutobuyReply({
            client: interaction.client, snapshot: latest, action: 'catalog', provider: scope.provider,
            ...(managerPresentationHint(interaction) ? { manager: true } : {}),
            ...(CUSTOMER_ID.test(interaction.user?.id || '') ? { customerId: interaction.user.id } : {}),
          });
        }
        if (!ticketRevoked && paymentRenderInputs && presentation.isSupplierPaymentViewExpired(paymentRenderInputs)) {
          // The expired card needs no PNG generation. Rebuild synchronously
          // from owned inputs after every queued edit/access check, right before
          // sending, with no invoice creation or status/provider polling.
          currentPayload = presentation.buildSupplierOrderView(paymentRenderInputs);
          currentFiles = undefined;
        }
        const attachments = [...(currentPayload.files || []), ...(currentFiles || [])];
        const result = await interaction.editReply({ components: currentPayload.components, flags: MessageFlags.IsComponentsV2, allowedMentions: NO_MENTIONS,
          ...(inPlace ? { attachments: [] } : {}), ...(attachments.length ? { files: attachments } : {}) });
        deliveryPublished = action === 'delivery' && Boolean(currentFiles?.length);
        return result;
      };
      const receipt = navigation ? await navigation.publish(send) : await send();
      if (deliveryPublished) {
        await deps.acknowledgeDelivery({ ...dataContext(interaction, scope.provider), orderCode: args[0], messageId: receipt?.id, channelId: interaction.channelId });
      }
    } catch { /* Notification retries must never repeat payment or purchase. */ }
    finally { navigation?.finish(); }
    return true;
  };
}

export const handleSupplierAutobuyInteraction = createSupplierAutobuyInteractionHandler();
