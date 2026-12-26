const { PermissionFlagsBits: P, ChannelType, ButtonStyle, StringSelectMenuBuilder, AttachmentBuilder, MessageFlags } = require('discord.js');
const db = require('../db');
const { fail, embed, row, button, logTo } = require('../util');
const { command, component, opt } = require('../registry');
const { render, load } = require('./embeds');

const VIEW = ['ViewChannel', 'SendMessages', 'ReadMessageHistory', 'AttachFiles'];
const isStaff = (member) => member.permissions.has(P.ManageGuild) || db.config(member.guild.id).ticket.staff.some((r) => member.roles.cache.has(r));

const controls = (status) => [row(...(status === 'open'
  ? [button('ticket:claim', 'Claim', ButtonStyle.Success, '🙋'), button('ticket:close', 'Close', ButtonStyle.Secondary, '🔒')]
  : [button('ticket:reopen', 'Reopen', ButtonStyle.Primary, '🔓'), button('ticket:delete', 'Delete', ButtonStyle.Danger, '🗑️')]),
  button('ticket:transcript', 'Transcript', ButtonStyle.Secondary, '📄'))];

async function transcript(channel) {
  const lines = [];
  let before;
  for (let n = 0; n < 50; n++) { // up to 5000 messages
    const batch = await channel.messages.fetch({ limit: 100, before });
    for (const m of batch.values()) {
      const extra = [...m.attachments.values()].map((a) => a.url).concat(m.embeds.map((e) => `[embed: ${e.title || ''} ${e.description || ''}]`));
      lines.push(`[${m.createdAt.toISOString()}] ${m.author.tag}: ${m.content} ${extra.join(' ')}`.trim());
    }
    if (batch.size < 100) break;
    before = batch.last().id;
  }
  return new AttachmentBuilder(Buffer.from(lines.reverse().join('\n') || '(empty)'), { name: `${channel.name}.txt` });
}
async function log(guild, text, channel) {
  await logTo(guild, db.config(guild.id).ticket.log, { embeds: [embed(guild.id, '🎫 Ticket log', text)], files: channel ? [await transcript(channel)] : [] });
}

