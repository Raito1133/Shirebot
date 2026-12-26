const { PermissionFlagsBits: P, ButtonStyle, ActivityType } = require('discord.js');
const db = require('../db');
const { fail, embed, row, button, audit } = require('../util');
const { command, component, opt, commands } = require('../registry');

command({ name: 'ping', desc: 'Latency', public: true, run: async (ctx) => {
  const start = Date.now();
  await ctx.reply('Pinging…').then((m) => m.edit(`🏓 Bot: **${Date.now() - start}ms** • API: **${Math.round(ctx.client.ws.ping)}ms**`));
} });

command({ name: 'help', desc: 'List commands', run: async (ctx) => {
  const list = [...commands.values()].map((c) => `\`${c.name}\`${c.subs ? ` (${Object.keys(c.subs).join(', ')})` : ''}`).join(' • ');
  await ctx.reply({ embeds: [embed(ctx.guild.id, 'Commands', `${list}\n\nPrefix: \`${db.config(ctx.guild.id).prefix}\`. Use \`name:value\` for optional settings.`)] });
} });

command({ name: 'say', desc: 'Make the bot say something', perm: P.ManageMessages, options: [opt('message:string!'), opt('channel:channel', 'Where to send', { namedOnly: true })], run: async (ctx) => {
  const ch = ctx.args.channel || ctx.channel;
  if (!ch.isTextBased() || !ch.permissionsFor(ctx.member).has(P.SendMessages)) fail("You can't post there.");
  await ch.send({ content: ctx.args.message.slice(0, 2000), allowedMentions: { parse: [] } });
  await audit(ctx.guild, 'Say', `<@${ctx.user.id}> in <#${ch.id}>: ${ctx.args.message.slice(0, 1000)}`);
  if (ctx.interaction) await ctx.reply('Sent.');
} });

command({ name: 'afk', desc: 'Set yourself as AFK', options: [opt('reason:string')], run: async (ctx) => {
  const reason = (ctx.args.reason || 'AFK').slice(0, 300);
  db.run('INSERT OR REPLACE INTO afk VALUES(?,?,?,?)', ctx.guild.id, ctx.user.id, reason, Date.now());
  await ctx.reply({ content: `💤 You're AFK: ${reason}`, allowedMentions: { parse: [] } });
} });

async function afkCheck(message) {
  const g = message.guild.id;
  if (db.run('DELETE FROM afk WHERE guild=? AND user=?', g, message.author.id).changes) {
    await message.reply({ content: '👋 Welcome back! AFK removed.', allowedMentions: { parse: [] } }).catch(() => {});
  }
  const notes = [...message.mentions.users.keys()].slice(0, 5).map((id) => db.get('SELECT * FROM afk WHERE guild=? AND user=?', g, id))
    .filter(Boolean).map((a) => `💤 <@${a.user}> is AFK: ${a.reason} (<t:${Math.floor(a.at / 1000)}:R>)`);
  if (notes.length) await message.reply({ content: notes.join('\n'), allowedMentions: { parse: [] } }).catch(() => {});
}

command({ name: 'whois', desc: 'About a member', public: true, options: [opt('member:member')], run: async (ctx) => {
  const m = ctx.args.member || ctx.member;
  const roles = m.roles.cache.filter((r) => r.id !== ctx.guild.id).sort((a, b) => b.position - a.position);
  const t = (ms) => `<t:${Math.floor(ms / 1000)}:D>`;
  await ctx.reply({ embeds: [embed(ctx.guild.id, m.user.tag).setThumbnail(m.displayAvatarURL({ size: 512 })).addFields(
    { name: 'ID', value: m.id, inline: true }, { name: 'Nickname', value: m.nickname || 'None', inline: true }, { name: 'Type', value: m.user.bot ? 'Bot' : 'Human', inline: true },
    { name: 'Created', value: t(m.user.createdTimestamp), inline: true }, { name: 'Joined', value: t(m.joinedTimestamp), inline: true },
    { name: 'Highest role', value: `${m.roles.highest}`, inline: true },
    { name: `Roles (${roles.size})`, value: roles.map((r) => `${r}`).join(' ').slice(0, 1024) || 'None' },
    { name: 'Permissions', value: m.permissions.has(P.Administrator) ? 'Administrator' : m.permissions.toArray().join(', ').slice(0, 1024) || 'None' })] });
} });

