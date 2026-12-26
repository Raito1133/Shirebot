const { randomInt } = require('crypto');
const { PermissionFlagsBits: P, ButtonStyle, MessageFlags } = require('discord.js');
const db = require('../db');
const { fail, embed, row, button, parseDuration } = require('../util');
const { command, component, opt } = require('../registry');
const { isUrl, saveImage, render } = require('./embeds');

function view(g) {
  const d = JSON.parse(g.data);
  const count = db.get('SELECT COUNT(*) n FROM entries WHERE giveaway=?', g.id).n;
  const rules = [d.role && `Requires <@&${d.role}>`, d.days && `Account at least ${d.days} days old`, d.bonusRole && `<@&${d.bonusRole}> gets +${d.bonus} entries`].filter(Boolean);
  const v = render(g.guild, { title: `🎉 ${d.prize}`, image: d.image, color: d.color,
    description: `${g.ended ? 'Ended' : 'Ends'} <t:${Math.floor(g.ends / 1000)}:R>\nWinners: **${d.winners}** • Entries: **${count}**\nHost: <@${d.host}>${rules.length ? `\n${rules.join('\n')}` : ''}`, footer: `Giveaway #${g.id}` });
  return { ...v, components: [row(button(`give:${g.id}`, g.ended ? 'Ended' : 'Join / Leave', ButtonStyle.Success, '🎉').setDisabled(!!g.ended))] };
}
const eligible = (member, d) => (!d.role || member.roles.cache.has(d.role)) && (!d.days || Date.now() - member.user.createdTimestamp >= d.days * 864e5);

/** Weighted draw without repeating a winner. `pool` is [[userId, weight]]. */
function draw(pool, n) {
  const left = [...pool], out = [];
  while (left.length && out.length < n) {
    let pick = randomInt(left.reduce((s, [, w]) => s + w, 0));
    const i = left.findIndex(([, w]) => (pick -= w) < 0);
    out.push(left.splice(i, 1)[0][0]);
  }
  return out;
}

async function finish(client, g, reroll = false) {
  // Mark first so the timer and /giveaway end can't both draw.
  if (!reroll && !db.run('UPDATE giveaways SET ended=1 WHERE id=? AND ended=0', g.id).changes) return;
  g.ended = 1;
  const d = JSON.parse(g.data);
  const guild = client.guilds.cache.get(g.guild);
  const channel = guild && await guild.channels.fetch(g.channel).catch(() => null);
  if (!channel) return;
  const pool = [];
  for (const { user } of db.all('SELECT user FROM entries WHERE giveaway=?', g.id)) {
    const m = await guild.members.fetch(user).catch(() => null);
    if (m && eligible(m, d) && !(reroll && d.won?.includes(user))) pool.push([user, 1 + (d.bonusRole && m.roles.cache.has(d.bonusRole) ? d.bonus : 0)]);
  }
  const winners = draw(pool, d.winners);
  d.won = [...(d.won || []), ...winners];
  db.run('UPDATE giveaways SET data=? WHERE id=?', JSON.stringify(d), g.id);
  const msg = await channel.messages.fetch(g.message).catch(() => null);
  if (msg) { const v = view({ ...g, data: JSON.stringify(d) }); await msg.edit({ embeds: v.embeds, components: v.components }).catch(() => {}); }
  await channel.send({ content: winners.length ? `🎊 ${reroll ? 'New winner(s)' : 'Congratulations'} ${winners.map((w) => `<@${w}>`).join(' ')}! Prize: **${d.prize}**` : `No eligible entries for **${d.prize}**.`, allowedMentions: { users: winners } });
}

async function tick(client) {
  for (const g of db.all('SELECT * FROM giveaways WHERE ended=0 AND ends<=?', Date.now())) {
    await finish(client, g).catch((e) => console.error('Giveaway:', e.message));
  }
}

