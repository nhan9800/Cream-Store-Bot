# Telegram shop

A Telegram storefront for AutoBuy that runs inside the Store 1 bot process. It shares the catalogue, prices, orders, PayOS payments and staff order log with Discord. It is automatic up to payment; the owner then hands every order over by hand. It is off until `TELEGRAM_SHOP_BOT_TOKEN` is set.

## Turn it on (owner)

1. In [@BotFather](https://t.me/BotFather), send `/newbot` from the Telegram account that has **Premium**. Animated custom emoji and button icons only work when the bot's owner has Premium; without it the shop uses ordinary emoji and keeps the animated banners.
2. In the VibeHost environment of Store 1, set `TELEGRAM_SHOP_BOT_TOKEN` and restart. Never reuse `TELEGRAM_BACKUP_TOKEN`.
3. Open the new bot, press Start, send `/id`, then set `TELEGRAM_SHOP_OWNER_ID` to that number and restart. The bot publishes the emoji pack itself. Until this is set, buyers can browse but cannot order, because nobody would be told to deliver.
4. Optional: `TELEGRAM_SHOP_SUPPORT_URL`. When empty, the support button opens the owner's `@username`.

Check `telegramShop` in the bot health response: `status` should be `READY` and `customEmoji` should be `ACTIVE`. `OWNER_NEEDS_PREMIUM` means Telegram removed the animated emoji. `ANOTHER_INSTANCE` means a second process is polling with the same token. `handOver` is `OWNER_MUST_OPEN_BOT` when the owner has not pressed Start or has blocked the bot; paid orders still appear on Discord.

## Hand an order over (owner)

When a payment arrives, the bot sends the owner one card per order. `/don`, or the first button on the owner's home screen, lists the orders still waiting.

- **Reply to the card** (or press "Giao hàng") with the goods as text. The bot shows a preview; only "Gửi cho khách" sends it. The text is stored encrypted, so the buyer can fetch the file again later.
- **Photos and files** work the same way. The bot copies them to the buyer but does not store them.
- **"Đã giao riêng"** closes an order that was delivered outside the bot, after a confirmation.

## How it works

- `src/telegram/` holds presentation only: API client, emoji pack, screens, state and routing. It calls the existing supplier checkout and order services.
- Updates come from long polling, so there is no public route or webhook. Only private chats are served.
- A buyer's `customer_id` is `99` plus the Telegram ID padded to 18 digits (`src/utils/telegramCustomer.js`). It is above 2^64, so it cannot be a Discord account. Role sync and the public leaderboard skip these buyers.
- Each order has a ticket row `telegram-<quoteId>` and no Discord channel.
- The supplier engine never buys for a Telegram order (`TELEGRAM_MANUAL`). `handOverTelegramOrder` is the only way forward: with text it stores the goods, and the shop sends the private file, saves the message ID and only then marks the order delivered. A crash between those steps can repeat a message to the same buyer.
- `src/telegram/owner.js` accepts hand-over actions only from `TELEGRAM_SHOP_OWNER_ID`. Drafts stay in memory for 30 minutes and are never logged.
- An order waiting over 15 minutes also shows as "Telegram, chờ bạn giao" in the private AutoBuy digest on Discord.
- Prices and stock come from the supplier catalogue. Packs the supplier itself delivers by hand are not listed. A buyer can hold two unpaid orders at a time. Payment is PayOS only.

## Artwork

`assets/telegram/` holds Cenar's own 3D set: 39 icons, the ten letters of CENAR STORE and four banners, all modelled in `scripts/telegram/studio.js`. Nothing comes from a ready-made emoji pack. Brand marks are extruded from the SVGs in `assets/telegram/brands/`.

`node scripts/telegram/build-media.mjs --modules <node_modules> [slot…]` rebuilds everything, or only the named parts: an icon such as `cart`, a banner such as `video:home`, `qr-frame`, or `sheet` for contact sheets. `<node_modules>` must contain `three` (with `examples/`) and `playwright-core`; the website checkout has both, so they are not bot dependencies. It also needs Chrome and a GPU. New artwork produces a new emoji pack name at the next start. A pack holds at most 50 emoji, each with its own ordinary emoji in `emoji.json`, because the bot finds them by that emoji. Emoji must stay 100×100 VP9 WEBM, at most 3 seconds and 256 KB.