// ---- Polls ----
function pollView(poll) {
  const options = JSON.parse(poll.options);
  const votes = db.all('SELECT choice, COUNT(*) n FROM votes WHERE message=? GROUP BY choice', poll.message);
  const total = votes.reduce((s, v) => s + v.n, 0);
  const lines = options.map((o, i) => {
    const n = votes.find((v) => v.choice === i)?.n || 0, pct = total ? Math.round((n / total) * 100) : 0;
    return `**${i + 1}. ${o}**\n${'█'.repeat(Math.round(pct / 10)).padEnd(10, '░')} ${pct}% (${n})`;
  });
  const buttons = options.map((_, i) => button(`poll:${i}`, `${i + 1}`, ButtonStyle.Primary).setDisabled(!!poll.ended));
  return { embeds: [embed(poll.guild, `📊 ${poll.question}`, lines.join('\n\n'))],
    components: [row(...buttons), row(button('poll:end', 'End poll', ButtonStyle.Danger).setDisabled(!!poll.ended))] };
}
command({ name: 'poll', desc: 'Create a button poll', public: true, options: [opt('question:string!'), opt('options:string!', '2-5 choices separated by |')], run: async (ctx) => {
  const list = ctx.args.options.split('|').map((s) => s.trim().slice(0, 100)).filter(Boolean);
  if (list.length < 2 || list.length > 5) fail('Give 2–5 options separated by `|`. In prefix form quote the question: poll "Best pet?" cat | dog');
  const msg = await ctx.reply('Creating poll…');
  const poll = { message: msg.id, guild: ctx.guild.id, author: ctx.user.id, question: ctx.args.question.slice(0, 250), options: JSON.stringify(list), ended: 0 };
  db.run('INSERT INTO polls VALUES(?,?,?,?,?,0)', poll.message, poll.guild, poll.author, poll.question, poll.options);
  await msg.edit({ content: '', ...pollView(poll) });
} });
component('poll', async (i, [choice]) => {
  const poll = db.get('SELECT * FROM polls WHERE message=?', i.message.id);
  if (!poll || poll.ended) fail('This poll has ended.');
  if (choice === 'end') {
    if (i.user.id !== poll.author && !i.memberPermissions.has(P.ManageMessages)) fail('Only the poll creator or staff can end it.');
    db.run('UPDATE polls SET ended=1 WHERE message=?', poll.message);
    poll.ended = 1;
  } else {
    const old = db.get('SELECT choice FROM votes WHERE message=? AND user=?', poll.message, i.user.id);
    if (old?.choice === +choice) db.run('DELETE FROM votes WHERE message=? AND user=?', poll.message, i.user.id);
    else db.run('INSERT OR REPLACE INTO votes VALUES(?,?,?)', poll.message, i.user.id, +choice);
  }
  await i.update(pollView(poll));
});

// ---- Invites ----
const cache = new Map(); // guild -> Map(code, {uses, inviter})
async function cacheInvites(guild) {
  const list = await guild.invites.fetch().catch(() => null); // needs Manage Server
  if (list) cache.set(guild.id, new Map(list.map((i) => [i.code, { uses: i.uses, inviter: i.inviterId }])));
  return list;
}
const queue = new Map();
function trackJoin(member) {
  // One join at a time per server, so two quick joins don't read the same counts.
  const next = (queue.get(member.guild.id) || Promise.resolve()).then(async () => {
    const before = cache.get(member.guild.id);
    const now = await cacheInvites(member.guild);
    const used = before && now ? [...now.values()].filter((i) => i.uses > (before.get(i.code)?.uses ?? 0)) : [];
    const hit = used.length === 1 ? used[0] : null; // ambiguous joins are recorded as unknown
    const fake = Date.now() - member.user.createdTimestamp < 7 * 864e5 ? 1 : 0;
    db.run('INSERT OR REPLACE INTO invite_joins VALUES(?,?,?,?,?,0,?)', member.guild.id, member.id, hit?.inviterId ?? null, hit?.code ?? null, fake, Date.now());
  }).catch((e) => console.error('Invite tracking:', e.message));
  queue.set(member.guild.id, next);
  return next;
}
const trackLeave = (member) => db.run('UPDATE invite_joins SET gone=1 WHERE guild=? AND member=?', member.guild.id, member.id);
const STATS = 'COUNT(*) total, SUM(gone=0 AND fake=0) valid, SUM(fake) fake, SUM(gone) gone';