const mine = (ctx) => db.get('SELECT * FROM giveaways WHERE id=? AND guild=?', ctx.args.id, ctx.guild.id) || fail('No such giveaway.');
command({ name: 'giveaway', desc: 'Giveaways', perm: P.ManageGuild, subs: {
  start: { desc: 'Start a giveaway', options: [opt('duration:string!', 'e.g. 1h, 3d'), opt('winners:int!', 'Winner count', { min: 1, max: 20 }), opt('prize:string!'), ...['channel:channel', 'required_role:role', 'bonus_role:role', 'bonus_entries:int', 'min_account_days:int', 'image_url:string', 'color:string'].map((o) => opt(o, o.split(':')[0].replaceAll('_', ' '), { namedOnly: true, ...(o.startsWith('bonus_entries') && { min: 1, max: 20 }), ...(o.startsWith('min_') && { min: 1 }) })), opt('image:attachment')], run: async (ctx) => {
    const a = ctx.args;
    const ms = parseDuration(a.duration);
    if (!ms || ms > 90 * 864e5) fail('Use a duration like 30m, 1h or 3d (max 90d).');
    if (a.color && !/^#[0-9a-f]{6}$/i.test(a.color)) fail('Color looks like #ff99cc.');
    if (a.image_url && !isUrl(a.image_url)) fail('Bad image URL.');
    const ch = a.channel || ctx.channel;
    if (!ch.isTextBased()) fail('Pick a text channel.');
    const data = JSON.stringify({ prize: a.prize.slice(0, 200), winners: a.winners, host: ctx.user.id, role: a.required_role?.id, days: a.min_account_days,
      bonusRole: a.bonus_role?.id, bonus: a.bonus_entries || 1, color: a.color, image: a.image ? await saveImage(a.image) : a.image_url });
    const id = Number(db.run('INSERT INTO giveaways(guild,channel,message,data,ends) VALUES(?,?,?,?,?)', ctx.guild.id, ch.id, '', data, Date.now() + ms).lastInsertRowid);
    try {
      const msg = await ch.send(view(db.get('SELECT * FROM giveaways WHERE id=?', id)));
      db.run('UPDATE giveaways SET message=? WHERE id=?', msg.id, id);
    } catch (e) { db.run('DELETE FROM giveaways WHERE id=?', id); throw e; }
    await ctx.reply(`Giveaway #${id} started.`);
  } },
  end: { desc: 'End now', options: [opt('id:int!', 'Giveaway number')], run: async (ctx) => {
    const g = mine(ctx);
    if (g.ended) fail('Already ended.');
    await finish(ctx.client, g);
    await ctx.reply('Ended.');
  } },
  reroll: { desc: 'Draw new winners', options: [opt('id:int!', 'Giveaway number')], run: async (ctx) => {
    const g = mine(ctx);
    if (!g.ended) fail('It is still running.');
    await finish(ctx.client, g, true);
    await ctx.reply('Rerolled.');
  } },
  list: { desc: 'Running giveaways', options: [], run: (ctx) => ctx.reply(db.all('SELECT * FROM giveaways WHERE guild=? AND ended=0', ctx.guild.id).map((g) => `#${g.id} ${JSON.parse(g.data).prize} <t:${Math.floor(g.ends / 1000)}:R>`).join('\n') || 'None running.') },
} });

component('give', async (i, [id]) => {
  const g = db.get('SELECT * FROM giveaways WHERE id=? AND guild=?', +id, i.guildId);
  if (!g || g.ended || g.ends <= Date.now()) fail('This giveaway has ended.');
  let note = 'You left the giveaway.';
  if (!db.run('DELETE FROM entries WHERE giveaway=? AND user=?', g.id, i.user.id).changes) {
    if (!eligible(i.member, JSON.parse(g.data))) fail("You don't meet the requirements.");
    db.run('INSERT INTO entries VALUES(?,?)', g.id, i.user.id);
    note = "You're in! 🎉";
  }
  const v = view(g);
  await i.update({ embeds: v.embeds, components: v.components });
  await i.followUp({ content: note, flags: MessageFlags.Ephemeral });
});
module.exports = { tick, draw };
