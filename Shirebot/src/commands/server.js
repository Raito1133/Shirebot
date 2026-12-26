const { PermissionFlagsBits: P, ChannelType, AttachmentBuilder } = require('discord.js');
const db = require('../db');
const { fail, embed, audit, confirm } = require('../util');
const { command, opt } = require('../registry');

const info = (name, desc, build) => command({ name, desc, public: true, run: async (ctx) => ctx.reply(await build(ctx.guild)) });

info('serverinfo', 'Server information', async (g) => ({ embeds: [embed(g.id, g.name).setThumbnail(g.iconURL()).addFields(
  { name: 'Owner', value: `<@${g.ownerId}>`, inline: true }, { name: 'Members', value: `${g.memberCount}`, inline: true },
  { name: 'Created', value: `<t:${Math.floor(g.createdTimestamp / 1000)}:D>`, inline: true },
  { name: 'Roles', value: `${g.roles.cache.size}`, inline: true }, { name: 'Channels', value: `${g.channels.cache.size}`, inline: true },
  { name: 'Boosts', value: `${g.premiumSubscriptionCount ?? 0} (tier ${g.premiumTier})`, inline: true })] }));
info('serverstats', 'Server statistics', async (g) => {
  const members = await g.members.fetch();
  const count = (t) => g.channels.cache.filter((c) => c.type === t).size;
  const bots = members.filter((m) => m.user.bot).size;
  return { embeds: [embed(g.id, '📊 Server statistics', `👤 Humans: **${members.size - bots}**\n🤖 Bots: **${bots}**\n💬 Text: **${count(ChannelType.GuildText)}**\n🔊 Voice: **${count(ChannelType.GuildVoice)}**\n📁 Categories: **${count(ChannelType.GuildCategory)}**\n😀 Emojis: **${g.emojis.cache.size}**`)] };
});
for (const [name, label, fn] of [['servericon', 'icon', 'iconURL'], ['serverbanner', 'banner', 'bannerURL']]) {
  info(name, `Show the server ${label}`, async (g) => {
    const url = g[fn]({ size: 4096 }) || fail(`This server has no ${label}.`);
    return { embeds: [embed(g.id, `${g.name} ${label}`, `[Download](${url})`).setImage(url)] };
  });
}
command({ name: 'servername', desc: 'Rename the server', perm: P.ManageGuild, options: [opt('name:string!', 'New name')], run: async (ctx) => {
  const { name } = ctx.args;
  if (name.length < 2 || name.length > 100) fail('Names are 2–100 characters.');
  await confirm(ctx, `Rename the server to **${name}**?`, async () => {
    const old = ctx.guild.name;
    await ctx.guild.setName(name, ctx.user.tag);
    await audit(ctx.guild, 'Server renamed', `<@${ctx.user.id}>: ${old} → ${name}`);
    return 'Server renamed.';
  });
} });

// ---- Locks: remember only the bits we change, so other permissions stay as they were ----
const BITS = ['SendMessages', 'SendMessagesInThreads'];
async function lock(channel, kind) {
  if (db.get('SELECT 1 FROM locks WHERE channel=? AND kind=?', channel.id, kind)) return false;
  const o = channel.permissionOverwrites.cache.get(channel.guild.id);
  const prev = Object.fromEntries(BITS.map((b) => [b, o?.allow.has(P[b]) ? true : o?.deny.has(P[b]) ? false : null]));
  await channel.permissionOverwrites.edit(channel.guild.id, Object.fromEntries(BITS.map((b) => [b, false])));
  db.run('INSERT INTO locks VALUES(?,?,?,?)', channel.id, channel.guild.id, kind, JSON.stringify(prev));
  return true;
}
async function unlock(channel, kind) {
  const saved = db.get('SELECT prev FROM locks WHERE channel=? AND kind=?', channel.id, kind);
  if (!saved) return false;
  // If another kind of lock is still active, hand it our original state instead of unlocking.
  const other = db.get('SELECT kind FROM locks WHERE channel=? AND kind<>?', channel.id, kind);
  if (other) db.run('UPDATE locks SET prev=? WHERE channel=? AND kind=?', saved.prev, channel.id, other.kind);
  else await channel.permissionOverwrites.edit(channel.guild.id, JSON.parse(saved.prev));
  db.run('DELETE FROM locks WHERE channel=? AND kind=?', channel.id, kind);
  return true;
}
function pick(ctx, fallback) {
  const ids = [...(ctx.args.channels || '').matchAll(/\d{15,21}/g)].map((m) => m[0]);
  if (ctx.args.channels && !ids.length) fail('Mention the channels, e.g. #general #chat');
  const list = ids.length ? ids.map((id) => ctx.guild.channels.cache.get(id)) : fallback();
  return list.filter((c) => c?.permissionOverwrites);
}
const textChannels = (g) => [...g.channels.cache.filter((c) => [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum].includes(c.type)).values()];
for (const [name, fn, kind, whole] of [['uwulock', lock, 'uwu', false], ['uwunlock', unlock, 'uwu', false], ['serverlock', lock, 'server', true], ['serverunlock', unlock, 'server', true]]) {
  command({ name, desc: `${fn === lock ? 'Lock' : 'Unlock'} ${whole ? 'the server or chosen channels' : 'one or more channels'}`, perm: whole ? P.Administrator : P.ManageChannels,
    options: [opt('channels:string', 'Mention one or more channels')], run: async (ctx) => {
      const list = pick(ctx, () => (whole ? textChannels(ctx.guild) : [ctx.channel]));
      // You may only change channels you could manage by hand.
      if (list.some((c) => !c.permissionsFor(ctx.member).has(P.ManageChannels))) fail("You can't manage one of those channels.");
      let done = 0, failed = 0;
      for (const c of list) { try { if (await fn(c, kind)) done++; } catch { failed++; } }
      await audit(ctx.guild, name, `<@${ctx.user.id}> changed ${done} channel(s)`);
      await ctx.reply(`${fn === lock ? '🔒 Locked' : '🔓 Unlocked'} ${done} channel(s).${failed ? ` ${failed} failed (check my permissions).` : ''}`);
    } });
}

