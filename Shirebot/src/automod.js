const { PermissionFlagsBits: P } = require('discord.js');
const db = require('./db');
const { fail, embed, logTo } = require('./util');
const { command, opt } = require('./registry');

const history = new Map(); // guild:user -> [{t, text, id}]
const acted = new Map();   // guild:user -> time of last punishment

/** Pure check, so it can be tested. Returns the violation or null. */
function detect(s, message, recent) {
  const text = message.content.toLowerCase();
  if (s.words.some((w) => new RegExp(`(?<![\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu').test(text))) return 'banned word';
  const pings = (message.content.match(/<@[!&]?\d+>/g) || []).length + (/@(everyone|here)/.test(message.content) ? 1 : 0);
  if (s.mentions && pings >= s.mentions) return 'mention spam';
  if (s.links && (text.match(/https?:\/\//g) || []).length >= s.links) return 'too many links';
  if (s.repeat && text && recent.filter((r) => r.text === text).length >= s.repeat) return 'repeated messages';
  if (s.rate && recent.filter((r) => message.createdTimestamp - r.t <= s.seconds * 1000).length >= s.rate) return 'message flooding';
  return null;
}

/** Returns true when the message was removed. */
async function check(message) {
  const s = db.config(message.guild.id).automod;
  const m = message.member;
  if (!s.enabled || !m || m.permissions.has(P.Administrator) || s.exemptRoles.some((r) => m.roles.cache.has(r))) return false;
  const key = `${message.guild.id}:${m.id}`;
  const recent = (history.get(key) || []).filter((r) => message.createdTimestamp - r.t < 60_000).slice(-30);
  recent.push({ t: message.createdTimestamp, text: message.content.toLowerCase(), id: message.id });
  history.set(key, recent);
  const why = detect(s, message, recent);
  if (!why) return false;
  await message.delete().catch(() => {});
  if (Date.now() - (acted.get(key) || 0) < 10_000) return true; // one punishment per burst
  acted.set(key, Date.now());
  let did = 'deleted';
  if (s.action !== 'delete') {
    db.run('INSERT INTO mod_records(guild,user,moderator,type,reason,at) VALUES(?,?,?,?,?,?)', message.guild.id, m.id, message.client.user.id, 'Warn', `Automod: ${why}`, Date.now());
    did = 'deleted and warned';
    if (s.action === 'timeout' && m.moderatable) { await m.timeout(s.timeoutMinutes * 60_000, `Automod: ${why}`); did = `timed out ${s.timeoutMinutes}m`; }
    await m.send(`Your message in **${message.guild.name}** was removed: ${why}.`).catch(() => {});
  }
  await logTo(message.guild, db.config(message.guild.id).modlog, { embeds: [embed(message.guild.id, 'Automod', `<@${m.id}> in <#${message.channel.id}>\n**Violation:** ${why}\n**Action:** ${did}`)] });
  return true;
}

async function set(ctx, fn, note) { db.update(ctx.guild.id, (c) => fn(c.automod)); await ctx.reply(`✅ ${note}`); }
command({ name: 'automod', desc: 'Anti-spam settings', perm: P.ManageGuild, subs: {
  enable: { desc: 'Turn on', options: [], run: (ctx) => set(ctx, (a) => { a.enabled = true; }, 'Automod on.') },
  disable: { desc: 'Turn off', options: [], run: (ctx) => set(ctx, (a) => { a.enabled = false; }, 'Automod off.') },
  limits: { desc: 'Thresholds (0 turns a check off)', options: [opt('repeat:int', 'Same message count', { min: 0, max: 20 }), opt('rate:int', 'Messages per window', { min: 0, max: 30 }), opt('seconds:int', 'Window seconds', { min: 1, max: 60 }), opt('mentions:int', 'Mentions per message', { min: 0, max: 50 }), opt('links:int', 'Links per message', { min: 0, max: 20 })],
    run: (ctx) => set(ctx, (a) => Object.assign(a, ctx.args), 'Limits updated.') },
  action: { desc: 'What happens to offenders', options: [opt('action:string!', 'Action', { choices: ['delete', 'warn', 'timeout'] }), opt('minutes:int', 'Timeout length', { min: 1, max: 40320 })],
    run: (ctx) => set(ctx, (a) => { a.action = ctx.args.action; if (ctx.args.minutes) a.timeoutMinutes = ctx.args.minutes; }, 'Action updated.') },
  word: { desc: 'Add or remove a banned word', options: [opt('change:string!', 'Change', { choices: ['add', 'remove'] }), opt('word:string!')], run: (ctx) => {
    const w = ctx.args.word.toLowerCase().trim().slice(0, 100);
    return set(ctx, (a) => { a.words = a.words.filter((x) => x !== w); if (ctx.args.change === 'add') a.words.push(w); }, 'Word list updated.');
  } },
  exempt: { desc: 'Add or remove a trusted role', options: [opt('change:string!', 'Change', { choices: ['add', 'remove'] }), opt('role:role!')], run: (ctx) =>
    set(ctx, (a) => { a.exemptRoles = a.exemptRoles.filter((x) => x !== ctx.args.role.id); if (ctx.args.change === 'add') a.exemptRoles.push(ctx.args.role.id); }, 'Exempt roles updated.') },
  view: { desc: 'Show settings', options: [], run: (ctx) => ctx.reply(`\`\`\`json\n${JSON.stringify(db.config(ctx.guild.id).automod, null, 1).slice(0, 1900)}\n\`\`\``) },
} });

// ---- Sticky messages ----
const busy = new Set(), again = new Set();
async function repost(channel) {
  if (busy.has(channel.id)) return again.add(channel.id); // coalesce bursts, no duplicates
  busy.add(channel.id);
  try {
    do {
      again.delete(channel.id);
      const s = db.get('SELECT * FROM sticky WHERE channel=?', channel.id);
      if (!s) break;
      if (s.last_id) await channel.messages.delete(s.last_id).catch(() => {});
      const sent = await channel.send({ content: `📌 ${s.content}`, allowedMentions: { parse: [] } });
      db.run('UPDATE sticky SET last_id=? WHERE channel=?', sent.id, channel.id);
      await new Promise((r) => setTimeout(r, 2500)); // stay under rate limits
    } while (again.has(channel.id));
  } catch (e) { console.error('Sticky:', e.message); }
  finally { busy.delete(channel.id); }
}

command({ name: 'stick', desc: 'Sticky messages', perm: P.ManageMessages, subs: {
  channel: { desc: 'Default channel for stickies', options: [opt('channel:channel!')], run: async (ctx) => {
    db.update(ctx.guild.id, (c) => { c.stickyChannel = ctx.args.channel.id; });
    await ctx.reply(`Default sticky channel: <#${ctx.args.channel.id}>`);
  } },
  set: { desc: 'Stick a message', options: [opt('message:string!'), opt('channel:channel', 'Channel', { namedOnly: true })], run: async (ctx) => {
    const ch = ctx.args.channel || ctx.guild.channels.cache.get(db.config(ctx.guild.id).stickyChannel) || ctx.channel;
    if (!ch.isTextBased() || !ch.permissionsFor(ctx.member).has(P.ManageMessages)) fail("You can't set a sticky there.");
    const old = db.get('SELECT last_id FROM sticky WHERE channel=?', ch.id);
    db.run('INSERT OR REPLACE INTO sticky VALUES(?,?,?,?)', ch.id, ctx.guild.id, ctx.args.message.slice(0, 1900), old?.last_id ?? null);
    await ctx.reply(`📌 Sticky set in <#${ch.id}>.`);
    repost(ch);
  } },
  remove: { desc: 'Remove a sticky', options: [opt('channel:channel')], run: async (ctx) => {
    const ch = ctx.args.channel || ctx.channel;
    if (!ch.permissionsFor(ctx.member).has(P.ManageMessages)) fail("You can't manage messages there.");
    const s = db.get('SELECT * FROM sticky WHERE channel=? AND guild=?', ch.id, ctx.guild.id) || fail('No sticky in that channel.');
    db.run('DELETE FROM sticky WHERE channel=?', ch.id);
    if (s.last_id) await ch.messages.delete(s.last_id).catch(() => {});
    await ctx.reply('Sticky removed.');
  } },
  list: { desc: 'Active stickies', options: [], run: (ctx) => ctx.reply(db.all('SELECT * FROM sticky WHERE guild=?', ctx.guild.id).map((s) => `<#${s.channel}>: ${s.content.slice(0, 80)}`).join('\n').slice(0, 2000) || 'No stickies.') },
} });

module.exports = { check, detect, repost };