command({ name: 'invite', desc: 'Invitations', subs: {
  create: { desc: 'Make an invite link for this channel', options: [], run: async (ctx) => {
    if (!ctx.channel.permissionsFor(ctx.member).has(P.CreateInstantInvite)) fail("You can't create invites here.");
    const inv = await ctx.channel.createInvite({ maxAge: 86400, unique: true });
    cache.get(ctx.guild.id)?.set(inv.code, { uses: 0, inviter: ctx.client.user.id });
    await ctx.reply(`${inv.url}\nExpires in 24h. Joins through it count for the bot; use Discord’s own invite button to get credit yourself.`);
  } },
  stats: { desc: 'Invite counts and who invited someone', options: [opt('user:user')], run: async (ctx) => {
    const user = ctx.args.user || ctx.user;
    const s = db.get(`SELECT ${STATS} FROM invite_joins WHERE guild=? AND inviter=?`, ctx.guild.id, user.id);
    const me = db.get('SELECT * FROM invite_joins WHERE guild=? AND member=?', ctx.guild.id, user.id);
    await ctx.reply({ embeds: [embed(ctx.guild.id, `Invites • ${user.username}`, `Successful: **${s.valid || 0}**\nTotal: **${s.total}**\nSuspected new accounts: **${s.fake || 0}**\nLeft: **${s.gone || 0}**\n\nInvited by: ${me?.inviter ? `<@${me.inviter}> (code \`${me.code}\`)` : 'unknown'}`)] });
  } },
  leaderboard: { desc: 'Top inviters', options: [], run: async (ctx) => {
    const rows = db.all(`SELECT inviter, ${STATS} FROM invite_joins WHERE guild=? AND inviter IS NOT NULL GROUP BY inviter ORDER BY valid DESC LIMIT 10`, ctx.guild.id);
    await ctx.reply({ embeds: [embed(ctx.guild.id, '🏆 Invite leaderboard', rows.map((r, i) => `${i + 1}. <@${r.inviter}>: **${r.valid}** (${r.total} total, ${r.gone} left, ${r.fake} suspect)`).join('\n') || 'No data yet.')] });
  } },
} });

// ---- Status and activity (global to the bot, so owner only) ----
const TYPES = { playing: ActivityType.Playing, streaming: ActivityType.Streaming, listening: ActivityType.Listening, watching: ActivityType.Watching, competing: ActivityType.Competing, custom: ActivityType.Custom };
function presenceData(saved) {
  const p = { status: saved?.status || 'online', activities: [] };
  const a = saved?.activity;
  if (a) p.activities.push({ name: a.text, type: TYPES[a.type], ...(a.type === 'custom' && { state: a.text }), ...(a.url && { url: a.url }) });
  return p;
}
const applyPresence = (client) => client.user.setPresence(presenceData(db.getGlobal('presence')));
async function change(ctx, patch, note) {
  db.setGlobal('presence', { ...db.getGlobal('presence'), ...patch });
  applyPresence(ctx.client);
  await ctx.reply(note);
}
command({ name: 'status', desc: 'Bot status and activity (owner only)', owner: true, perm: P.Administrator, subs: {
  set: { desc: 'Online status', options: [opt('status:string!', 'Status', { choices: ['online', 'idle', 'dnd', 'offline'] })], run: (ctx) =>
    change(ctx, { status: ctx.args.status === 'offline' ? 'invisible' : ctx.args.status }, `Status set to **${ctx.args.status}**.`) },
  activity: { desc: 'Set the activity', options: [opt('type:string!', 'Type', { choices: Object.keys(TYPES) }), opt('text:string!', 'Activity text'), opt('url:string', 'Twitch or YouTube link (streaming)', { namedOnly: true })], run: (ctx) => {
    let { type, text, url } = ctx.args;
    if (type === 'streaming') {
      url ??= /https?:\/\/\S+/.exec(text)?.[0];
      if (!/^https:\/\/(www\.)?(twitch\.tv|youtube\.com)\/\S+$/i.test(url || '')) fail('Streaming needs a twitch.tv or youtube.com link in `url`.');
      text = text.replace(url, '').trim() || 'Live now';
    } else url = undefined;
    return change(ctx, { activity: { type, text: text.slice(0, 128), url } }, `Activity set: **${type}** ${text}`);
  } },
  clear: { desc: 'Remove the activity', options: [], run: (ctx) => change(ctx, { activity: null }, 'Activity cleared.') },
} });

module.exports = { afkCheck, cacheInvites, trackJoin, trackLeave, applyPresence, presenceData, cache };
