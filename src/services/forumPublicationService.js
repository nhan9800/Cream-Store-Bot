import { ChannelType } from 'discord.js';
import { STORE_FORUMS } from '../config/storeForums202611.js';

export async function listForumPosts(forum) {
  if (forum.type !== ChannelType.GuildForum) throw new Error('Expected a forum channel.');
  const active = await forum.threads.fetchActive();
  const posts = new Map(active.threads);
  let before;
  for (;;) {
    const page = await forum.threads.fetchArchived({ limit: 100, ...(before ? { before } : {}) });
    for (const [id, thread] of page.threads) posts.set(id, thread);
    if (!page.hasMore) break;
    if (posts.size >= 1000 || !page.threads.size) throw new Error('Forum history scan incomplete.');
    before = [...page.threads.values()].at(-1).archiveTimestamp;
  }
  return posts;
}

// The Individual migration edited the starter and menu in place. The forum
// retained its original title. Accept that exact alias only on the verified post.
export function resolveForumPost(posts, { key, name }, botId, forumId) {
  const pinned = forumId === STORE_FORUMS.priceForumId && key === 'spotify';
  const id = STORE_FORUMS.pricePosts.spotify;
  const titleMatches = title => title === name || (pinned && title === '12 · Spotify Premium');
  const candidates = [...posts.values()].filter(post => titleMatches(post.name) || (pinned && post.id === id));
  if (!candidates.length) return { reason: 'Không tìm thấy bài cùng tên', allowCreate: !pinned };
  if (candidates.length !== 1) return { reason: 'Có nhiều bài cùng tên' };
  const [thread] = candidates;
  if (thread.ownerId !== botId) return { reason: 'Bài đăng thuộc tài khoản khác' };
  if (pinned && (thread.id !== id || thread.guildId !== STORE_FORUMS.guildId
    || thread.parentId !== forumId || !titleMatches(thread.name))) {
    return { reason: 'Mã bài hoặc tiêu đề Spotify không khớp với bài đã xác minh' };
  }
  if (thread.locked) return { reason: 'Chủ đề đang khóa' };
  return { thread };
}

export async function upsertForumPost(forum, posts, entry) {
  const { name, payloads, tagName } = entry;
  const resolved = resolveForumPost(posts, entry, forum.client.user.id, forum.id);
  if (resolved.reason && !resolved.allowCreate) throw new Error(resolved.reason);
  let { thread } = resolved;
  let startIndex = 0;
  if (!thread) {
    const tag = forum.availableTags.find(item => item.name === tagName);
    thread = await forum.threads.create({
      name, autoArchiveDuration: 10080, ...(tag ? { appliedTags: [tag.id] } : {}),
      message: payloads[0], reason: 'Owner-requested product forum publication',
    });
    posts.set(thread.id, thread);
    startIndex = 1;
  } else {
    const starter = await thread.messages.fetch(thread.id);
    if (starter.author.id !== forum.client.user.id) throw new Error('Forum starter is not owned by this bot.');
    if (thread.archived) await thread.setArchived(false);
    await starter.edit(payloads[0]);
    startIndex = 1;
  }
  // Additional pages are only bot-owned price payloads; never remove customer
  // replies or a guide/history message. Stable titles avoid duplicate posts.
  const messages = await thread.messages.fetch({ limit: 100 });
  const pages = [...messages.values()].filter(message => message.id !== thread.id
    && message.author.id === forum.client.user.id
    && JSON.stringify(message.toJSON()).includes('product:select'))
    .sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : 1);
  for (let index = startIndex; index < payloads.length; index++) {
    if (pages[index - 1]) await pages[index - 1].edit(payloads[index]);
    else await thread.send(payloads[index]);
  }
  for (const page of pages.slice(payloads.length - 1)) await page.delete();
  return thread;
}