command({ name: 'ticket', desc: 'Ticket system', perm: P.ManageGuild, subs: {
  setup: { desc: 'Staff role, category and logs', options: [opt('staff:role', 'Adds or removes a staff role'), opt('category:channel'), opt('log:channel')], run: async (ctx) => {
    const { staff, category, log: logCh } = ctx.args;
    if (category && category.type !== ChannelType.GuildCategory) fail('Pick a category.');
    const c = db.update(ctx.guild.id, ({ ticket: t }) => {
      if (staff) t.staff = t.staff.includes(staff.id) ? t.staff.filter((x) => x !== staff.id) : [...t.staff, staff.id];
      if (category) t.category = category.id;
      if (logCh) t.log = logCh.id;
    });
    await ctx.reply(`✅ Staff: ${c.ticket.staff.map((r) => `<@&${r}>`).join(' ') || 'none'} • Logs: ${c.ticket.log ? `<#${c.ticket.log}>` : 'none'}`);
  } },
  type: { desc: 'Add or remove a ticket type', options: [opt('change:string!', 'Change', { choices: ['add', 'remove'] }), opt('name:string!', 'Ticket type name'), opt('description:string'), opt('emoji:string')], run: async (ctx) => {
    const name = ctx.args.name.slice(0, 50);
    db.update(ctx.guild.id, ({ ticket: t }) => {
      t.types = t.types.filter((x) => x.name.toLowerCase() !== name.toLowerCase());
      if (ctx.args.change === 'add') {
        if (t.types.length >= 25) fail('Max 25 types.');
        t.types.push({ name, description: ctx.args.description?.slice(0, 100), emoji: ctx.args.emoji });
      }
    });
    await ctx.reply('✅ Ticket types updated. Republish your panel.');
  } },
  panel: { desc: 'Publish the ticket panel', options: [opt('channel:channel!'), opt('embed:string', 'Saved embed name')], run: async (ctx) => {
    const { types } = db.config(ctx.guild.id).ticket;
    if (!types.length) fail('Add a type first with `/ticket type`.');
    const menu = new StringSelectMenuBuilder().setCustomId('ticket:open').setPlaceholder('Open a ticket…')
      .addOptions(types.map((t) => ({ label: t.name, value: t.name, ...(t.description && { description: t.description }), ...(t.emoji && { emoji: t.emoji }) })));
    const view = ctx.args.embed ? render(ctx.guild.id, load(ctx.guild.id, ctx.args.embed)) : { embeds: [embed(ctx.guild.id, '🎫 Support', 'Pick a category below to open a private ticket.')] };
    await ctx.args.channel.send({ ...view, components: [row(menu)] });
    await ctx.reply('Panel published.');
  } },
} });

const opening = new Set();
async function open(i) {
  const type = i.values[0];
  const g = i.guild;
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  await i.message.edit({ components: i.message.components }).catch(() => {}); // reset the dropdown
  const key = `${g.id}:${i.user.id}`;
  if (opening.has(key)) fail('Your ticket is already being created.');
  opening.add(key);
  try {
    for (const t of db.all("SELECT * FROM tickets WHERE guild=? AND user=? AND type=? AND status='open'", g.id, i.user.id, type)) {
      if (g.channels.cache.has(t.channel)) fail(`You already have one: <#${t.channel}>`);
      db.run("UPDATE tickets SET status='deleted' WHERE id=?", t.id);
    }
    const { ticket: s } = db.update(g.id, (c) => { c.ticket.counter++; });
    if (!s.types.some((t) => t.name === type)) fail('That ticket type no longer exists.');
    const staff = s.staff.filter((r) => g.roles.cache.has(r));
    const channel = await g.channels.create({
      name: `ticket-${String(s.counter).padStart(4, '0')}-${type}`.slice(0, 90),
      parent: g.channels.cache.has(s.category) ? s.category : null,
      permissionOverwrites: [
        { id: g.id, deny: [P.ViewChannel] },
        { id: g.members.me.id, allow: [...VIEW, 'ManageChannels'].map((x) => P[x]) },
        ...[i.user.id, ...staff].map((id) => ({ id, allow: VIEW.map((x) => P[x]) })),
      ],
    });
    db.run("INSERT INTO tickets(guild,channel,user,type,number,status) VALUES(?,?,?,?,?,'open')", g.id, channel.id, i.user.id, type, s.counter);
    await channel.send({ content: `<@${i.user.id}> ${staff.map((r) => `<@&${r}>`).join(' ')}`, allowedMentions: { users: [i.user.id], roles: staff },
      embeds: [embed(g.id, `${type} • #${s.counter}`, 'Describe your issue. Staff will be with you soon.')], components: controls('open') });
    await log(g, `#${s.counter} (${type}) opened by <@${i.user.id}>`);
    await i.editReply(`Your ticket: <#${channel.id}>`);
  } finally { opening.delete(key); }
}

component('ticket', async (i, [action]) => {
  if (action === 'open') return open(i);
  const t = db.get('SELECT * FROM tickets WHERE channel=?', i.channelId) || fail('This is not a ticket.');
  const owner = i.user.id === t.user, staff = isStaff(i.member);
  if (action === 'close' ? !(owner || staff) : !staff) fail('Staff only.');
  await i.deferReply();
  const who = `<@${i.user.id}>`;
  if (action === 'claim') {
    if (t.claimed) fail(`Already claimed by <@${t.claimed}>.`);
    db.run('UPDATE tickets SET claimed=? WHERE id=?', i.user.id, t.id);
    await i.editReply(`🙋 Claimed by ${who}`);
    await log(i.guild, `#${t.number} claimed by ${who}`);
  } else if (action === 'transcript') {
    await i.editReply({ content: 'Transcript:', files: [await transcript(i.channel)] });
  } else if (action === 'close' || action === 'reopen') {
    const closing = action === 'close';
    if ((t.status === 'closed') === closing) fail(`Already ${t.status}.`);
    await i.channel.permissionOverwrites.edit(t.user, { ViewChannel: !closing, SendMessages: !closing });
    db.run('UPDATE tickets SET status=? WHERE id=?', closing ? 'closed' : 'open', t.id);
    await i.editReply({ content: `${closing ? '🔒 Closed' : '🔓 Reopened'} by ${who}`, components: controls(closing ? 'closed' : 'open') });
    await log(i.guild, `#${t.number} ${closing ? 'closed' : 'reopened'} by ${who}`, closing ? i.channel : null);
  } else if (action === 'delete') {
    await i.editReply('Deleting in 5 seconds…');
    await log(i.guild, `#${t.number} deleted by ${who}`, i.channel);
    db.run("UPDATE tickets SET status='deleted' WHERE id=?", t.id);
    setTimeout(() => i.channel.delete().catch(() => {}), 5000);
  }
});
