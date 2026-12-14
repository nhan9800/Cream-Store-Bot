import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';

export function refundPages(lines) {
  const pages = [];
  let text = '';
  for (const line of lines) {
    let part = String(line);
    if (text && text.length + 1 + part.length > 1800) {
      pages.push(text);
      text = '';
    }
    while (part.length > 1800) {
      pages.push(part.slice(0, 1800));
      part = part.slice(1800);
    }
    text += (text ? '\n' : '') + part;
  }
  if (text) pages.push(text);
  return pages;
}

// The initial response is ephemeral. Page navigation never repeats an operation.
export async function showRefundList(interaction, lines, empty, authorized) {
  const pages = refundPages(lines);
  if (pages.length <= 1) return interaction.editReply(pages[0] || empty);
  const prefix = 'refund-page-' + interaction.id;
  const buttons = i => new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(prefix + '-prev').setLabel('Trang trước').setStyle(ButtonStyle.Secondary).setDisabled(i === 0),
    new ButtonBuilder().setCustomId(prefix + '-next').setLabel('Trang sau').setStyle(ButtonStyle.Secondary).setDisabled(i + 1 === pages.length));
  let index = 0;
  const render = () => ({ content: `**Trang ${index + 1}/${pages.length}**\n${pages[index]}`,
    components: [buttons(index)], allowedMentions: { parse: [] } });
  const message = await interaction.editReply(render());
  const collector = message.createMessageComponentCollector({ time: 180000,
    filter: i => i.user.id === interaction.user.id && [prefix + '-prev', prefix + '-next'].includes(i.customId) });
  let busy = false;
  collector.on('collect', async i => {
    if (busy) return i.deferUpdate().catch(() => null);
    busy = true;
    try {
      await i.deferUpdate();
      if (!await authorized()) return collector.stop();
      if (collector.ended) return;
      index = Math.max(0, Math.min(pages.length - 1, index + (i.customId.endsWith('-next') ? 1 : -1)));
      await interaction.editReply(render());
    } catch { collector.stop(); } finally { busy = false; }
  });
  collector.on('end', () => interaction.editReply({ components: [] }).catch(() => null));
}
