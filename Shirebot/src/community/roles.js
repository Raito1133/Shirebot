const { PermissionFlagsBits: P, StringSelectMenuBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const db = require('../db');
const { fail, embed, row, button, assertSafeRole, assertCanGrant } = require('../util');
const { command, component, opt } = require('../registry');
const { render, load } = require('./embeds');

/** "<:name:123>" -> "123", unicode emoji stays as is. */
const emojiKey = (text) => /<a?:\w+:(\d+)>/.exec(text)?.[1] ?? text.trim().replace(/\uFE0F/g, '');
const keyOf = (emoji) => emoji.id ?? emoji.name.replace(/\uFE0F/g, '');

async function findMessage(ctx, id, channel = ctx.channel) {
  if (!channel.isTextBased() || !channel.permissionsFor(ctx.member).has(P.ViewChannel)) fail("You can't see that channel.");
  return channel.messages.fetch(/\d{15,21}(?!.*\d{15,21})/.exec(id)?.[0] ?? fail('Give a message ID or link.')).catch(() => fail('Message not found. Pass `channel` too.'));
}

// ---- Reaction roles ----
command({ name: 'reactionrole', desc: 'Emoji reaction roles', perm: P.ManageRoles, subs: {
  add: { desc: 'Attach a role to an emoji on a message', options: [opt('message:string!', 'Message ID or link'), opt('emoji:string!'), opt('role:role!'), opt('channel:channel'), opt('removable:bool', 'Remove role when unreacted (default yes)')], run: async (ctx) => {
    assertCanGrant(ctx.member, ctx.args.role);
    const msg = await findMessage(ctx, ctx.args.message, ctx.args.channel);
    await msg.react(ctx.args.emoji.trim()).catch(() => fail("I can't use that emoji."));
    db.run('INSERT OR REPLACE INTO reaction_roles VALUES(?,?,?,?,?,?)', ctx.guild.id, msg.channelId, msg.id, emojiKey(ctx.args.emoji), ctx.args.role.id, ctx.args.removable === false ? 0 : 1);
    await ctx.reply('✅ Reaction role saved.');
  } },
  remove: { desc: 'Remove a reaction role', options: [opt('message:string!'), opt('emoji:string!')], run: async (ctx) => {
    const id = /\d{15,21}(?!.*\d{15,21})/.exec(ctx.args.message)?.[0] ?? '';
    const r = db.run('DELETE FROM reaction_roles WHERE guild=? AND message=? AND emoji=?', ctx.guild.id, id, emojiKey(ctx.args.emoji));
    await ctx.reply(r.changes ? 'Removed.' : 'No such entry.');
  } },
  list: { desc: 'All reaction roles', options: [], run: (ctx) => ctx.reply(db.all('SELECT * FROM reaction_roles WHERE guild=?', ctx.guild.id).map((r) => `<#${r.channel}> \`${r.message}\` ${/^\d+$/.test(r.emoji) ? `<:e:${r.emoji}>` : r.emoji} → <@&${r.role}>`).join('\n').slice(0, 2000) || 'None.') },
} });

async function onReaction(reaction, user, added) {
  const r = db.get('SELECT * FROM reaction_roles WHERE message=? AND emoji=?', reaction.message.id, keyOf(reaction.emoji));
  if (!r || (!added && !r.removable)) return;
  const guild = reaction.client.guilds.cache.get(r.guild);
  const member = await guild?.members.fetch(user.id).catch(() => null);
  if (!member) return;
  try { assertSafeRole(guild.roles.cache.get(r.role)); await member.roles[added ? 'add' : 'remove'](r.role); }
  catch (e) { console.error('Reaction role:', e.message); }
}

// ---- Self roles ----
function panel(guild, style) {
  const s = db.config(guild.id).selfrole;
  const roles = s.roles.map((r) => ({ ...r, obj: guild.roles.cache.get(r.id) })).filter((r) => r.obj);
  if (!roles.length) fail('Add roles first with `/selfrole add`.');
  if (style === 'buttons') {
    const all = roles.map((r) => button(`self:${r.id}`, (r.label || r.obj.name).slice(0, 80), ButtonStyle.Secondary, r.emoji));
    return Array.from({ length: Math.ceil(all.length / 5) }, (_, i) => row(...all.slice(i * 5, i * 5 + 5)));
  }
  const max = s.limit ? Math.min(s.limit, roles.length) : roles.length;
  return [row(new StringSelectMenuBuilder().setCustomId('self:menu').setPlaceholder('Pick your roles').setMinValues(0).setMaxValues(max)
    .addOptions(roles.map((r) => ({ label: (r.label || r.obj.name).slice(0, 100), value: r.id, ...(r.emoji && { emoji: r.emoji }) }))))];
}
command({ name: 'selfrole', desc: 'Self-assignable roles', perm: P.ManageRoles, subs: {
  add: { desc: 'Allow a role', options: [opt('role:role!'), opt('label:string'), opt('emoji:string')], run: async (ctx) => {
    const { role, label, emoji } = ctx.args;
    assertCanGrant(ctx.member, role);
    db.update(ctx.guild.id, ({ selfrole: s }) => {
      s.roles = [...s.roles.filter((r) => r.id !== role.id), { id: role.id, label, emoji }];
      if (s.roles.length > 25) fail('Max 25 roles.');
    });
    await ctx.reply(`✅ ${role.name} is self-assignable.`);
  } },
  remove: { desc: 'Disallow a role', options: [opt('role:role!')], run: async (ctx) => {
    db.update(ctx.guild.id, ({ selfrole: s }) => { s.roles = s.roles.filter((r) => r.id !== ctx.args.role.id); });
    await ctx.reply('Removed.');
  } },
  limit: { desc: 'Max self roles per member (0 = none)', options: [opt('max:int!', 'Limit', { min: 0, max: 25 })], run: async (ctx) => {
    db.update(ctx.guild.id, ({ selfrole: s }) => { s.limit = ctx.args.max; });
    await ctx.reply('Limit saved.');
  } },
  panel: { desc: 'Publish a panel', options: [opt('style:string!', 'Style', { choices: ['dropdown', 'buttons'] }), opt('channel:channel'), opt('embed:string')], run: async (ctx) => {
    const ch = ctx.args.channel || ctx.channel;
    const view = ctx.args.embed ? render(ctx.guild.id, load(ctx.guild.id, ctx.args.embed)) : { embeds: [embed(ctx.guild.id, '🎭 Self roles', 'Choose your roles below.')] };
    await ch.send({ ...view, components: panel(ctx.guild, ctx.args.style) });
    await ctx.reply('Published.');
  } },
} });

component('self', async (i, [what]) => {
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const s = db.config(i.guildId).selfrole;
  const allowed = s.roles.map((r) => r.id);
  const have = new Set(allowed.filter((id) => i.member.roles.cache.has(id)));
  const want = new Set(have);
  if (what === 'menu') {
    for (const o of i.component.options) want.delete(o.value);
    i.values.forEach((v) => want.add(v));
  } else want.has(what) ? want.delete(what) : want.add(what);
  const add = [...want].filter((id) => !have.has(id)), remove = [...have].filter((id) => !want.has(id));
  if ([...add, ...remove].some((id) => !allowed.includes(id))) fail('That role is no longer self-assignable.');
  if (add.length && s.limit && want.size > s.limit) fail(`You can have at most ${s.limit} of these roles.`);
  add.forEach((id) => assertSafeRole(i.guild.roles.cache.get(id)));
  if (add.length) await i.member.roles.add(add);
  if (remove.length) await i.member.roles.remove(remove);
  await i.editReply(`Updated: +${add.length} / −${remove.length}`);
});

// ---- Self-react: approved members ask the bot to react for them ----
command({ name: 'selfreact', desc: 'Configure who can use /react', perm: P.ManageGuild, subs: {
  role: { desc: 'Set the allowed role', options: [opt('role:role!')], run: async (ctx) => {
    db.update(ctx.guild.id, (c) => { c.selfreact.role = ctx.args.role.id; });
    await ctx.reply(`✅ ${ctx.args.role.name} can use /react.`);
  } },
  emoji: { desc: 'Toggle an allowed emoji (none set = any)', options: [opt('emoji:string!')], run: async (ctx) => {
    const e = ctx.args.emoji.trim();
    const c = db.update(ctx.guild.id, ({ selfreact: s }) => { s.emojis = s.emojis.includes(e) ? s.emojis.filter((x) => x !== e) : [...s.emojis, e]; });
    await ctx.reply(`Allowed: ${c.selfreact.emojis.join(' ') || 'any'}`);
  } },
  channel: { desc: 'Toggle an allowed channel (none set = all)', options: [opt('channel:channel!')], run: async (ctx) => {
    const id = ctx.args.channel.id;
    const c = db.update(ctx.guild.id, ({ selfreact: s }) => { s.channels = s.channels.includes(id) ? s.channels.filter((x) => x !== id) : [...s.channels, id]; });
    await ctx.reply(`Channels: ${c.selfreact.channels.map((x) => `<#${x}>`).join(' ') || 'all'}`);
  } },
} });
command({ name: 'react', desc: 'Have the bot react to a message', options: [opt('emoji:string!'), opt('message:string', 'ID or link (or reply to it)')], run: async (ctx) => {
  const s = db.config(ctx.guild.id).selfreact;
  if (!s.role || !ctx.member.roles.cache.has(s.role)) fail("You don't have the self-react role.");
  if (s.channels.length && !s.channels.includes(ctx.channel.id)) fail('Self-react is not allowed in this channel.');
  const emoji = ctx.args.emoji.trim();
  if (s.emojis.length && !s.emojis.map(emojiKey).includes(emojiKey(emoji))) fail(`Allowed emojis: ${s.emojis.join(' ')}`);
  const id = ctx.args.message || ctx.message?.reference?.messageId || fail('Give a message ID, or reply to the message.');
  const msg = await findMessage(ctx, id);
  await msg.react(emoji).catch(() => fail("I can't use that emoji there."));
  await ctx.reply('✅ Reacted.');
} });

module.exports = { onReaction, emojiKey, keyOf };
