const { PermissionFlagsBits: P } = require('discord.js');
const db = require('../db');
const { fail, embed } = require('../util');
const { command, opt } = require('../registry');
const { emojiKey, keyOf } = require('./roles');

command({ name: 'starboard', desc: 'Starboard', perm: P.ManageGuild, subs: {
  setup: { desc: 'Configure', options: [opt('channel:channel!'), opt('emoji:string'), opt('threshold:int', 'Reactions needed', { min: 1, max: 100 })], run: async (ctx) => {
    if (!ctx.args.channel.isTextBased()) fail('Pick a text channel.');
    db.update(ctx.guild.id, ({ starboard: s }) => {
      s.channel = ctx.args.channel.id;
      if (ctx.args.emoji) s.emoji = ctx.args.emoji.trim();
      if (ctx.args.threshold) s.threshold = ctx.args.threshold;
    });
    await ctx.reply('✅ Starboard configured.');
  } },
  ignore: { desc: 'Toggle an ignored channel', options: [opt('channel:channel!')], run: async (ctx) => {
    const id = ctx.args.channel.id;
    const c = db.update(ctx.guild.id, ({ starboard: s }) => { s.ignored = s.ignored.includes(id) ? s.ignored.filter((x) => x !== id) : [...s.ignored, id]; });
    await ctx.reply(`Ignored: ${c.starboard.ignored.map((x) => `<#${x}>`).join(' ') || 'none'}`);
  } },
  disable: { desc: 'Turn off', options: [], run: async (ctx) => { db.update(ctx.guild.id, ({ starboard: s }) => { s.channel = null; }); await ctx.reply('Starboard off.'); } },
} });

const chains = new Map();
/** Serialised per message so two quick reactions can't post twice. */
function refresh(message, emoji) {
  const next = (chains.get(message.id) || Promise.resolve()).then(() => sync(message, emoji)).catch((e) => console.error('Starboard:', e.message));
  chains.set(message.id, next);
  next.finally(() => { if (chains.get(message.id) === next) chains.delete(message.id); });
  return next;
}
async function sync(message, emoji) {
  if (message.partial) message = await message.fetch();
  if (!message.guild) return;
  const s = db.config(message.guild.id).starboard;
  if (!s.channel || message.channelId === s.channel || s.ignored.includes(message.channelId) || (emoji && keyOf(emoji) !== emojiKey(s.emoji))) return;
  const board = message.guild.channels.cache.get(s.channel);
  if (!board) return;
  // Never copy messages from private or age-restricted channels into a more public place.
  const source = message.channel.isThread() ? message.channel.parent : message.channel;
  const everyone = message.guild.roles.everyone;
  if (source.nsfw && !board.nsfw) return;
  if (message.channel.type === 12 || (!source.permissionsFor(everyone).has(P.ViewChannel) && board.permissionsFor(everyone).has(P.ViewChannel))) return;

  const reaction = message.reactions.cache.find((r) => keyOf(r.emoji) === emojiKey(s.emoji));
  let count = 0;
  if (reaction) {
    const users = await reaction.users.fetch();
    count = users.filter((u) => !u.bot && u.id !== message.author.id).size; // no self-starring
  }
  const saved = db.get('SELECT * FROM starboard WHERE message=?', message.id);
  const post = saved && await board.messages.fetch(saved.star_message).catch(() => null);
  if (count < s.threshold) {
    if (post) await post.delete().catch(() => {});
    db.run('DELETE FROM starboard WHERE message=?', message.id);
    return;
  }
  const e = embed(message.guild.id, null, message.content).setAuthor({ name: message.author.username, iconURL: message.author.displayAvatarURL() })
    .addFields({ name: 'Source', value: `[Jump to message](${message.url})` }).setTimestamp(message.createdAt);
  const files = [...message.attachments.values()];
  const image = files.find((a) => a.contentType?.startsWith('image/'))?.url || message.embeds.find((x) => x.image || x.thumbnail)?.image?.url;
  if (image) e.setImage(image);
  const others = files.filter((a) => a.url !== image).map((a) => `[${a.name}](${a.url})`).join('\n');
  if (others) e.addFields({ name: 'Attachments', value: others.slice(0, 1024) });
  const payload = { content: `${s.emoji} **${count}** • <#${message.channelId}>`, embeds: [e] };
  if (post) return post.edit(payload);
  const sent = await board.send(payload);
  db.run('INSERT OR REPLACE INTO starboard VALUES(?,?,?)', message.id, message.guild.id, sent.id);
}
async function remove(message) {
  const saved = db.get('SELECT * FROM starboard WHERE message=?', message.id);
  if (!saved) return;
  const board = message.client.channels.cache.get(db.config(saved.guild).starboard.channel);
  await board?.messages.delete(saved.star_message).catch(() => {});
  db.run('DELETE FROM starboard WHERE message=?', message.id);
}
module.exports = { refresh, remove };
