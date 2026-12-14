import { STORE_SERVICE_FORUM } from '../config/storeServiceForum202611.js';

// The card panel and hourly discount board share a dedicated forum thread.
export async function prepareCardPost(channel, guildId) {
  if (channel.locked || (channel.guildId && channel.guildId !== guildId)) return false;
  const storePost = guildId === STORE_SERVICE_FORUM.guildId && channel.id === STORE_SERVICE_FORUM.posts.cards;
  if (!channel.archived) return true;
  if (!storePost || (channel.parentId && channel.parentId !== STORE_SERVICE_FORUM.forumId)) return false;
  await channel.setArchived(false, 'Đồng bộ bảng đổi thẻ và chiết khấu Cenar');
  return true;
}
