import { GeminiRefundError, getRefundCase, refundReview, requireRefundOwner } from '../services/geminiRefundService.js';
import { confirmRefundDraft, discardRefundDraft, ensureRefundDrafts, requireRefundAccount, requireRefundBank, requireRefundHolder,
  saveRefundDraft } from '../services/refundCaseService.js';
import { getActiveRefund, refundReasonText } from '../services/refundLedgerService.js';
import { qrPng } from '../services/refundPresentation.js';
import { buildVerifiedRefundVietQR } from '../utils/refundVietQR.js';
import { telegramCustomerSql, telegramIdFrom } from '../utils/telegramCustomer.js';
import { buyer } from './owner.js';
import { box, clip, esc, lines, money } from './views.js';

const go = data => ({ callback_data: data });
const ENTRY_MS = 30 * 60_000;
const RETRY_MS = 60_000;
/** Offered as buttons. Every other bank is typed. */
const BANKS = ['VCB', 'MB', 'TCB', 'ACB', 'BIDV', 'ICB', 'VBA', 'VPB', 'TPB', 'STB', 'VIB', 'SHB'].map(requireRefundBank);
const PRIVACY = 'Bot xóa tin bạn gõ ngay sau khi đọc. Shop không hỏi mật khẩu, số thẻ hay OTP.';

const days = ms => (ms / 86_400_000).toLocaleString('vi-VN', { maximumFractionDigits: 1 });
const percent = quote => (quote.feeBps / 100).toLocaleString('vi-VN');
const groups = account => account.replace(/(.{4})(?=.)/g, '$1 ');
/** Ties a preview to exactly the account it shows, also after a restart. */
const draftTag = row => (row.draft_at ? Date.parse(row.draft_at).toString(36) : '');
/** The shared rules speak about Discord tickets; here the same thing is the support button. */
const inChat = text => text.replace(/ trong ticket/g, ' qua nút Hỗ trợ');
const termsButton = (ui, websiteUrl) => (websiteUrl ? [ui.button('shield', 'Điều khoản', { url: new URL('/terms', websiteUrl).href })] : []);

// ── Screens ───────────────────────────────────────────────────────────────
function sums(ui, quote) {
  const items = quote.otherItems ?? [];
  return [`${ui.e('price')} Bạn đã trả: <b>${money(quote.paid)}</b>`,
    quote.noTerm ? `${ui.e('clock')} Gói không có ngày hết hạn, không trừ thời gian sử dụng` : quote.start ? `${ui.e('clock')} Đã dùng ${days(quote.usedMs)}/${days(quote.totalMs)} ngày: −${money(quote.usageDeduction)}` : `${ui.e('clock')} Đơn chưa giao, không trừ thời gian sử dụng`,
    quote.lostMs > 1500 && `      Không tính ${days(quote.lostMs)} ngày đã mất do lỗi`,
    quote.downtimeMs > 1500 && `      Không tính ${days(quote.downtimeMs)} ngày chờ bảo hành`,
    `${ui.e('tools')} Phí xử lý ${percent(quote)}%: −${money(quote.fee)}`,
    quote.otherDeduction > 0 && `${ui.e('minus')} ${items.length ? 'Chi phí khác' : 'Khấu trừ khác'}: −${money(quote.otherDeduction)}`,
    ...(quote.otherDeduction > 0 ? items.map(item => `      ${clip(item.label, 60)}: −${money(item.amount)}`) : []),
    `${ui.e('check')} Shop hoàn lại: <b>${money(quote.refund)}</b>`];
}

/** `stage`: offer = the buyer decides, waiting = the shop transfers, paid and closed are final. */
export const refundStage = row => (row.stage === 'PAID' ? 'paid' : !row.active ? 'closed' : row.stage === 'READY_TO_PAY' && !row.pendingQuote ? 'waiting' : 'offer');

