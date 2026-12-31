# Telegram shop

A Telegram shop that runs inside the Store 1 bot process. It lists only the shop's own packs, read live from the catalogue the website and the Discord price board use. The buyer pays by PayOS QR in the chat, and the owner hands the goods over. Supplier AutoBuy packs are not listed (owner request 2026-12-25). It is off until `TELEGRAM_SHOP_BOT_TOKEN` is set.

## Turn it on (owner)

1. In [@BotFather](https://t.me/BotFather), send `/newbot` from the Telegram account that has **Premium**. Animated custom emoji and button icons only work when the bot's owner has Premium; without it the shop uses ordinary emoji and keeps the animated banners.
2. In the VibeHost environment of Store 1, set `TELEGRAM_SHOP_BOT_TOKEN` and restart. Never reuse `TELEGRAM_BACKUP_TOKEN`.
3. Open the new bot, press Start, send `/id`, then set `TELEGRAM_SHOP_OWNER_ID` to that number and restart. The bot publishes the emoji pack itself. Until this is set, buyers can browse but cannot order, because nobody would be told to deliver.
4. Create a Telegram **channel** (not a group), give it a public name, add the bot as an administrator with the right to post, then set `TELEGRAM_SHOP_CHANNEL` to `@name` and restart. See "Announcement channel".
5. Optional: `TELEGRAM_SHOP_GROUP`, the group where customers talk to each other (`@name`, a t.me link or an invite link). The home and support screens then show a "Nhóm chat" button. Add the bot to the group as an ordinary member so it can post announcements there; it never reads the group. Announcements need the public `@name`, an invite link only gives the button.

Check `telegramShop` in the bot health response: `status` should be `READY` and `customEmoji` should be `ACTIVE`. `OWNER_NEEDS_PREMIUM` means Telegram removed the animated emoji. `ANOTHER_INSTANCE` means a second process is polling with the same token. `handOver` is `OWNER_MUST_OPEN_BOT` when the owner has not pressed Start or has blocked the bot; paid orders still appear on Discord.

## Buying in the chat

- "Mua ngay" makes a quote for ten minutes. Pressing "Đồng ý, lấy mã QR" reads the catalogue again; a changed price or term stops the order. Two unpaid orders per buyer, PayOS only.
- An unpaid order closes by itself once its QR has ended, 24 hours after it was made, and PayOS confirms that no money arrived (`closeExpiredTelegramOrder` in `src/services/ticketAutoCloseService.js`, checked every five minutes). Then the buyer's card changes and the order no longer counts towards the limit. If PayOS reports money or does not answer, the order stays open and is checked again an hour later.
- **Bought on the website instead:** Claude Pro (its terms are accepted there) and the returning-customer Nitro price (it needs the Discord account that bought before). `buyInChat` in `src/services/shopCatalogService.js` decides this. Without PayOS settings every pack goes back to the website button.
- Orders are ordinary `MANUAL` orders with the catalogue's product ID. Staff see the usual order log card on Discord. A paid order writes one staff log line, and the owner gets a card in Telegram.
- Information the shop still needs (an email, a server link) is asked with "Nhắn khách" after payment.

## Noel prices

`src/data/noelOffers.json` is a byte-for-byte copy of the website's `src/app/noel/offers.json`. Change both together. The home screen shows "Giá Noel" only between `startsAt` and `endsAt`. From the end of Noel until 21/02/2027 the home banner is `home-tet.mp4`, then `home.mp4` returns by itself. These prices have conditions, so a buyer sends a request and pays nothing yet. The owner gets a card: "Xác nhận, gửi QR" creates the order at that price and sends the QR; replying to the card talks to the buyer. A request is valid for 24 hours and never after the sale ends.

## Discord and website orders

"Đơn của tôi" → "Đơn Discord, website" lists the orders of a linked Discord account: code, pack, total, state and date, never goods or logins. The buyer types `/telegram` in the Discord server, or presses "Nối bot Telegram" on the website's account page (`POST /api/bot/telegram/link`), and gets a private button (one use, ten minutes). One Discord account opens in one Telegram account; the newest link wins. "Ngắt nối" in Telegram or `/telegram huy_noi:True` on Discord ends it. Only a hash of the button's code is stored.

## Hand an order over (owner)

When a payment arrives, the bot sends the owner one card per order. `/don`, or the first button on the owner's home screen, lists the orders still waiting.

- **Reply to the card** (or press "Giao hàng") with the goods as text. The bot shows a preview; only "Gửi cho khách" sends it. The text is stored encrypted, so the buyer can fetch the file again later.
- **Photos and files** work the same way. The bot copies them to the buyer but does not store them.
- **"Đã giao riêng"** closes an order that was delivered outside the bot, after a confirmation.

An order that is paid but not handed over after 30 minutes gets a reminder, then again every three hours. All late orders share one message with a button each; a new reminder replaces the old one, and it disappears when nothing is late. From 23:00 to 07:00 it arrives without a sound.

## Warranty claims

A delivered order shows "Báo lỗi, bảo hành" while its warranty runs. An order sold without warranty, or whose warranty has ended, says so instead; an order whose terms carry no date this code can read is left to the owner. The dates come from `src/utils/orderCoverage.js`, the same rule Discord uses.

1. The buyer's next message, text or photo, is the claim. It is forgotten after 30 minutes, on a restart, or when they press another button or use a command.
2. The owner gets a card with that message first. Only then does the order become `WARRANTY_OPEN`, so a claim that did not arrive changes nothing and the buyer can send it again.
3. Replying to the card talks to the buyer, also to send a new account. Such a reply is copied, never stored: "Nhận lại file" still returns the first file, and the order card says to use the newest message.
4. "Đã bảo hành xong" and "Không bảo hành" ask once more, then use `reviewOrderWarranty`, the decision of a Discord warranty ticket. Refund calculations therefore treat the waiting time the same way.

- `/baohanh`, or the button on the owner's home screen, lists open claims. `/baohanh` on Discord refuses these orders, because the buyer has no Discord account to add to a ticket.
- The buyer hears the result once, also when staff decide it elsewhere. An order that goes to a refund gets the refund messages instead.
- `telegram_shop_warranties` holds the owner's card per order, never what the buyer wrote. `src/telegram/warranties.js` holds the messages.

## Refunds

`/hoantien mo-ho-so` and `/hoantien chao-lai` on Discord send the refund sheet of a Telegram order into the buyer's chat instead of a ticket. The amounts, the consent and the encryption are the ones in [refund-ledger.md](refund-ledger.md); `src/telegram/refunds.js` only shows them.

1. The sheet lists what was paid, the used time, the fee and what comes back. "Đồng ý nhận …" starts the bank questions.
2. The bot asks for the bank, the account number and the holder's name, one at a time. Each typed answer is removed from the chat and is never copied to the shop. An unfinished entry is forgotten after 30 minutes, on a restart, or when the buyer opens another screen.
3. The buyer sees the same QR the shop will scan. "Đúng thông tin" stores the account encrypted, removes the preview and tells the owner, without bank details in the message.
4. Staff transfer with `/hoantien qr` and record it with `/hoantien ghi-nhan`. The bot then tells the buyer once, with the transfer reference.

- A new sheet replaces the old one. A button on an older sheet or preview opens the current one and stores nothing.
- "Xem bảng tính" on the order card opens the sheet again. When the bot is blocked or off, the answer to the staff command says so.
- `telegram_shop_refunds` holds the message ID per case, never bank details.

## Renewal reminders

A buyer hears from the bot when a pack bought in this chat is about to end: once within three days and once within the last 24 hours, between 08:00 and 22:00. Packs of seven days or less only get the second message, and packs of two days or less get none. "Mua lại" opens the normal quote at today's price; nothing is ordered by itself. "Đừng nhắc gói này" stops it for that order.

- The end date is `orders.expiry_at`, set at hand-over. When staff change it on Discord, the reminders follow the new date.
- Only packs sold by days, months or years are included. A buyer who paid for the same pack again in its last week is not reminded about the old one.
- The owner's card for a repeat purchase names the earlier order and its end date, so the same account can be extended.
- Each message is saved before it is sent, so a lost connection can skip one but never repeats it.
- Discord and website orders are not included. `src/telegram/renewals.js` holds the messages.

## The bot is the only voice

Buyers, the channel and the group only ever see the bot, never the owner's Telegram account. Nothing in the shop links to, names or forwards from it, and the owner's own cards have no link that would open a chat from that account.

- **Support.** "Hỗ trợ", `/hotro`, a photo sent at any time, or a reply to an earlier answer reaches the owner as a card from the bot. The buyer keeps writing for 30 minutes, until they press another button or use a command. A 👍 on their message means it arrived. Limit: 15 messages in ten minutes.
- **Answer** by replying to that card with text, a photo or a file. The bot copies it to the buyer. "Nhắn khách" on an order card starts the conversation from the owner's side.
- **Announcements.** `/thongbao`, or "Đăng thông báo" on the owner's home screen. The owner sends the post, the bot shows it with its buttons, and only "Đăng kênh và nhóm", "Chỉ kênh" or "Chỉ nhóm" publishes it. Plain text gets a layout: the first line becomes the title, lines starting with `-` become a list, prices are bold and `99k → 65k` strikes the old price. Above it is an animated banner (`news`, `news-sale`, `news-new`, `news-note`) picked from the words; the "Mẫu …" buttons change it and "Giữ nguyên bài gốc" posts the message as sent. The owner's own photo or video takes the banner's place. Text with hand-made styling stays as sent unless a look is chosen, text above 1,024 characters goes out without a banner, and albums are never changed. When Telegram's reply is lost, that button is not offered again, so a post cannot appear twice.

In the group, the owner should keep "Remain anonymous" on in their administrator settings, so anything they write there by hand appears as the group.

`src/telegram/talk.js` stores only which message belongs to which buyer (`telegram_shop_talk_links`, 90 days), never the text. Announcement drafts stay in memory.

## Announcement channel

With `TELEGRAM_SHOP_CHANNEL` set, a buyer must be in the channel to see packs and prices, search or order. They get two buttons, "Tham gia kênh" and "Tôi đã tham gia"; the second one asks Telegram (`getChatMember`), then opens the screen they wanted. Membership is remembered for five minutes and always checked again before an order is created. Existing orders, payment, delivered files and support stay open to people who left.

The bot also posts every paid order of this store to the channel: website, Discord and Telegram. A post shows the pack, quantity, storefront and time, never the buyer, order code or amount. A name typed by staff that looks personal (an email, link or phone number) becomes "Dịch vụ tại Cenar Store". Posts are silent. Orders paid before the channel was connected, or more than six hours ago, are not posted.

Only a channel is accepted, because there only administrators can post. `channel` in the health response is `READY`, `NOT_SET`, `NOT_FOUND`, `NOT_A_CHANNEL`, `NO_LINK`, `BOT_NOT_ADMIN` or `RETRYING`. In every state except `READY` and `NOT_SET` the price list stays closed, and the owner's home screen says what to fix. The bot reconnects by itself. Telegram does not allow a bot's animated emoji in channels, so posts use ordinary emoji and an animated banner.

## How it works

- `src/telegram/` holds presentation only: API client, emoji pack, screens, state and routing. `src/services/telegramPackOrderService.js` owns orders for the shop's own packs; `routeTelegramOrders` in `src/telegram/index.js` sends older supplier orders to their own engine.
- Updates come from long polling, so there is no public route or webhook. Only private chats are served.
- A buyer's `customer_id` is `99` plus the Telegram ID padded to 18 digits (`src/utils/telegramCustomer.js`). It is above 2^64, so it cannot be a Discord account. Role sync and the public leaderboard skip these buyers.
- Each order has a ticket row `telegram-<quoteId>` and no Discord channel.
- Nothing is ever bought from a supplier for a Telegram order. The hand-over is the only way forward: with text it stores the goods, and the shop sends the private file, saves the message ID and only then marks the order delivered. A crash between those steps can repeat a message to the same buyer.
- `src/telegram/owner.js` accepts hand-over actions only from `TELEGRAM_SHOP_OWNER_ID`. Drafts stay in memory for 30 minutes and are never logged.
- Prices come from `src/services/shopCatalogService.js`. `services.offers` in `src/telegram/shop.js` can still list supplier packs and is tested, but the live bot supplies none.

## Artwork

`assets/telegram/` holds Cenar's own 3D set: 42 icons, the ten letters of CENAR STORE and five banners, all modelled in `scripts/telegram/studio.js`. Nothing comes from a ready-made emoji pack. Brand marks are extruded from the SVGs in `assets/telegram/brands/`. The shop logo is `brands/cenar-logo.png`, the original pink artwork: the owner keeps it everywhere, so it is printed as it is on the medal, the profile picture and the QR card, never redrawn. The file is a copy of the master used by the Discord server and the website.

`node scripts/telegram/build-media.mjs --modules <node_modules> [slot…]` rebuilds everything, or only the named parts: an icon such as `cart`, a banner such as `video:home`, `qr-frame`, or `sheet` for contact sheets. `<node_modules>` must contain `three` (with `examples/`) and `playwright-core`; the website checkout has both, so they are not bot dependencies. It also needs Chrome and a GPU. New artwork produces a new emoji pack name at the next start. The bot creates the pack with 50 emoji and adds the rest one by one (Telegram allows 200). Each needs its own ordinary emoji in `emoji.json`, because the bot finds them by that emoji. After a lost connection it tries again within a minute. Emoji must stay 100×100 VP9 WEBM, at most 3 seconds and 64 KB each (video stickers may be 256 KB, custom emoji may not); the build picks the best quality that fits. In `/api/health`, `emojiPack` is `REFUSED` when Telegram rejects the artwork or the owner, and `FAILED` when the connection was lost; the bot log has Telegram's reason.
