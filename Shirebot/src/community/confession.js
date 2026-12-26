const { PermissionFlagsBits: P, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags } = require('discord.js');
const db = require('../db');
const { fail, embed, row, button, logTo } = require('../util');
const { command, component, opt } = require('../registry');
const { render, load } = require('./embeds');

const set = (ctx, fn, note) => { db.update(ctx.guild.id, ({ confession }) => fn(confession)); return ctx.reply(`✅ ${note}`); };
const text = (ch) => (ch.isTextBased() ? ch.id : fail('Pick a text channel.'));

command({ name: 'confession', desc: 'Anonymous confessions', perm: P.ManageGuild, subs: {
  setup: { desc: 'Configure', options: [opt('channel:channel!', 'Public channel'), opt('review:bool', 'Approve before posting'), opt('review_channel:channel', 'Private staff channel'), opt('cooldown:int', 'Seconds between confessions', { min: 0, max: 86400 })], run: (ctx) => {
    const a = ctx.args;
    const current = db.config(ctx.guild.id).confession;
    if (a.review && !a.review_channel && !current.reviewChannel) fail('Review needs a `review_channel`.');
    if (a.review_channel?.permissionsFor(ctx.guild.roles.everyone).has(P.ViewChannel)) fail('The review channel must be hidden from @everyone.');
    return set(ctx, (c) => {
      c.channel = text(a.channel); c.enabled = true;
      if (a.review !== undefined) c.review = a.review;
      if (a.review_channel) c.reviewChannel = text(a.review_channel);
      if (a.cooldown !== undefined) c.cooldown = a.cooldown;
    }, 'Confessions configured.');
  } },
  channel: { desc: 'Change the channel', options: [opt('channel:channel!')], run: (ctx) => set(ctx, (c) => { c.channel = text(ctx.args.channel); }, 'Channel updated.') },
  enable: { desc: 'Turn on', options: [], run: (ctx) => set(ctx, (c) => { c.enabled = true; }, 'Confessions on.') },
  disable: { desc: 'Turn off', options: [], run: (ctx) => set(ctx, (c) => { c.enabled = false; }, 'Confessions off.') },
  panel: { desc: 'Publish the panel', options: [opt('channel:channel'), opt('embed:string')], run: async (ctx) => {
    const view = ctx.args.embed ? render(ctx.guild.id, load(ctx.guild.id, ctx.args.embed)) : { embeds: [embed(ctx.guild.id, '💌 Confessions', 'Press the button to send an anonymous confession.')] };
    await (ctx.args.channel || ctx.channel).send({ ...view, components: [row(button('conf:new', 'Confess', ButtonStyle.Primary, '💌'))] });
    await ctx.reply('Panel published.');
  } },
  block: { desc: 'Block whoever sent a confession (identity stays hidden)', options: [opt('id:int!', 'Confession number')], run: (ctx) => {
    const c = db.get('SELECT user FROM confessions WHERE id=? AND guild=?', ctx.args.id, ctx.guild.id) || fail('No such confession.');
    return set(ctx, (s) => { if (!s.blocked.includes(c.user)) s.blocked.push(c.user); }, `Author of #${ctx.args.id} is blocked.`);
  } },
  unblockall: { desc: 'Clear the block list', options: [], run: (ctx) => set(ctx, (s) => { s.blocked = []; }, 'Block list cleared.') },
} });

const publicEmbed = (c) => embed(c.guild, `💌 Confession #${c.id}`, c.content);
async function publish(guild, c) {
  const ch = guild.channels.cache.get(db.config(guild.id).confession.channel) || fail('The confession channel is missing.');
  await ch.send({ embeds: [publicEmbed(c)], allowedMentions: { parse: [] } });
}
function check(i) {
  const s = db.config(i.guildId).confession;
  if (!s.enabled) fail('Confessions are turned off.');
  if (s.blocked.includes(i.user.id)) fail("You can't send confessions here.");
  const last = db.get('SELECT at FROM confessions WHERE guild=? AND user=? ORDER BY id DESC', i.guildId, i.user.id);
  if (last && Date.now() - last.at < s.cooldown * 1000) fail(`Wait until <t:${Math.ceil(last.at / 1000 + s.cooldown)}:T>.`);
  return s;
}

component('conf', async (i, [action, id]) => {
  if (action === 'new') {
    check(i);
    const input = new TextInputBuilder().setCustomId('text').setLabel('Your confession').setStyle(TextInputStyle.Paragraph).setMinLength(5).setMaxLength(2000).setRequired(true);
    return i.showModal(new ModalBuilder().setCustomId('conf:submit').setTitle('Anonymous confession').addComponents(row(input)));
  }
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  if (action === 'submit') {
    const s = check(i);
    const content = i.fields.getTextInputValue('text');
    const status = s.review ? 'pending' : 'published';
    const cid = Number(db.run('INSERT INTO confessions(guild,user,content,status,at) VALUES(?,?,?,?,?)', i.guildId, i.user.id, content, status, Date.now()).lastInsertRowid);
    const c = { id: cid, guild: i.guildId, content };
    if (s.review) {
      const review = i.guild.channels.cache.get(s.reviewChannel) || fail('The review channel is missing.');
      await review.send({ embeds: [publicEmbed(c)], allowedMentions: { parse: [] }, components: [row(button(`conf:yes:${cid}`, 'Approve', ButtonStyle.Success), button(`conf:no:${cid}`, 'Reject', ButtonStyle.Danger))] });
    } else await publish(i.guild, c);
    return i.editReply(s.review ? 'Sent for review. Your name is not shown.' : 'Posted anonymously.');
  }
  if (!i.memberPermissions.has(P.ManageMessages)) fail('Staff only.');
  const status = action === 'yes' ? 'published' : 'rejected';
  // Claim the row first so two moderators can't both act on it.
  if (!db.run("UPDATE confessions SET status=? WHERE id=? AND guild=? AND status='pending'", status, +id, i.guildId).changes) fail('Already handled.');
  if (action === 'yes') {
    try { await publish(i.guild, db.get('SELECT * FROM confessions WHERE id=?', +id)); }
    catch (e) { db.run("UPDATE confessions SET status='pending' WHERE id=?", +id); throw e; }
  }
  await i.message.edit({ components: [] });
  await logTo(i.guild, db.config(i.guildId).modlog, { embeds: [embed(i.guildId, 'Confession review', `#${id} ${status} by <@${i.user.id}>`)] });
  await i.editReply(`#${id} ${status}.`);
});