export function refundView(ui, row, { websiteUrl = null, reference = null } = {}) {
  const { quote, revision } = refundReview(row), stage = refundStage(row), reason = refundReasonText(quote);
  const order = [`${ui.e('receipt')} Mã đơn: <code>${esc(row.order_code)}</code>`, `${ui.e('package')} ${clip(row.productName, 110)}`];
  const support = [ui.button('support', stage === 'offer' ? 'Hỏi lại shop' : 'Hỗ trợ', go('help')), ...termsButton(ui, websiteUrl)];
  if (stage === 'paid') return { text: lines(`${ui.e('party')} <b>Shop đã chuyển tiền hoàn</b>`,
    box(...order, `${ui.e('price')} Số tiền: <b>${money(row.quote.refund)}</b>`, reference && `${ui.e('info')} Mã giao dịch: <code>${esc(reference)}</code>`),
    'Bạn kiểm tra tài khoản đã khai nhé. Chưa thấy tiền về sau một ngày làm việc thì bấm Hỗ trợ.'), keyboard: [support] };
  if (stage === 'closed') return { text: lines(`${ui.e('cross')} <b>Bảng tính hoàn tiền này đã đóng</b>`, box(...order), 'Cần xem lại thì bấm Hỗ trợ và gửi mã đơn.'), keyboard: [support] };
  const changed = stage === 'offer' && quote.reoffer;
  return { text: lines(`${ui.e('receipt')} <b>${stage === 'waiting' ? 'Shop đã nhận tài khoản của bạn' : changed ? 'Shop đã sửa bảng tính hoàn tiền' : 'Bảng tính hoàn tiền'}</b>`,
    box(...order, ...sums(ui, quote)),
    changed && lines(`${ui.e('alert')} Mức cũ ${money(changed.previousRefund)} đã hủy, shop chưa chuyển theo mức đó.`, `Lý do: ${esc(changed.note)}`,
      changed.wasAccepted && 'Tài khoản bạn gửi lần trước đã xóa, bạn nhập lại giúp shop nhé.', ''),
    stage === 'offer' && reason && quote.fee > 0 && `${ui.e('info')} ${esc(reason.text)}\n`,
    stage === 'waiting' ? `Shop chuyển khoản sau Tết Âm lịch 2027 (mùng 1 là 06/02/2027). Chuyển xong bot báo ngay tại đây.\nCần sửa tài khoản thì bấm Hỗ trợ trước khi shop chuyển.`
      : 'Đồng ý thì bấm nút bên dưới để nhập tài khoản nhận tiền. Bạn được xem lại trước khi gửi cho shop.'),
  keyboard: [...(stage === 'offer' ? [[ui.button('check', `Đồng ý nhận ${money(quote.refund)}`, go(`rbank:${row.id}:${revision}`), 'success')]] : []), support] };
}

export function entryView(ui, entry, note = null) {
  const step = { bank: 1, account: 2, name: 3 }[entry.step], cancel = ui.button('cross', 'Để sau', go(`rstop:${entry.id}`));
  const ask = { bank: 'Bạn nhận tiền ở ngân hàng nào?', account: 'Số tài khoản của bạn?', name: 'Tên chủ tài khoản?' }[entry.step];
  const how = { bank: 'Bấm chọn, hoặc gõ tên ngân hàng nếu chưa thấy ở dưới.', account: 'Gõ số tài khoản, không phải số trên thẻ.',
    name: 'Gõ đúng như trong ứng dụng ngân hàng, ví dụ NGUYEN VAN A.' }[entry.step];
  const rows = [];
  if (entry.step === 'bank') for (let i = 0; i < BANKS.length; i += 3) rows.push(BANKS.slice(i, i + 3).map(bank => ui.button(null, bank.shortName, go(`rset:${entry.id}:${entry.revision}:${bank.bin}`))));
  return { text: lines(`${ui.e('card')} <b>Bước ${step}/3 · ${ask}</b>`, '',
    entry.bank && `Ngân hàng: <b>${esc(entry.bank.shortName)}</b>`, entry.account && `Số tài khoản: <b>…${esc(entry.account.slice(-4))}</b>`,
    note && `${ui.e('alert')} ${esc(note)}`, how, '', `${ui.e('shield')} <i>${PRIVACY}</i>`), keyboard: [...rows, [cancel]] };
}