command({ name: 'slowmode', desc: 'Set channel slowmode', perm: P.ManageChannels, options: [opt('seconds:int!', '0 turns it off', { min: 0, max: 21600 }), opt('channel:channel')], run: async (ctx) => {
  const ch = ctx.args.channel || ctx.channel;
  if (!ch.setRateLimitPerUser || !ch.permissionsFor(ctx.member).has(P.ManageChannels)) fail("You can't set slowmode there.");
  await ch.setRateLimitPerUser(ctx.args.seconds, ctx.user.tag);
  await audit(ctx.guild, 'Slowmode', `<@${ctx.user.id}> set <#${ch.id}> to ${ctx.args.seconds}s`);
  await ctx.reply(`Slowmode set to ${ctx.args.seconds}s.`);
} });

command({ name: 'announce', desc: 'Send an announcement embed', perm: P.ManageGuild,
  options: [opt('channel:channel!'), opt('title:string!'), opt('message:string!', 'Use \\n for new lines'), opt('color:string', 'Hex, e.g. #ff99cc', { namedOnly: true }), opt('image:attachment'), opt('ping:role', 'Role to ping', { namedOnly: true })], run: async (ctx) => {
    const a = ctx.args;
    if (!a.channel.isTextBased() || !a.channel.permissionsFor(ctx.member).has(P.SendMessages)) fail("You can't post there.");
    if (a.ping && !a.ping.mentionable && !ctx.member.permissions.has(P.MentionEveryone)) fail("You don't have permission to ping that role.");
    const e = embed(ctx.guild.id, a.title, a.message.replaceAll('\\n', '\n'));
    if (a.color) { if (!/^#[0-9a-f]{6}$/i.test(a.color)) fail('Color must look like #ff99cc'); e.setColor(a.color); }
    const files = [];
    if (a.image) {
      if (!a.image.contentType?.startsWith('image/')) fail('Attach an image or GIF.');
      const file = `image.${a.image.contentType.split('/')[1]}`;
      files.push(new AttachmentBuilder(a.image.url, { name: file }));
      e.setImage(`attachment://${file}`);
    }
    await a.channel.send({ content: a.ping ? `${a.ping}` : undefined, embeds: [e], files, allowedMentions: { roles: a.ping ? [a.ping.id] : [] } });
    await audit(ctx.guild, 'Announcement', `<@${ctx.user.id}> announced in <#${a.channel.id}>`);
    await ctx.reply('📣 Sent.');
  } });

command({ name: 'purge', desc: 'Bulk delete recent messages', perm: P.ManageMessages,
  options: [opt('amount:int!', '1-100 recent messages to check', { min: 1, max: 100 }), opt('user:user'), opt('contains:string'), opt('filter:string', 'Type filter', { choices: ['bots', 'links', 'files'] })], run: async (ctx) => {
    const { amount, user, contains, filter } = ctx.args;
    if (!ctx.channel.permissionsFor(ctx.member).has(P.ManageMessages)) fail("You can't manage messages here.");
    const found = await ctx.channel.messages.fetch({ limit: amount, before: ctx.message?.id });
    const match = found.filter((m) => !m.pinned && m.id !== ctx.interaction?.id && (!user || m.author.id === user.id)
      && (!contains || m.content.toLowerCase().includes(contains.toLowerCase()))
      && (filter !== 'bots' || m.author.bot) && (filter !== 'links' || /https?:\/\//i.test(m.content)) && (filter !== 'files' || m.attachments.size));
    await confirm(ctx, `Delete ${match.size} message(s)?`, async () => {
      const gone = await ctx.channel.bulkDelete(match, true); // Discord refuses messages older than 14 days
      await audit(ctx.guild, 'Purge', `<@${ctx.user.id}> deleted ${gone.size} in <#${ctx.channel.id}>`);
      return `Deleted ${gone.size}. Messages older than 14 days can't be bulk deleted.`;
    });
  } });

// ---- Backups, nuke, restore ----
function backup(ch) {
  const data = { name: ch.name, type: ch.type, topic: ch.topic, nsfw: ch.nsfw, parent: ch.parentId, position: ch.rawPosition,
    rateLimitPerUser: ch.rateLimitPerUser, bitrate: ch.bitrate, userLimit: ch.userLimit,
    overwrites: ch.permissionOverwrites.cache.map((o) => ({ id: o.id, type: o.type, allow: o.allow.bitfield.toString(), deny: o.deny.bitfield.toString() })) };
  return Number(db.run('INSERT INTO backups(guild,channel,data,at) VALUES(?,?,?,?)', ch.guild.id, ch.id, JSON.stringify(data), Date.now()).lastInsertRowid);
}
/** Point saved settings at the replacement channel. */
function remap(guildId, from, to) {
  const row = db.get('SELECT data FROM guild_config WHERE guild=?', guildId);
  if (row) db.run('UPDATE guild_config SET data=? WHERE guild=?', row.data.replaceAll(from, to), guildId);
  for (const t of ['sticky', 'reaction_roles']) db.run(`UPDATE ${t} SET channel=? WHERE channel=?`, to, from);
}
command({ name: 'nuke', desc: 'Recreate a channel (deletes its messages)', perm: P.ManageChannels, options: [opt('channel:channel')], run: async (ctx) => {
  const ch = ctx.args.channel || ctx.channel;
  if (!ch.clone || ch.isThread() || ch.type === ChannelType.GuildCategory) fail("That channel can't be nuked.");
  if (!ch.permissionsFor(ctx.member).has(P.ManageChannels)) fail("You can't manage that channel.");
  await confirm(ctx, `⚠️ Delete ALL messages in ${ch} by recreating it? This can't be undone.`, async () => {
    const id = backup(ch);
    const position = ch.rawPosition;
    const copy = await ch.clone({ reason: `Nuke by ${ctx.user.tag}` });
    await ch.delete(`Nuke by ${ctx.user.tag}`);
    await copy.setPosition(position).catch(() => {});
    remap(ctx.guild.id, ch.id, copy.id);
    await audit(ctx.guild, 'Channel nuked', `<@${ctx.user.id}> nuked #${copy.name} → <#${copy.id}> (backup ${id})`);
    await copy.send('💥 Channel recreated.').catch(() => {});
    return `Done. Backup #${id}.`;
  });
} });

command({ name: 'restore', desc: 'Restore a channel’s settings from a backup', perm: P.Administrator, options: [opt('id:int', 'Backup number; leave empty to list')], run: async (ctx) => {
  const g = ctx.guild;
  if (!ctx.args.id) {
    const rows = db.all('SELECT * FROM backups WHERE guild=? ORDER BY id DESC LIMIT 15', g.id);
    return ctx.reply(rows.map((r) => `**#${r.id}** ${JSON.parse(r.data).name} <t:${Math.floor(r.at / 1000)}:R>`).join('\n') || 'No backups yet.');
  }
  const row = db.get('SELECT * FROM backups WHERE id=? AND guild=?', ctx.args.id, g.id) || fail('No such backup here.');
  const d = JSON.parse(row.data);
  await confirm(ctx, `Restore settings of **#${d.name}** (backup ${row.id})? Messages can't be restored.`, async () => {
    const options = { name: d.name, parent: g.channels.cache.has(d.parent) ? d.parent : null,
      permissionOverwrites: d.overwrites.filter((o) => o.type === 1 || g.roles.cache.has(o.id)).map((o) => ({ id: o.id, type: o.type, allow: BigInt(o.allow), deny: BigInt(o.deny) })) };
    for (const k of ['topic', 'nsfw', 'rateLimitPerUser', 'bitrate', 'userLimit']) if (d[k] !== null && d[k] !== undefined) options[k] = d[k];
    // After a nuke the old id is gone, so look for the replacement by name.
    let ch = g.channels.cache.get(row.channel) || g.channels.cache.find((c) => c.name === d.name && c.type === d.type);
    if (ch) await ch.edit(options); else ch = await g.channels.create({ ...options, type: d.type });
    await ch.setPosition(d.position).catch(() => {});
    await audit(g, 'Channel restored', `<@${ctx.user.id}> restored <#${ch.id}> from backup ${row.id}`);
    return `Restored <#${ch.id}>.`;
  });
} });

module.exports = { lock, unlock, backup };
