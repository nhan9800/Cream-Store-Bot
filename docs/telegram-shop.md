# Telegram shop

A Telegram storefront for AutoBuy that runs inside the Store 1 bot process. It shares the catalogue, prices, orders, PayOS payments and staff order log with Discord. It is off until `TELEGRAM_SHOP_BOT_TOKEN` is set.

## Turn it on (owner)

1. In [@BotFather](https://t.me/BotFather), send `/newbot` from the Telegram account that has **Premium**. Animated custom emoji and button icons only work when the bot's owner has Premium; without it the shop uses ordinary emoji and keeps the animated banners.
2. In the VibeHost environment of Store 1, set `TELEGRAM_SHOP_BOT_TOKEN` and restart. Never reuse `TELEGRAM_BACKUP_TOKEN`.
3. Open the new bot, press Start, send `/id`, then set `TELEGRAM_SHOP_OWNER_ID` to that number and restart. The bot publishes the emoji pack itself.
4. Optional: `TELEGRAM_SHOP_SUPPORT_URL`. When empty, the support button opens the owner's `@username`.

Check `telegramShop` in the bot health response: `status` should be `READY` and `customEmoji` should be `ACTIVE`. `OWNER_NEEDS_PREMIUM` means Telegram removed the animated emoji. `ANOTHER_INSTANCE` means a second process is polling with the same token.

## How it works

- `src/telegram/` holds presentation only: API client, emoji pack, screens, state and routing. It calls the existing supplier checkout and order services.
- Updates come from long polling, so there is no public route or webhook. Only private chats are served.
- A buyer's `customer_id` is `99` plus the Telegram ID padded to 18 digits (`src/utils/telegramCustomer.js`). It is above 2^64, so it cannot be a Discord account. Role sync and the public leaderboard skip these buyers.
- Each order has a ticket row `telegram-<quoteId>` and no Discord channel.
- The supplier worker buys the goods and stops at `DELIVERY_PENDING`. The Telegram shop sends the private file, saves the message ID and only then marks the order delivered. A crash between those steps can repeat a message to the same buyer, never a purchase.
- Only products with automatic delivery are listed. A buyer can hold two unpaid orders at a time. Payment is PayOS only.

## Artwork

`node scripts/telegram/build-media.mjs [slot…]` rebuilds `assets/telegram/`. New artwork produces a new emoji pack name at the next start. Emoji must stay 100×100 VP9 WEBM, at most 3 seconds and 256 KB.