export const previewView = (ui, { row, draft, quote, revision }) => ({ caption: lines(`${ui.e('search')} <b>Xem lại trước khi gửi cho shop</b>`,
  box(`${ui.e('card')} ${esc(draft.bankName)} · ${clip(draft.bankFullName, 90)}`, `${ui.e('key')} Số tài khoản: <code>${esc(groups(draft.account))}</code>`,
    `${ui.e('star')} Chủ tài khoản: <b>${esc(draft.name)}</b>`, `${ui.e('price')} Số tiền: <b>${money(quote.refund)}</b>`),
  'Shop sẽ quét đúng mã này để chuyển. Sai một số là tiền có thể tới nhầm người, nên bạn xem kỹ từng dòng.',
  `<i>Bấm Đúng thông tin là bạn đồng ý bảng tính của đơn ${esc(row.order_code)}. Bản xem trước giữ 30 phút.</i>`),
keyboard: [[ui.button('check', 'Đúng thông tin', go(`rok:${row.id}:${revision}:${draftTag(row)}`), 'success'), ui.button('refresh', 'Sửa lại', go(`rbank:${row.id}:${revision}`))]] });

const ownerView = (ui, row, person) => ({ text: lines(`${ui.e('price')} <b>Khách đã gửi tài khoản nhận hoàn</b>`,
  box(`${ui.e('receipt')} <code>${esc(row.order_code)}</code>`, `${ui.e('package')} ${clip(row.productName, 110)}`, `${ui.e('price')} Cần chuyển: <b>${money(row.quote.refund)}</b>`, `${ui.e('support')} Khách: ${buyer(person)}`),
  'Lấy mã QR bằng /hoantien qr trên Discord, hoặc trang Hoàn tiền trên website.', 'Chuyển xong, chạy /hoantien ghi-nhan. Bot tự báo cho khách.'), keyboard: [] });
const noteView = (ui, icon, title, text) => ({ text: lines(`${ui.e(icon)} <b>${esc(title)}</b>`, '', esc(text)), keyboard: [[ui.button('support', 'Hỗ trợ', go('help')), ui.button('home', 'Trang chủ', go('home'))]] });

/**
 * Refunds for buyers who only exist in Telegram. Amounts, consent, encryption and
 * the payout QR all belong to the shared refund case service; this module shows the
 * case in the chat and asks for the bank account one question at a time. What the
 * buyer types is removed from the chat, kept in memory only until the preview, and never logged.
 */
export function createRefunds({ db, ownerId, store, call, present, websiteUrl = null, confirmed = async () => {}, now = Date.now, log = console }) {
  ensureRefundDrafts(db);
  db.exec(`CREATE TABLE IF NOT EXISTS telegram_shop_refunds (case_id TEXT PRIMARY KEY, message_id INTEGER, final INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)`);
  const entries = new Map();
  let next = 0;

  const stamp = () => new Date(now()).toISOString();
  const cardOf = id => db.prepare('SELECT message_id AS messageId,final FROM telegram_shop_refunds WHERE case_id=?').get(id);
  const saveCard = (id, messageId, final) => db.prepare(`INSERT INTO telegram_shop_refunds VALUES(?,?,?,?)
    ON CONFLICT(case_id) DO UPDATE SET message_id=excluded.message_id,final=excluded.final,updated_at=excluded.updated_at`).run(id, messageId, Number(final), stamp());
  const remove = (chatId, messageId) => messageId && call('deleteMessage', { chat_id: chatId, message_id: messageId }).catch(() => {});
  const content = view => ({ text: view.text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: view.keyboard } });
  const send = (chatId, build) => present(build, view => call('sendMessage', { chat_id: chatId, ...content(view) }));

  /** Always a new message at the bottom. The old one goes away, so nobody can press a withdrawn quote. */
  async function show(row) {
    const chatId = Number(telegramIdFrom(row.customer_id)), stage = refundStage(row), previous = cardOf(row.id);
    const reference = stage === 'paid' ? getActiveRefund(db, row.order_code)?.transfer_reference : null;
    const sent = await send(chatId, ui => refundView(ui, row, { websiteUrl, reference }));
    saveCard(row.id, sent.message_id, ['paid', 'closed'].includes(stage));
    void remove(chatId, previous?.messageId);
    return sent;
  }

  // ── Bank account, one question at a time ────────────────────────────────
  function drop(userId) {
    const entry = entries.get(userId);
    entries.delete(userId);
    if (entry) void remove(Number(userId), entry.messageId);
  }
  async function ask(userId, entry, note) {
    const build = ui => entryView(ui, entry, note);
    if (entry.messageId) {
      try { await present(build, view => call('editMessageText', { chat_id: Number(userId), message_id: entry.messageId, ...content(view) })); return; }
      catch (error) { if (/not modified/i.test(error.description)) return; if (error.code !== 400) throw error; }
    }
    entry.messageId = (await send(Number(userId), build)).message_id;
  }
  /** Null when the quote on the old button is no longer the current one; the buyer then gets the current one. */
  async function current(ctx, id, revision) {
    const row = requireRefundOwner(db, id, ctx.customerId);
    if (Number(revision) === refundReview(row).revision && refundStage(row) === 'offer') return row;
    drop(ctx.userId);
    await show(row);
    return null;
  }
  async function begin(ctx, id, revision) {
    const row = await current(ctx, id, revision);
    if (!row) return null;
    drop(ctx.userId);
    if (row.draft_bank_encrypted) {
      discardRefundDraft(db, { id, customerId: ctx.customerId });
      // The pressed button may be "Sửa lại" under a preview that still shows the old account.
      if (ctx.messageId !== cardOf(id)?.messageId) void remove(ctx.chatId, ctx.messageId);
    }
    if (entries.size > 2000) entries.clear();
    const entry = { id, revision: Number(revision), step: 'bank', bank: null, account: null, messageId: null, until: now() + ENTRY_MS };
    entries.set(ctx.userId, entry);
    return entry;
  }
  async function preview(ctx, entry, name) {
    const draft = saveRefundDraft(db, { id: entry.id, customerId: ctx.customerId, revision: entry.revision, bankInput: entry.bank.bin, account: entry.account, name });
    const qr = await qrPng(buildVerifiedRefundVietQR({ bankBin: draft.draft.bankBin, account: draft.draft.account, amount: draft.quote.refund, orderCode: draft.row.order_code }));
    await present(ui => previewView(ui, draft), view => call('sendPhoto', { chat_id: ctx.chatId, photo: 'attach://qr', caption: view.caption, parse_mode: 'HTML', reply_markup: { inline_keyboard: view.keyboard } },
      { files: { qr: { data: qr, name: 'cenar-hoan-tien.png', type: 'image/png' } } }));
    drop(ctx.userId);
  }
  const STEPS = {
    bank: (ctx, entry, text) => { entry.bank = requireRefundBank(text); entry.step = 'account'; },
    account: (ctx, entry, text) => { entry.account = requireRefundAccount(text); entry.step = 'name'; },
    name: async (ctx, entry, text) => { await preview(ctx, entry, requireRefundHolder(text)); return true; },
  };
  async function answer(ctx, entry, text) {
    entry.until = now() + ENTRY_MS;
    let note = null;
    try { if (await STEPS[entry.step](ctx, entry, text)) return; }
    catch (error) {
      if (!(error instanceof GeminiRefundError)) throw error;
      const row = getRefundCase(db, entry.id);
      // The shop changed or closed the case while the buyer was typing.
      if (row && (refundStage(row) !== 'offer' || refundReview(row).revision !== entry.revision)) { drop(ctx.userId); await show(row); return; }
      note = inChat(error.message);
    }
    await ask(ctx.userId, entry, note);
  }

  async function confirm(ctx, id, revision, tag) {
    const open = await current(ctx, id, revision);
    if (!open) return remove(ctx.chatId, ctx.messageId);
    if (draftTag(open) !== tag) throw new GeminiRefundError('Bản xem trước này đã cũ. Bạn dùng bản mới nhất, hoặc bấm Đồng ý ở bảng tính để nhập lại.');
    const row = confirmRefundDraft(db, { id, customerId: ctx.customerId, revision: Number(revision) });
    drop(ctx.userId);
    void remove(ctx.chatId, ctx.messageId);
    await show(row);
    const person = { firstName: ctx.firstName, username: ctx.username };
    const told = await Promise.allSettled([ownerId ? send(ownerId, ui => ownerView(ui, row, person)) : null,
      confirmed({ orderCode: row.order_code, guildId: row.guild_id, amount: row.quote.refund })]);
    for (const result of told) if (result.status === 'rejected') log.warn('[TELEGRAM-SHOP] REFUND_NOTICE_FAILED', result.reason?.code || result.reason?.name);
    return null;
  }

  const ACTIONS = {
    rview: async (ctx, id) => { drop(ctx.userId); await show(requireRefundOwner(db, id, ctx.customerId)); },
    rbank: async (ctx, id, revision) => { const entry = await begin(ctx, id, revision); if (entry) await ask(ctx.userId, entry); },
    async rset(ctx, id, revision, bin) {
      let entry = entries.get(ctx.userId);
      // After a restart the buttons still work: the first question simply starts over.
      if (!entry || entry.id !== id || entry.revision !== Number(revision)) {
        entry = await begin(ctx, id, revision);
        if (!entry) return;
        entry.messageId = ctx.messageId;
      }
      if (entry.step === 'bank') await answer(ctx, entry, bin);
    },
    rok: confirm,
    rstop: async ctx => { drop(ctx.userId); void remove(ctx.chatId, ctx.messageId); },
  };

  return {
    handles: action => Object.hasOwn(ACTIONS, action),
    /** The buyer went elsewhere, so what they type next is no longer an account number. */
    leave: drop,
    async act(ctx, action, args) {
      try { return await ACTIONS[action](ctx, ...args); }
      catch (error) {
        if (!(error instanceof GeminiRefundError)) throw error;
        return send(ctx.chatId, ui => noteView(ui, 'info', 'Chưa làm được bước này', inChat(error.message)));
      }
    },
    /** True when this message is an answer about the bank account. It must be asked before support, which copies messages to the shop. */
    async takes(ctx, message) {
      const entry = entries.get(ctx.userId);
      if (!entry) return false;
      const text = typeof message.text === 'string' ? message.text.trim() : '';
      if (entry.until < now() || text.startsWith('/')) { drop(ctx.userId); return false; }
      // An answer to the shop, or the owner answering a buyer, is not about this account.
      const replied = message.reply_to_message?.message_id;
      if (replied && replied !== entry.messageId && (ctx.userId === String(ownerId) || store.talkLink('buyer', ctx.userId, replied))) return false;
      void remove(ctx.chatId, message.message_id);
      if (text) await answer(ctx, entry, text.slice(0, 120));
      else await ask(ctx.userId, entry, 'Bạn gõ chữ giúp shop, bot chưa đọc được ảnh hay file ở bước này.');
      return true;
    },
    /** The open case of an order, for the button on its card. */
    openCase: code => { const row = getRefundCase(db, code); return row?.active ? row.id : null; },
    /** Staff opened or changed a case on Discord. The answer is shown to them. */
    async publish(id) {
      const row = getRefundCase(db, id), telegramId = telegramIdFrom(row?.customer_id);
      if (!row?.active || !telegramId) return { ok: false, message: 'Hồ sơ đã đóng hoặc không phải của khách Telegram.' };
      drop(telegramId);
      try { await show(row); return { ok: true, message: 'Đã gửi bảng tính vào chat Telegram của khách.' }; }
      catch (error) {
        log.warn('[TELEGRAM-SHOP] REFUND_NOT_SENT', error.code || error.name);
        return { ok: false, message: error.code === 403 ? 'Khách đang chặn bot Telegram nên chưa nhận được. Khi mở lại bot, khách xem được trong Đơn của tôi.'
          : 'Chưa rõ bảng tính đã tới khách chưa. Khách vẫn xem được trong Đơn của tôi trên Telegram, hoặc bạn chạy lại lệnh này.' };
      }
    },
    /** Tells the buyer when staff recorded the transfer or withdrew the case. Saved first, so a lost reply never repeats it. */
    async sync() {
      if (now() < next) return;
      const rows = db.prepare(`SELECT c.id FROM telegram_shop_refunds t JOIN order_refund_cases c ON c.id=t.case_id JOIN orders o ON o.order_code=c.order_code
        WHERE t.final=0 AND ${telegramCustomerSql('c.customer_id')} AND (c.stage='PAID' OR o.status<>'REFUND_PENDING') LIMIT 10`).all();
      for (const { id } of rows) {
        const { messageId } = cardOf(id);
        saveCard(id, messageId, true);
        try { await show(getRefundCase(db, id)); }
        catch (error) {
          log.warn('[TELEGRAM-SHOP] REFUND_UPDATE_PENDING', error.code || error.name);
          // Telegram certainly refused these for now. 403 means the buyer blocked the bot.
          if (error.code === 429 || error.code >= 500) saveCard(id, messageId, false);
          if (![400, 403].includes(error.code)) { next = now() + Math.max(RETRY_MS, (error.retryAfter ?? 0) * 1000); return; }
        }
      }
    },
  };
}
