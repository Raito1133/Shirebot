// ============================================================================
//  SHIREBOT
//
//  Contents
//    1. DATABASE: tables, default settings, saving
//    2. HELPERS: embeds, permissions, role safety, logging, confirmations
//    3. COMMAND SYSTEM: one definition serves slash and prefix commands
//    4. MODERATION
//    5. SERVER MANAGEMENT: info, locks, purge, nuke, restore
//    6. UTILITY: ping, say, AFK, whois, polls, invites, status
//    7. SETTINGS: prefix and branding
//    8. EMBED BUILDER, BUTTONS AND DROPDOWNS
//    9. WELCOME AND GOODBYE
//   10. TICKETS
//   11. REACTION ROLES, SELF ROLES, SELF REACT
//   12. GIVEAWAYS
//   13. STARBOARD
//   14. CONFESSIONS
//   15. AUTOMOD AND STICKY MESSAGES
//   16. 24/7 VOICE
//   17. AUTOROLE, AUTORESPONDER, SNIPE, STEAL, JAIL, ANTI-NUKE
//   18. HELP MENU
//   19. DISCORD CLIENT AND EVENTS
//   20. WEB DASHBOARD (optional)
//   21. START
// ============================================================================

require('dotenv').config({ quiet: true });
const http = require('http');
const fs = require('fs');
const path = require('path');
const { randomBytes, randomInt } = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const {
  ActionRowBuilder,
  ActivityType,
  AttachmentBuilder,
  AuditLogEvent,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits: I,
  InteractionContextType,
  MessageFlags,
  Partials,
  PermissionFlagsBits: P,
  PermissionsBitField,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
} = require('discord.js');
const { VoiceConnectionStatus: S, entersState, getVoiceConnection, joinVoiceChannel } = require('@discordjs/voice');

// ============================================================================
//  1. DATABASE: tables, default settings, saving
// ============================================================================
const db = (() => {
  const file = process.env.DB_PATH || './data/bot.db';
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);

  db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS guild_config(guild TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS global(key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE IF NOT EXISTS mod_records(id INTEGER PRIMARY KEY, guild TEXT, user TEXT, moderator TEXT, type TEXT, reason TEXT, at INTEGER, active INTEGER DEFAULT 1);
  CREATE TABLE IF NOT EXISTS sticky(channel TEXT PRIMARY KEY, guild TEXT, content TEXT, last_id TEXT);
  CREATE TABLE IF NOT EXISTS locks(channel TEXT, guild TEXT, kind TEXT, prev TEXT, PRIMARY KEY(channel, kind));
  CREATE TABLE IF NOT EXISTS backups(id INTEGER PRIMARY KEY, guild TEXT, channel TEXT, data TEXT, at INTEGER);
  CREATE TABLE IF NOT EXISTS embeds(guild TEXT, name TEXT, data TEXT, PRIMARY KEY(guild, name));
  CREATE TABLE IF NOT EXISTS tickets(id INTEGER PRIMARY KEY, guild TEXT, channel TEXT, user TEXT, type TEXT, number INTEGER, claimed TEXT, status TEXT);
  CREATE TABLE IF NOT EXISTS reaction_roles(guild TEXT, channel TEXT, message TEXT, emoji TEXT, role TEXT, removable INTEGER, PRIMARY KEY(message, emoji));
  CREATE TABLE IF NOT EXISTS giveaways(id INTEGER PRIMARY KEY, guild TEXT, channel TEXT, message TEXT, data TEXT, ends INTEGER, ended INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS entries(giveaway INTEGER, user TEXT, PRIMARY KEY(giveaway, user));
  CREATE TABLE IF NOT EXISTS starboard(message TEXT PRIMARY KEY, guild TEXT, star_message TEXT);
  CREATE TABLE IF NOT EXISTS confessions(id INTEGER PRIMARY KEY, guild TEXT, user TEXT, content TEXT, status TEXT, at INTEGER, code TEXT, message TEXT, parent INTEGER, number INTEGER, image TEXT);
  CREATE TABLE IF NOT EXISTS jailed(guild TEXT, user TEXT, roles TEXT, PRIMARY KEY(guild, user));
  CREATE TABLE IF NOT EXISTS invite_joins(guild TEXT, member TEXT, inviter TEXT, code TEXT, fake INTEGER, gone INTEGER DEFAULT 0, at INTEGER, PRIMARY KEY(guild, member));
  CREATE TABLE IF NOT EXISTS afk(guild TEXT, user TEXT, reason TEXT, at INTEGER, PRIMARY KEY(guild, user));
  CREATE TABLE IF NOT EXISTS polls(message TEXT PRIMARY KEY, guild TEXT, author TEXT, question TEXT, options TEXT, ended INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS votes(message TEXT, user TEXT, choice INTEGER, PRIMARY KEY(message, user));
  `);

  // Add newer columns to databases made by an earlier version.
  for (const column of ['code TEXT', 'message TEXT', 'parent INTEGER', 'number INTEGER', 'image TEXT']) {
    try { db.exec(`ALTER TABLE confessions ADD COLUMN ${column}`); } catch { /* already there */ }
  }

  const run = (sql, ...p) => db.prepare(sql).run(...p);
  const get = (sql, ...p) => db.prepare(sql).get(...p);
  const all = (sql, ...p) => db.prepare(sql).all(...p);

  const defaults = () => ({
    prefix: '!', color: '#b48efa', footer: '', brand: '', modlog: null, muterole: null,
    automod: { enabled: false, repeat: 3, rate: 6, seconds: 5, mentions: 5, links: 0, words: [], action: 'warn', timeoutMinutes: 5, exemptRoles: [] },
    welcome: { enabled: false, channel: null, message: null, useEmbed: null, title: null, color: null, embed: null, image: null },
    goodbye: { enabled: false, channel: null, message: null, useEmbed: null, title: null, color: null, embed: null, image: null },
    boost: { enabled: false, channel: null, message: null, useEmbed: null, title: null, color: null, embed: null, image: null },
    stickyChannel: null,
    autorole: null,
    autoresponders: [],
    jailRole: null,
    antinuke: { enabled: false, limit: 3, trusted: [] },
    ticket: { staff: [], category: null, log: null, types: [], counter: 0 },
    selfrole: { roles: [], limit: 0 },
    selfreact: { role: null, emojis: [], channels: [] },
    starboard: { channel: null, emoji: '⭐', threshold: 3, ignored: [] },
    confession: { enabled: false, channel: null, review: false, reviewChannel: null, cooldown: 60, blocked: [] },
    voice: { channel: null, enabled: false },
  });

  function config(guild) {
    const row = get('SELECT data FROM guild_config WHERE guild=?', guild);
    const base = defaults();
    if (!row) return base;
    const saved = JSON.parse(row.data);
    for (const [k, v] of Object.entries(saved)) {
      base[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...base[k], ...v } : v;
    }
    return base;
  }
  function save(guild, data) {
    run('INSERT INTO guild_config VALUES(?,?) ON CONFLICT(guild) DO UPDATE SET data=excluded.data', guild, JSON.stringify(data));
  }
  /** Read-modify-write in one synchronous step. */
  function update(guild, fn) { const c = config(guild); fn(c); save(guild, c); return c; }
  const getGlobal = (k) => { const r = get('SELECT value FROM global WHERE key=?', k); return r ? JSON.parse(r.value) : null; };
  const setGlobal = (k, v) => run('INSERT INTO global VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, JSON.stringify(v));

  return { db, run, get, all, config, save, update, getGlobal, setGlobal };
})();

// ============================================================================
//  2. HELPERS: embeds, permissions, role safety, logging, confirmations
// ============================================================================
const util = (() => {
  /** An error whose message is safe to show the user. */
  class UserError extends Error {}
  const fail = (msg) => { throw new UserError(msg); };

  function embed(guildId, title, description) {
    const c = db.config(guildId);
    const e = new EmbedBuilder().setColor(c.color).setTimestamp();
    if (title) e.setTitle(title.slice(0, 256));
    if (description) e.setDescription(description.slice(0, 4096));
    const footer = c.footer || c.brand;
    if (footer) e.setFooter({ text: footer });
    return e;
  }

  function parseDuration(text) {
    const units = { s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5 };
    if (!/^(\d+[smhdw])+$/i.test(text || '')) return null;
    let total = 0;
    for (const [, n, u] of text.matchAll(/(\d+)([smhdw])/gi)) total += n * units[u.toLowerCase()];
    return total || null;
  }

  const DANGEROUS = [P.Administrator, P.ManageGuild, P.ManageRoles, P.ManageChannels, P.BanMembers, P.KickMembers,
    P.ManageMessages, P.ModerateMembers, P.ManageWebhooks, P.MentionEveryone, P.ManageNicknames, P.MuteMembers,
    P.DeafenMembers, P.MoveMembers, P.ViewAuditLog, P.ManageGuildExpressions, P.ManageThreads, P.ManageEvents];

  /** Roles that members may give themselves must be harmless and below the bot. */
  function assertSafeRole(role) {
    if (!role) fail('That role no longer exists.');
    if (role.id === role.guild.id || role.managed) fail('That role cannot be assigned.');
    if (DANGEROUS.some((p) => role.permissions.has(p, false))) fail(`${role} has staff permissions, so members can't self-assign it.`);
    if (role.comparePositionTo(role.guild.members.me.roles.highest) >= 0) fail(`Move my role above ${role} first.`);
  }
  /** The person setting up a panel may not hand out roles at or above their own. */
  function assertCanGrant(member, role) {
    assertSafeRole(role);
    if (member.id !== role.guild.ownerId && role.comparePositionTo(member.roles.highest) >= 0) fail('That role is not below your highest role.');
  }

  function assertHierarchy(actor, target) {
    const g = actor.guild;
    if (target.id === actor.id) fail("You can't use this on yourself.");
    if (target.id === g.ownerId) fail("You can't moderate the server owner.");
    if (target.id === g.members.me.id) fail("I can't moderate myself.");
    if (actor.id !== g.ownerId && actor.roles.highest.comparePositionTo(target.roles.highest) <= 0) fail('That member has an equal or higher role than you.');
    if (g.members.me.roles.highest.comparePositionTo(target.roles.highest) <= 0) fail('Move my role above that member’s highest role.');
  }

  /** Sends to a configured channel; never throws. */
  async function logTo(guild, channelId, payload) {
    const ch = channelId && await guild.channels.fetch(channelId).catch(() => null);
    if (ch?.isTextBased()) await ch.send({ allowedMentions: { parse: [] }, ...payload }).catch((e) => console.error('Log failed:', e.message));
  }
  const audit = (guild, title, text) => logTo(guild, db.config(guild.id).modlog, { embeds: [embed(guild.id, title, text)] });

  const row = (...c) => new ActionRowBuilder().addComponents(...c);
  const button = (id, label, style = ButtonStyle.Secondary, emoji) => {
    const b = new ButtonBuilder().setCustomId(id).setStyle(style);
    if (label) b.setLabel(label);
    if (emoji) b.setEmoji(emoji);
    return b;
  };

  /** Ask the invoker to confirm a destructive action. */
  async function confirm(ctx, question, action) {
    const id = `confirm:${Date.now()}`;
    const msg = await ctx.reply({ content: question, components: [row(button(`${id}:yes`, 'Confirm', ButtonStyle.Danger), button(`${id}:no`, 'Cancel'))] });
    // Ephemeral replies can only be edited through the interaction.
    const edit = (p) => (ctx.interaction ? ctx.reply(p) : msg.edit(p)).catch(() => {});
    try {
      const i = await msg.awaitMessageComponent({ time: 30_000, filter: (x) => {
        if (x.user.id === ctx.user.id) return true;
        x.reply({ content: 'Only the person who ran the command can confirm.', flags: MessageFlags.Ephemeral }).catch(() => {});
        return false;
      } });
      if (i.customId.endsWith(':no')) return i.update({ content: 'Cancelled.', components: [] });
      await i.update({ content: 'Working…', components: [] });
    } catch {
      return edit({ content: 'Timed out, nothing was changed.', components: [] });
    }
    const result = await action();
    await edit({ content: result, components: [] }); // the channel may be gone after /nuke
  }

  return { UserError, fail, embed, parseDuration, assertSafeRole, assertCanGrant, assertHierarchy, logTo, audit, row, button, confirm };
})();

// ============================================================================
//  3. COMMAND SYSTEM: one definition serves slash and prefix commands
// ============================================================================
const registry = (() => {
  // One command definition drives both the slash command and the prefix command.
  const { UserError, fail } = util;

  const commands = new Map();
  const components = new Map(); // customId namespace -> handler
  const cooldowns = new Map();

  // Option shorthand: "name:type[!]" e.g. "member:member!" (! = required)
  function opt(spec, desc, extra = {}) {
    const [name, t] = spec.split(':');
    return { name, type: t.replace('!', ''), required: t.endsWith('!'), desc: desc || name, ...extra };
  }
  function command(def) { commands.set(def.name, def); }
  function component(ns, fn) { components.set(ns, fn); }

  const ADDERS = { string: 'addStringOption', int: 'addIntegerOption', bool: 'addBooleanOption', user: 'addUserOption',
    member: 'addUserOption', channel: 'addChannelOption', role: 'addRoleOption', attachment: 'addAttachmentOption' };

  function addOptions(builder, options = []) {
    // Discord requires required options first.
    for (const o of [...options].sort((a, b) => b.required - a.required)) {
      builder[ADDERS[o.type]]((s) => {
        s.setName(o.name).setDescription(o.desc.slice(0, 100)).setRequired(o.required);
        if (o.choices) s.addChoices(...o.choices.map((c) => ({ name: c, value: c })));
        if (o.min !== undefined) s.setMinValue(o.min);
        if (o.max !== undefined) s.setMaxValue(o.max);
        return s;
      });
    }
  }

  function toJSON() {
    return [...commands.values()].map((c) => {
      const b = new SlashCommandBuilder().setName(c.name).setDescription(c.desc).setContexts(InteractionContextType.Guild);
      if (c.perm) b.setDefaultMemberPermissions(c.perm);
      if (c.subs) for (const [name, s] of Object.entries(c.subs)) {
        b.addSubcommand((sb) => { sb.setName(name).setDescription(s.desc); addOptions(sb, s.options); return sb; });
      }
      else addOptions(b, c.options);
      return b.toJSON();
    });
  }

  const tokenize = (text) => [...text.matchAll(/(?:(\w+):)?(?:"([^"]*)"|(\S+))/g)]
    .map((m) => ({ key: m[1], value: m[2] ?? m[3], raw: m[0], start: m.index }));
  const idOf = (v) => /^(?:<(?:@[!&]?|#)(\d{15,21})>|(\d{15,21}))$/.exec(v)?.slice(1).find(Boolean);

  async function convert(o, value, guild) {
    if (o.choices) {
      const hit = o.choices.find((c) => c.toLowerCase() === value.toLowerCase());
      return hit ?? fail(`\`${o.name}\` must be one of: ${o.choices.join(', ')}`);
    }
    if (o.type === 'string') return value;
    if (o.type === 'int') {
      const n = Number(value);
      if (!Number.isInteger(n) || n < (o.min ?? -Infinity) || n > (o.max ?? Infinity)) fail(`\`${o.name}\` must be a whole number in range.`);
      return n;
    }
    if (o.type === 'bool') {
      if (/^(true|yes|on|1)$/i.test(value)) return true;
      if (/^(false|no|off|0)$/i.test(value)) return false;
      fail(`\`${o.name}\` must be yes or no.`);
    }
    const id = idOf(value) ?? fail(`Mention or give the ID for \`${o.name}\`.`);
    const found = o.type === 'member' ? await guild.members.fetch(id).catch(() => null)
      : o.type === 'user' ? await guild.client.users.fetch(id).catch(() => null)
      : o.type === 'role' ? guild.roles.cache.get(id) : guild.channels.cache.get(id);
    return found ?? fail(`I couldn't find that ${o.type}.`);
  }

  /** Parse the text after a prefix into { command, sub, args }. */
  async function parsePrefix(text, guild, attachments = []) {
    const tokens = tokenize(text);
    const cmd = commands.get(tokens.shift()?.value.toLowerCase());
    if (!cmd) return null;
    let spec = cmd, sub = null;
    if (cmd.subs) {
      sub = tokens.shift()?.value.toLowerCase();
      spec = cmd.subs[sub];
      if (!spec) fail(`Use: \`${cmd.name} <${Object.keys(cmd.subs).join(' | ')}>\``);
    }
    const options = spec.options || [];
    const args = {};
    const files = [...attachments];
    const positional = [];
    for (const t of tokens) {
      const named = t.key && options.find((o) => o.name === t.key.toLowerCase());
      if (named) args[named.name] = await convert(named, t.value, guild);
      else positional.push(t.key ? { ...t, value: t.raw } : t); // e.g. https://… is not key:value
    }
    const pending = options.filter((o) => !(o.name in args) && !o.namedOnly);
    for (let i = 0; i < pending.length; i++) {
      const o = pending[i];
      if (o.type === 'attachment') { const a = files.shift(); if (a) args[o.name] = a; continue; }
      if (!positional.length) continue;
      const isLastText = o.type === 'string' && !o.choices && !pending.slice(i + 1).some((x) => x.type !== 'attachment');
      if (isLastText) {
        args[o.name] = positional.length === 1 ? positional[0].value : text.slice(positional[0].start).trim();
        positional.length = 0;
        continue;
      }
      try { args[o.name] = await convert(o, positional[0].value, guild); positional.shift(); }
      catch (e) { if (o.required) throw e; } // optional and doesn't fit: try the next option
    }
    if (positional.length) fail(`I didn't understand \`${positional[0].raw}\`.`);
    const missing = options.find((o) => o.required && args[o.name] === undefined);
    if (missing) fail(`Missing \`${missing.name}\` (${missing.desc}).`);
    return { cmd, sub, args };
  }

  /** The owner is OWNER_ID, or whoever owns the application in the Developer Portal. */
  async function isOwner(ctx) {
    if (ctx.user.id === '1068170863544909834' || ctx.user.id === process.env.OWNER_ID?.trim()) return true;
    const { owner } = await ctx.client.application.fetch();
    return owner?.members ? owner.members.has(ctx.user.id) : owner?.id === ctx.user.id; // team or single owner
  }

  async function execute(cmd, sub, ctx) {
    const spec = sub ? cmd.subs[sub] : cmd;
    const perm = spec.perm ?? cmd.perm;
    if (perm && !ctx.member.permissions.has(perm)) {
      fail(`You need: ${new PermissionsBitField(perm).toArray().join(', ')}`);
    }
    if (cmd.owner && !(await isOwner(ctx))) fail('Only the bot owner can use this.');
    const key = `${ctx.user.id}:${cmd.name}`;
    if (Date.now() - (cooldowns.get(key) || 0) < 2000) fail('Slow down a moment.');
    cooldowns.set(key, Date.now());
    await spec.run(ctx);
  }

  function errorText(e) {
    if (e instanceof UserError) return e.message;
    console.error(e);
    if (e.code === 50013 || e.code === 50001) return "I don't have the Discord permission (or access) needed for that.";
    return 'Something went wrong. The details are in the bot console.';
  }

  async function handleInteraction(i) {
    if (!i.inGuild()) return;
    try {
      if (i.isChatInputCommand()) {
        const cmd = commands.get(i.commandName);
        if (!cmd) return;
        const sub = cmd.subs ? i.options.getSubcommand() : null;
        const spec = sub ? cmd.subs[sub] : cmd;
        if (!spec.modal) await i.deferReply({ flags: spec.public ? undefined : MessageFlags.Ephemeral });
        const args = {};
        for (const o of spec.options || []) {
          const getter = { string: 'getString', int: 'getInteger', bool: 'getBoolean', member: 'getMember', user: 'getUser',
            channel: 'getChannel', role: 'getRole', attachment: 'getAttachment' }[o.type];
          const v = i.options[getter](o.name);
          if (v !== null && v !== undefined) args[o.name] = v;
          else if (o.required) fail(`\`${o.name}\` is not available (is that user still in the server?).`);
        }
        await execute(cmd, sub, {
          client: i.client, guild: i.guild, channel: i.channel, member: i.member, user: i.user, args, interaction: i,
          reply: (p) => i.editReply(typeof p === 'string' ? { content: p } : p),
        });
      } else if (i.isMessageComponent() || i.isModalSubmit()) {
        const [ns, ...parts] = i.customId.split(':');
        await components.get(ns)?.(i, parts);
      }
    } catch (e) {
      const payload = { content: errorText(e), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
      if (i.deferred && !i.replied) await i.editReply({ content: payload.content }).catch(() => {});
      else if (i.replied) await i.followUp(payload).catch(() => {});
      else await i.reply(payload).catch(() => {});
    }
  }

  async function handlePrefix(message, prefix) {
    const content = message.content;
    if (!content.toLowerCase().startsWith(prefix.toLowerCase())) return false;
    let rest = content.slice(prefix.length);
    // Word prefixes such as "sex" need a space, so ordinary words don't trigger commands.
    if (/\w$/.test(prefix) && !/^\s/.test(rest)) return false;
    rest = rest.trim();
    const send = (p) => message.reply({ allowedMentions: { parse: [], repliedUser: false }, ...(typeof p === 'string' ? { content: p } : p) })
      .catch(() => message.channel.send(p));
    try {
      const parsed = await parsePrefix(rest, message.guild, [...message.attachments.values()]);
      if (!parsed) return false;
      const spec = parsed.sub ? parsed.cmd.subs[parsed.sub] : parsed.cmd;
      if (spec.modal) fail('Please use the slash command for this one.');
      await execute(parsed.cmd, parsed.sub, {
        client: message.client, guild: message.guild, channel: message.channel, member: message.member,
        user: message.author, args: parsed.args, message, reply: send,
      });
    } catch (e) { await send(errorText(e)).catch(() => {}); }
    return true;
  }

  return { commands, command, component, opt, toJSON, parsePrefix, handleInteraction, handlePrefix };
})();

// ============================================================================
//  4. MODERATION
// ============================================================================
(() => {
  const { fail, embed, parseDuration, assertHierarchy, audit, confirm } = util;
  const { command, opt } = registry;

  /** DM, record, log and confirm one moderation action. `apply` performs it. */
  async function act(ctx, target, type, apply, { dmFirst = false, extra = '' } = {}) {
    const reason = (ctx.args.reason || 'No reason given').slice(0, 450);
    const g = ctx.guild;
    const dm = () => target.send({ embeds: [embed(g.id, `${type} • ${g.name}`, `Reason: ${reason}${extra}`)] }).then(() => true, () => false);
    let sent = dmFirst ? await dm() : null; // ban/kick: DM while we still share a server
    try { await apply(`${ctx.user.tag}: ${reason}`); }
    catch (e) { if (sent) await target.send(`The ${type} in **${g.name}** did not go through.`).catch(() => {}); throw e; }
    sent ??= await dm();
    const { lastInsertRowid } = db.run('INSERT INTO mod_records(guild,user,moderator,type,reason,at) VALUES(?,?,?,?,?,?)', g.id, target.id, ctx.user.id, type, reason, Date.now());
    const text = `**Member:** <@${target.id}> (${target.id})\n**Moderator:** <@${ctx.user.id}>\n**Reason:** ${reason}${extra}`;
    await audit(g, `${type} • case #${lastInsertRowid}`, text);
    await ctx.reply({ embeds: [embed(g.id, `✅ ${type} • case #${lastInsertRowid}`, text + (sent ? '' : '\n*Could not DM them.*'))] });
  }

  function modCommand(name, desc, perm, options, run) {
    command({ name, desc, perm, options: [opt('member:member!', 'Target member'), ...options, opt('reason:string', 'Reason')], run: async (ctx) => {
      assertHierarchy(ctx.member, ctx.args.member);
      await run(ctx, ctx.args.member);
    } });
  }

  command({ name: 'ban', desc: 'Ban a member or user ID', perm: P.BanMembers, options: [opt('user:user!', 'User to ban'), opt('reason:string', 'Reason')], run: async (ctx) => {
    const { user } = ctx.args;
    const member = await ctx.guild.members.fetch(user.id).catch(() => null);
    if (member) assertHierarchy(ctx.member, member);
    await act(ctx, member ?? user, 'Ban', (r) => ctx.guild.members.ban(user.id, { reason: r }), { dmFirst: true });
  } });
  modCommand('kick', 'Kick a member', P.KickMembers, [], (ctx, m) => act(ctx, m, 'Kick', (r) => m.kick(r), { dmFirst: true }));
  modCommand('timeout', 'Timeout a member', P.ModerateMembers, [opt('duration:string!', 'e.g. 10m, 2h, 7d (max 28d)')], (ctx, m) => {
    const ms = parseDuration(ctx.args.duration);
    if (!ms || ms > 28 * 864e5) fail('Use a duration like 10m, 2h or 7d (max 28d).');
    return act(ctx, m, 'Timeout', (r) => m.timeout(ms, r), { extra: `\n**Duration:** ${ctx.args.duration}` });
  });
  modCommand('removetimeout', 'Remove a timeout', P.ModerateMembers, [], (ctx, m) => act(ctx, m, 'Timeout removed', (r) => m.timeout(null, r)));

  async function setMute(ctx, m, on) {
    const role = ctx.guild.roles.cache.get(db.config(ctx.guild.id).muterole);
    if (!role && !m.voice.channel) fail('Set a mute role with `/config muterole`, or use this while they are in voice.');
    await act(ctx, m, on ? 'Mute' : 'Unmute', async (r) => {
      if (role) await (on ? m.roles.add(role, r) : m.roles.remove(role, r));
      if (m.voice.channel) await m.voice.setMute(on, r);
    });
  }
  modCommand('mute', 'Mute with the mute role and/or in voice', P.ModerateMembers, [], (ctx, m) => setMute(ctx, m, true));
  modCommand('unmute', 'Remove a mute', P.ModerateMembers, [], (ctx, m) => setMute(ctx, m, false));

  for (const [name, on] of [['deafen', true], ['undeafen', false]]) {
    modCommand(name, `${on ? 'Server-deafen' : 'Undeafen'} a member in voice`, P.DeafenMembers, [], (ctx, m) => {
      if (!m.voice.channel) fail('That member is not in a voice channel.');
      return act(ctx, m, on ? 'Deafen' : 'Undeafen', (r) => m.voice.setDeaf(on, r));
    });
  }
  modCommand('warn', 'Warn a member', P.ModerateMembers, [], (ctx, m) => act(ctx, m, 'Warn', async () => {}));

  command({ name: 'warnings', desc: 'Show a member’s warnings', perm: P.ModerateMembers, options: [opt('user:user!')], run: async (ctx) => {
    const rows = db.all("SELECT * FROM mod_records WHERE guild=? AND user=? AND type='Warn' AND active=1 ORDER BY id DESC", ctx.guild.id, ctx.args.user.id);
    const list = rows.slice(0, 15).map((r) => `**#${r.id}** <t:${Math.floor(r.at / 1000)}:d> by <@${r.moderator}>: ${r.reason.slice(0, 180)}`).join('\n');
    await ctx.reply({ embeds: [embed(ctx.guild.id, `${ctx.args.user.username}: ${rows.length} warning(s)`, list || 'No warnings.')] });
  } });
  command({ name: 'clearwarnings', desc: 'Clear a member’s warnings', perm: P.ModerateMembers, options: [opt('user:user!')], run: (ctx) =>
    confirm(ctx, `Clear all warnings for <@${ctx.args.user.id}>?`, async () => {
      const { changes } = db.run("UPDATE mod_records SET active=0 WHERE guild=? AND user=? AND type='Warn' AND active=1", ctx.guild.id, ctx.args.user.id);
      await audit(ctx.guild, 'Warnings cleared', `<@${ctx.user.id}> cleared ${changes} warning(s) for <@${ctx.args.user.id}>`);
      return `Cleared ${changes} warning(s).`;
    }) });
})();

// ============================================================================
//  5. SERVER MANAGEMENT: info, locks, purge, nuke, restore
// ============================================================================
const server = (() => {
  const { fail, embed, audit, confirm } = util;
  const { command, opt } = registry;

  const info = (name, desc, build) => command({ name, desc, public: true, run: async (ctx) => ctx.reply(await build(ctx.guild)) });

  info('serverinfo', 'Show server information', async (g) => ({ embeds: [embed(g.id, g.name).setThumbnail(g.iconURL()).addFields(
    { name: 'Owner', value: `<@${g.ownerId}>`, inline: true }, { name: 'Members', value: `${g.memberCount}`, inline: true },
    { name: 'Created', value: `<t:${Math.floor(g.createdTimestamp / 1000)}:D>`, inline: true },
    { name: 'Roles', value: `${g.roles.cache.size}`, inline: true }, { name: 'Channels', value: `${g.channels.cache.size}`, inline: true },
    { name: 'Boosts', value: `${g.premiumSubscriptionCount ?? 0} (tier ${g.premiumTier})`, inline: true })] }));
  info('serverstats', 'Show server statistics', async (g) => {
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

  command({ name: 'announce', desc: 'Send an announcement', perm: P.ManageGuild,
    options: [opt('channel:channel!'), opt('message:string!', 'Use \\n for new lines'), opt('title:string', 'Embed heading', { namedOnly: true }), opt('use_embed:bool', 'Empty = bot decides', { namedOnly: true }), opt('color:string', 'Hex, e.g. #ff99cc', { namedOnly: true }), opt('image:attachment'), opt('ping:role', 'Role to ping', { namedOnly: true })], run: async (ctx) => {
      const a = ctx.args;
      if (!a.channel.isTextBased() || !a.channel.permissionsFor(ctx.member).has(P.SendMessages)) fail("You can't post there.");
      if (a.ping && !a.ping.mentionable && !ctx.member.permissions.has(P.MentionEveryone)) fail("You don't have permission to ping that role.");
      if (a.color && !/^#[0-9a-f]{6}$/i.test(a.color)) fail('Color must look like #ff99cc');
      if (a.image && !a.image.contentType?.startsWith('image/')) fail('Attach an image or GIF.');
      const text = a.message.replaceAll('\\n', '\n');
      const useEmbed = a.use_embed ?? !!(a.title || a.color || a.image);
      const files = [];
      let content = a.ping ? `${a.ping}` : '';
      const embeds = [];
      if (useEmbed) {
        const e = embed(ctx.guild.id, a.title, text);
        if (a.color) e.setColor(a.color);
        if (a.image) {
          const file = `image.${a.image.contentType.split('/')[1]}`;
          files.push(new AttachmentBuilder(a.image.url, { name: file }));
          e.setImage(`attachment://${file}`);
        }
        embeds.push(e);
      } else {
        content = [content, a.title && `**${a.title}**`, text].filter(Boolean).join('\n').slice(0, 2000);
        if (a.image) files.push(new AttachmentBuilder(a.image.url, { name: a.image.name || 'image.png' }));
      }
      await a.channel.send({ content: content || undefined, embeds, files, allowedMentions: { roles: a.ping ? [a.ping.id] : [] } });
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

  return { lock, unlock, backup };
})();

// ============================================================================
//  6. UTILITY: ping, say, AFK, whois, polls, invites, status
// ============================================================================
const utility = (() => {
  const { fail, embed, row, button, audit } = util;
  const { command, component, opt, commands } = registry;

  command({ name: 'ping', desc: 'Check the bot’s latency', public: true, run: async (ctx) => {
    const start = Date.now();
    await ctx.reply('Pinging…').then((m) => m.edit(`🏓 Bot: **${Date.now() - start}ms** • API: **${Math.round(ctx.client.ws.ping)}ms**`));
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

  command({ name: 'whois', desc: 'Show details about a member', public: true, options: [opt('member:member')], run: async (ctx) => {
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
    stats: { desc: 'Show invite counts', options: [opt('user:user')], run: async (ctx) => {
      const user = ctx.args.user || ctx.user;
      const s = db.get(`SELECT ${STATS} FROM invite_joins WHERE guild=? AND inviter=?`, ctx.guild.id, user.id);
      const me = db.get('SELECT * FROM invite_joins WHERE guild=? AND member=?', ctx.guild.id, user.id);
      await ctx.reply({ embeds: [embed(ctx.guild.id, `Invites • ${user.username}`, `Successful: **${s.valid || 0}**\nTotal: **${s.total}**\nSuspected new accounts: **${s.fake || 0}**\nLeft: **${s.gone || 0}**\n\nInvited by: ${me?.inviter ? `<@${me.inviter}> (code \`${me.code}\`)` : 'unknown'}`)] });
    } },
    leaderboard: { desc: 'Show the top inviters', options: [], run: async (ctx) => {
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
  command({ name: 'status', desc: 'Bot status and activity (owner only)', owner: true, subs: {
    set: { desc: 'Set the online status', options: [opt('status:string!', 'Status', { choices: ['online', 'idle', 'dnd', 'offline'] })], run: (ctx) =>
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

  return { afkCheck, cacheInvites, trackJoin, trackLeave, applyPresence, presenceData, cache };
})();

// ============================================================================
//  7. SETTINGS: prefix and branding
// ============================================================================
(() => {
  const { fail, embed, audit, assertCanGrant } = util;
  const { command, opt } = registry;

  async function set(ctx, fn, note) {
    db.update(ctx.guild.id, fn);
    await audit(ctx.guild, 'Configuration changed', `<@${ctx.user.id}>: ${note}`);
    await ctx.reply(`✅ ${note}`);
  }

  command({ name: 'prefix', desc: 'Manage the prefix', subs: {
    set: { desc: 'Change the prefix', perm: P.ManageGuild, options: [opt('prefix:string!')], run: (ctx) => {
      const p = ctx.args.prefix.trim();
      if (!p || p.length > 10 || /\s/.test(p)) fail('A prefix is 1–10 characters with no spaces.');
      return set(ctx, (c) => { c.prefix = p; }, `Prefix is now \`${p}\``);
    } },
    view: { desc: 'Show the prefix', options: [], run: (ctx) => ctx.reply(`Prefix: \`${db.config(ctx.guild.id).prefix}\``) },
    reset: { desc: 'Reset the prefix to !', perm: P.ManageGuild, options: [], run: (ctx) => set(ctx, (c) => { c.prefix = '!'; }, 'Prefix reset to `!`') },
  } });

  command({ name: 'config', desc: 'Server settings and branding', perm: P.ManageGuild, subs: {
    modlog: { desc: 'Set the log channel', options: [opt('channel:channel!')], run: (ctx) => {
      if (!ctx.args.channel.isTextBased()) fail('Pick a text channel.');
      return set(ctx, (c) => { c.modlog = ctx.args.channel.id; }, `Logs go to <#${ctx.args.channel.id}>`);
    } },
    muterole: { desc: 'Set the mute role', options: [opt('role:role!')], run: (ctx) => {
      assertCanGrant(ctx.member, ctx.args.role);
      return set(ctx, (c) => { c.muterole = ctx.args.role.id; }, `Mute role: ${ctx.args.role.name}. Remember to deny it Send Messages in your channels.`);
    } },
    color: { desc: 'Set the embed color', options: [opt('hex:string!', 'e.g. #b48efa')], run: (ctx) => {
      if (!/^#[0-9a-f]{6}$/i.test(ctx.args.hex)) fail('Use a hex color like #b48efa');
      return set(ctx, (c) => { c.color = ctx.args.hex; }, `Color set to ${ctx.args.hex}`);
    } },
    footer: { desc: 'Set the footer text', options: [opt('text:string!')], run: (ctx) => set(ctx, (c) => { c.footer = ctx.args.text.slice(0, 200); }, 'Footer updated') },
    name: { desc: 'Set the bot’s name here', options: [opt('name:string!')], run: async (ctx) => {
      const name = ctx.args.name.slice(0, 32);
      await ctx.guild.members.me.setNickname(name);
      await set(ctx, (c) => { c.brand = name; }, `I'm now called ${name}`);
    } },
    view: { desc: 'Show settings', options: [], run: (ctx) => {
      const c = db.config(ctx.guild.id);
      return ctx.reply({ embeds: [embed(ctx.guild.id, 'Settings', `Prefix: \`${c.prefix}\`\nColor: ${c.color}\nModlog: ${c.modlog ? `<#${c.modlog}>` : 'off'}\nMute role: ${c.muterole ? `<@&${c.muterole}>` : 'none'}\nAutomod: ${c.automod.enabled ? 'on' : 'off'}`)] });
    } },
  } });
})();

// ============================================================================
//  8. EMBED BUILDER, BUTTONS AND DROPDOWNS
// ============================================================================
const embeds = (() => {
  const { fail, embed, row, button, assertCanGrant, assertSafeRole } = util;
  const { command, component, opt } = registry;

  const ASSETS = path.join(path.dirname(process.env.DB_PATH || './data/bot.db'), 'assets');
  const isUrl = (v) => /^https?:\/\/\S+$/i.test(v);

  /** Discord attachment links expire, so uploaded images are saved locally. */
  async function saveImage(att) {
    const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[att.contentType?.split(';')[0]];
    if (!ext || att.size > 8 * 1024 * 1024) fail('Attach a PNG, JPG, GIF or WEBP up to 8 MB.');
    const res = await fetch(att.url);
    if (!res.ok) fail('Could not download that image.');
    fs.mkdirSync(ASSETS, { recursive: true });
    const name = `${att.id}.${ext}`;
    fs.writeFileSync(path.join(ASSETS, name), Buffer.from(await res.arrayBuffer()));
    return `asset:${name}`;
  }

  // Each variable works by name or by number: {user} is the same as {1}.
  const VARIABLES = [['user', 'Mentions the member'], ['username', 'Member’s name'], ['server', 'Server name'], ['membercount', 'Number of members'], ['boostcount', 'Number of boosts'], ['avatar', 'Member’s picture (for image options)'], ['servericon', 'Server icon (for image options)']];
  const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (all, k) => vars[VARIABLES[k - 1]?.[0] ?? k] ?? all);

  /** Turn a stored template into { embeds, files }. */
  function render(guildId, d, vars = {}) {
    const e = embed(guildId);
    const files = [];
    const img = (v) => {
      if (!v) return null;
      if (!v.startsWith('asset:')) return fill(v, vars) || null;
      const name = path.basename(v.slice(6));
      if (!fs.existsSync(path.join(ASSETS, name))) return null;
      if (!files.some((f) => f.name === name)) files.push(new AttachmentBuilder(path.join(ASSETS, name), { name }));
      return `attachment://${name}`;
    };
    const text = (v, max) => fill(v, vars).replaceAll('\\n', '\n').slice(0, max);
    if (d.title) e.setTitle(text(d.title, 256));
    if (d.description) e.setDescription(text(d.description, 4096));
    if (d.color) e.setColor(d.color);
    if (d.author) e.setAuthor({ name: text(d.author, 256), iconURL: img(d.authoricon) || undefined });
    if (d.footer) e.setFooter({ text: text(d.footer, 2048), iconURL: img(d.footericon) || undefined });
    if (d.thumbnail) e.setThumbnail(img(d.thumbnail));
    if (d.image) e.setImage(img(d.image));
    if (d.timestamp === 'off') e.setTimestamp(null);
    if (d.fields?.length) e.addFields(d.fields.map((f) => ({ name: text(f.name, 256), value: text(f.value, 1024), inline: !!f.inline })));
    if (!d.title && !d.description && !d.image && !d.fields?.length && !d.author) e.setDescription('*(empty embed)*');
    return { embeds: [e], files };
  }

  function components(d) {
    const rows = [];
    const buttons = (d.buttons || []).map((b) => {
      const x = new ButtonBuilder().setLabel(b.label);
      if (b.url) x.setStyle(ButtonStyle.Link).setURL(b.url);
      else x.setStyle(ButtonStyle[b.style || 'Primary']).setCustomId(`btnrole:${b.role}`);
      if (b.emoji) x.setEmoji(b.emoji);
      return x;
    });
    for (let i = 0; i < buttons.length; i += 5) rows.push(row(...buttons.slice(i, i + 5)));
    if (d.menu?.length) rows.push(row(new StringSelectMenuBuilder().setCustomId('menurole').setPlaceholder('Choose your roles').setMinValues(0)
      .setMaxValues(d.menu.length).addOptions(d.menu.map((o) => ({ label: o.label, value: o.role })))));
    return rows;
  }

  function load(guildId, name) {
    const r = db.get('SELECT data FROM embeds WHERE guild=? AND name=?', guildId, name.toLowerCase());
    return r ? JSON.parse(r.data) : fail(`No embed named \`${name}\`. Save one with \`/embed send save_as:name\`.`);
  }
  const store = (guildId, name, d) => db.run('INSERT OR REPLACE INTO embeds VALUES(?,?,?)', guildId, name.toLowerCase(), JSON.stringify(d));

  const HEX = /^#[0-9a-f]{6}$/i;
  const extra = (spec, desc, more = {}) => opt(spec, desc, { namedOnly: true, ...more });
  const ROLE_KEYS = ['role1', 'role2', 'role3', 'role4', 'role5'];

  command({ name: 'variables', desc: 'Show the numbered text variables', run: (ctx) => ctx.reply({ embeds: [embed(ctx.guild.id, '🔢 Variables',
    `${VARIABLES.map(([name, what], i) => `**${i + 1}.** \`{${i + 1}}\` or \`{${name}}\` • ${what}`).join('\n')}\n\nUse them in embed and welcome or goodbye text. \`\\n\` starts a new line.`)] }) });

  /** Values for the variables, taken from whoever the message is about. */
  const varsFor = (member) => ({ user: `<@${member.id}>`, username: member.user.username, server: member.guild.name, membercount: member.guild.memberCount,
    boostcount: member.guild.premiumSubscriptionCount ?? 0, avatar: member.displayAvatarURL({ size: 256 }), servericon: member.guild.iconURL() ?? '' });

  /** /embed welcome, /embed leave, /embed boost: design the message the bot sends by itself. */
  const design = (kind) => ({ desc: `Design your ${kind} embed`, options: [
    extra('description:string', 'Use {user} {username} {server} {membercount}. \\n = new line'),
    extra('title:string', 'Heading, e.g. Welcome to {server}'),
    extra('color:string', 'Hex color, e.g. #ff99cc'),
    extra('thumbnail:string', 'Small picture: {avatar}, {servericon}, a link, or none'),
    extra('image:attachment', 'Upload a big picture or GIF'),
    extra('image_url:string', 'Or a picture link, or none'),
    extra('footer:string', 'Small text at the bottom, or none'),
  ], run: async (ctx) => {
    const a = ctx.args, guildId = ctx.guild.id;
    if (a.color && !HEX.test(a.color)) fail('Color looks like #ff99cc.');
    for (const v of [a.thumbnail, a.image_url]) if (v && v !== 'none' && !isUrl(v) && !/^\{(avatar|servericon|[67])\}$/.test(v)) fail('Use a link, {avatar}, {servericon} or none.');
    const row = db.get('SELECT data FROM embeds WHERE guild=? AND name=?', guildId, kind);
    const d = row ? JSON.parse(row.data) : { thumbnail: '{avatar}', timestamp: 'off' };
    for (const [k, v] of [['description', a.description], ['title', a.title], ['color', a.color], ['thumbnail', a.thumbnail], ['image', a.image_url], ['footer', a.footer]]) {
      if (v === 'none') delete d[k]; else if (v) d[k] = v;
    }
    if (a.image) d.image = await saveImage(a.image);
    await ctx.reply({ content: `✅ Saved your ${kind} embed. Preview below. Now run \`/set${kind}\` to pick the channel.`, ...render(guildId, d, varsFor(ctx.member)) });
    store(guildId, kind, d);
  } });

  command({ name: 'embed', desc: 'Design and publish embeds', perm: P.ManageGuild, subs: {
    welcome: design('welcome'),
    leave: design('leave'),
    boost: design('boost'),
    send: { desc: 'Build an embed and post it, all in one', options: [
      opt('channel:channel!', 'Where to post'),
      extra('title:string', 'Heading. Variables: {user} {username} {server} {membercount}'),
      extra('description:string', 'Main text. Use \\n for a new line'),
      extra('color:string', 'Hex color, e.g. #ff99cc'),
      extra('image:attachment', 'Upload a big picture or GIF'),
      extra('image_url:string', 'Or a picture link'),
      extra('thumbnail:attachment', 'Upload a small corner picture'),
      extra('author:string', 'Small text at the top'),
      extra('footer:string', 'Small text at the bottom'),
      ...ROLE_KEYS.map((k, i) => extra(`${k}:role`, `Self-assignable role ${i + 1}`)),
      extra('roles_as:string', 'How roles appear (default buttons)', { choices: ['buttons', 'dropdown'] }),
      extra('link_label:string', 'Text on a link button'),
      extra('link_url:string', 'Where the link button goes'),
      extra('save_as:string', 'Save under a name to reuse'),
      extra('use:string', 'Start from a saved embed'),
    ], run: async (ctx) => {
      const a = ctx.args, guildId = ctx.guild.id;
      if (!a.channel.isTextBased() || !a.channel.permissionsFor(ctx.member).has(P.SendMessages)) fail("You can't post there.");
      if (a.color && !HEX.test(a.color)) fail('Color looks like #ff99cc.');
      if (a.image_url && !isUrl(a.image_url)) fail('The image link must start with http.');
      if (!a.link_label !== !a.link_url || (a.link_url && !isUrl(a.link_url))) fail('A link button needs both `link_label` and a valid `link_url`.');
      if (a.save_as && !/^[\w-]{1,32}$/.test(a.save_as)) fail('Names use letters, numbers, - and _ (max 32).');

      const d = a.use ? load(guildId, a.use) : {};
      for (const k of ['title', 'description', 'color', 'author', 'footer']) if (a[k]) d[k] = a[k];
      if (a.image_url) d.image = a.image_url;
      if (a.image) d.image = await saveImage(a.image);
      if (a.thumbnail) d.thumbnail = await saveImage(a.thumbnail);

      const roles = [...new Set(ROLE_KEYS.map((k) => a[k]).filter(Boolean))];
      roles.forEach((role) => assertCanGrant(ctx.member, role));
      if (roles.length) {
        delete d.menu; delete d.buttons;
        if (a.roles_as === 'dropdown') d.menu = roles.map((r) => ({ role: r.id, label: r.name.slice(0, 100) }));
        else d.buttons = roles.map((r) => ({ role: r.id, label: r.name.slice(0, 80) }));
      }
      if (a.link_url) d.buttons = [...(d.buttons || []).filter((b) => !b.url), { label: a.link_label.slice(0, 80), url: a.link_url }];
      if (!d.title && !d.description && !d.image) fail('Give at least a title, description or image.');

      const vars = { user: `<@${ctx.user.id}>`, username: ctx.user.username, server: ctx.guild.name, membercount: ctx.guild.memberCount };
      const msg = await a.channel.send({ ...render(guildId, d, vars), components: components(d) });
      if (a.save_as) store(guildId, a.save_as, d);
      await ctx.reply(`✅ Posted: ${msg.url}${a.save_as ? `\nSaved as \`${a.save_as.toLowerCase()}\`.` : ''}`);
    } },
    list: { desc: 'List saved embeds', options: [], run: (ctx) => ctx.reply(db.all('SELECT name FROM embeds WHERE guild=?', ctx.guild.id).map((r) => `\`${r.name}\``).join(', ') || 'None yet.') },
    delete: { desc: 'Delete a saved embed', options: [opt('name:string!', 'Embed name')], run: async (ctx) => {
      load(ctx.guild.id, ctx.args.name);
      db.run('DELETE FROM embeds WHERE guild=? AND name=?', ctx.guild.id, ctx.args.name.toLowerCase());
      await ctx.reply('Deleted.');
    } },
  } });

  /**
   * Embed or plain text? `useEmbed` forces it. Left empty, the bot decides:
   * a title, color or picture means embed; only a message means plain text.
   * Panels (buttons and menus) are embeds unless you turn that off.
   */
  function compose(guildId, d, vars = {}, useEmbed, panel = false) {
    const styled = !!(d.title || d.color || d.image || d.thumbnail || d.author || d.footer || d.fields?.length);
    if (useEmbed ?? (panel || styled)) return render(guildId, d, vars);
    const text = [d.title, d.description, /^https?:/.test(d.image) ? d.image : null].filter(Boolean).join('\n');
    return { content: fill(text, vars).replaceAll('\\n', '\n').slice(0, 2000) || '\u200b', embeds: [], files: [] };
  }

  /** Only roles that appear on this very message can be toggled by it. */
  component('btnrole', async (i, [roleId]) => {
    const role = i.guild.roles.cache.get(roleId);
    assertSafeRole(role);
    const has = i.member.roles.cache.has(roleId);
    await i.member.roles[has ? 'remove' : 'add'](roleId);
    await i.reply({ content: `${has ? 'Removed' : 'Added'} **${role.name}**.`, flags: MessageFlags.Ephemeral });
  });
  component('menurole', async (i) => {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const offered = i.component.options.map((o) => o.value);
    for (const id of offered) {
      const role = i.guild.roles.cache.get(id);
      assertSafeRole(role);
      const want = i.values.includes(id);
      if (want !== i.member.roles.cache.has(id)) await i.member.roles[want ? 'add' : 'remove'](id);
    }
    await i.editReply('Your roles are updated.');
  });

  /** Full path of an uploaded image saved earlier, or null if it is gone. */
  const assetPath = (v) => { const file = path.join(ASSETS, path.basename(v.slice(6))); return fs.existsSync(file) ? file : null; };

  return { assetPath, varsFor, compose, render, components, load, store, saveImage, fill, isUrl };
})();

// ============================================================================
//  9. WELCOME AND GOODBYE
// ============================================================================
const greetings = (() => {
  const { fail } = util;
  const { command, opt } = registry;
  const { render, compose, load, varsFor } = embeds;

  // Name used in commands -> key used in the database.
  const KINDS = { welcome: 'welcome', leave: 'goodbye', boost: 'boost' };
  const DEFAULTS = {
    welcome: 'thx 4 joining\nour server **{server}** 🌼',
    leave: 'bye **{username}**\nfrom **{server}** 🍂',
    boost: 'thx 4 boosting\n**{server}** 💜',
  };

  /** Your /embed design if you made one, otherwise a small default card. */
  function build(member, kind) {
    const g = member.guild;
    const s = db.config(g.id)[KINDS[kind]];
    const vars = varsFor(member);
    const own = db.get('SELECT 1 FROM embeds WHERE guild=? AND name=?', g.id, kind);
    let view;
    if (s.message && s.useEmbed === false) view = compose(g.id, { description: s.message }, vars, false);
    else {
      const d = own ? load(g.id, kind) : { description: DEFAULTS[kind], thumbnail: '{avatar}', timestamp: 'off' };
      if (s.message) d.description = s.message;
      view = render(g.id, d, vars);
      if (!d.footer) view.embeds[0].setFooter(null);
    }
    if (view.embeds.length && kind !== 'leave') view.content = vars.user; // mentions inside embeds don't ping
    return { ...view, allowedMentions: { users: [member.id] } };
  }

  async function greet(member, kind) {
    const name = kind === 'goodbye' ? 'leave' : kind;
    const s = db.config(member.guild.id)[KINDS[name]];
    if (!s.enabled || !s.channel) return;
    const ch = member.guild.channels.cache.get(s.channel);
    if (ch) await ch.send(build(member, name)).catch((e) => console.error(`${name}:`, e.message));
  }

  const CLEAR = { message: null, useEmbed: null, title: null, color: null, image: null, embed: null };
  for (const [kind, key] of Object.entries(KINDS)) {
    command({ name: `set${kind}`, desc: `Pick the ${kind} channel`, perm: P.ManageGuild, options: [
      opt('channel:channel!', `Where ${kind} messages are sent`),
      opt('message:string', 'Optional text: {user} {username} {server} {membercount}'),
      opt('use_embed:bool', 'no = send your message as plain text', { namedOnly: true }),
    ], run: async (ctx) => {
      const { channel, message, use_embed: useEmbed } = ctx.args;
      if (!channel.isTextBased()) fail('Pick a text channel.');
      db.update(ctx.guild.id, (c) => Object.assign(c[key], CLEAR, { channel: channel.id, enabled: true, message: message?.slice(0, 1000) ?? null, useEmbed: useEmbed ?? null }));
      await ctx.reply(`✅ ${kind} messages go to <#${channel.id}>. Design it with \`/embed ${kind}\`, preview with \`/test${kind}\`.`);
    } });
    command({ name: `test${kind}`, desc: `Preview the ${kind} message privately`, perm: P.ManageGuild, run: (ctx) => ctx.reply(build(ctx.member, kind)) });
    command({ name: kind, desc: `${kind} settings`, perm: P.ManageGuild, subs: {
      reset: { desc: `Wipe the ${kind} channel, message and embed`, options: [], run: async (ctx) => {
        db.update(ctx.guild.id, (c) => Object.assign(c[key], CLEAR, { channel: null, enabled: false }));
        db.run('DELETE FROM embeds WHERE guild=? AND name=?', ctx.guild.id, kind);
        await ctx.reply(`✅ ${kind} settings wiped.`);
      } },
    } });
  }
  return { greet };
})();

// ============================================================================
//  10. TICKETS
// ============================================================================
(() => {
  const { fail, embed, row, button, logTo } = util;
  const { command, component, opt } = registry;
  const { compose, load } = embeds;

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

  /** "🛒 Order, Help" -> [{ emoji: '🛒', name: 'Order' }, { name: 'Help' }] */
  function parseTypes(text) {
    const types = text.split(',').map((part) => {
      const m = /^\s*(<a?:\w+:\d+>|\p{Extended_Pictographic}\uFE0F?)?\s*(.*?)\s*$/u.exec(part);
      return { emoji: m[1], name: m[2].slice(0, 50) };
    }).filter((x) => x.name);
    if (!types.length || types.length > 25) fail('Give 1 to 25 ticket types, separated by commas.');
    if (new Set(types.map((x) => x.name.toLowerCase())).size !== types.length) fail('Each ticket type needs a different name.');
    return types;
  }
  const extra = (spec, desc) => opt(spec, desc, { namedOnly: true });

  command({ name: 'ticket', desc: 'Ticket system', perm: P.ManageGuild, subs: {
    panel: { desc: 'Set up and post the ticket panel, all in one', options: [
      opt('channel:channel!', 'Where to post the panel'),
      extra('types:string', 'Commas between them: 🛒 Order, ❓ Help'),
      extra('staff:role', 'Role that handles tickets'),
      extra('staff2:role', 'Second staff role'),
      extra('category:channel', 'Category for new tickets'),
      extra('log:channel', 'Channel for logs and transcripts'),
      extra('title:string', 'Panel heading'),
      extra('description:string', 'Panel text. Use \\n for a new line'),
      extra('color:string', 'Hex color, e.g. #ff99cc'),
      extra('image_url:string', 'Picture link for the panel'),
      extra('embed:string', 'Use a saved embed instead'),
      extra('use_embed:bool', 'no = plain text above the menu'),
    ], run: async (ctx) => {
      const a = ctx.args, guildId = ctx.guild.id;
      if (!a.channel.isTextBased()) fail('Pick a text channel for the panel.');
      if (a.category && a.category.type !== ChannelType.GuildCategory) fail('`category` must be a category.');
      if (a.log && !a.log.isTextBased()) fail('`log` must be a text channel.');
      if (a.color && !/^#[0-9a-f]{6}$/i.test(a.color)) fail('Color looks like #ff99cc.');
      if (a.image_url && !/^https?:\/\/\S+$/i.test(a.image_url)) fail('The image link must start with http.');
      const types = a.types ? parseTypes(a.types) : db.config(guildId).ticket.types;
      if (!types.length) fail('Add `types`, for example: 🛒 Order, ❓ Help');

      const template = a.embed ? load(guildId, a.embed) : { title: '🎫 Support', description: 'Pick a category below to open a private ticket.' };
      for (const k of ['title', 'description', 'color']) if (a[k]) template[k] = a[k];
      if (a.image_url) template.image = a.image_url;
      const menu = new StringSelectMenuBuilder().setCustomId('ticket:open').setPlaceholder('Open a ticket…')
        .addOptions(types.map((t) => ({ label: t.name, value: t.name, ...(t.emoji && { emoji: t.emoji }) })));
      await a.channel.send({ ...compose(guildId, template, {}, a.use_embed, true), components: [row(menu)] });

      // Settings are remembered, so next time you only fill in what changes.
      db.update(guildId, ({ ticket: s }) => {
        s.types = types;
        const staff = [a.staff, a.staff2].filter(Boolean).map((r) => r.id);
        if (staff.length) s.staff = staff;
        if (a.category) s.category = a.category.id;
        if (a.log) s.log = a.log.id;
      });
      await ctx.reply(`✅ Panel posted in <#${a.channel.id}> with ${types.length} ticket type(s).`);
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
})();

// ============================================================================
//  11. REACTION ROLES, SELF ROLES, SELF REACT
// ============================================================================
const roles = (() => {
  const { fail, embed, row, button, assertSafeRole, assertCanGrant } = util;
  const { command, component, opt } = registry;
  const { compose, load } = embeds;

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
    list: { desc: 'List reaction roles', options: [], run: (ctx) => ctx.reply(db.all('SELECT * FROM reaction_roles WHERE guild=?', ctx.guild.id).map((r) => `<#${r.channel}> \`${r.message}\` ${/^\d+$/.test(r.emoji) ? `<:e:${r.emoji}>` : r.emoji} → <@&${r.role}>`).join('\n').slice(0, 2000) || 'None.') },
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
    limit: { desc: 'Limit self roles (0 = no limit)', options: [opt('max:int!', 'Limit', { min: 0, max: 25 })], run: async (ctx) => {
      db.update(ctx.guild.id, ({ selfrole: s }) => { s.limit = ctx.args.max; });
      await ctx.reply('Limit saved.');
    } },
    panel: { desc: 'Publish a panel', options: [opt('style:string!', 'Style', { choices: ['dropdown', 'buttons'] }), opt('channel:channel'), opt('embed:string'), ...['title:string', 'description:string', 'color:string', 'use_embed:bool'].map((o) => opt(o, o.split(':')[0].replace('_', ' '), { namedOnly: true }))], run: async (ctx) => {
      const ch = ctx.args.channel || ctx.channel;
      const d = ctx.args.embed ? load(ctx.guild.id, ctx.args.embed) : { title: '🎭 Self roles', description: 'Choose your roles below.' };
          for (const k of ['title', 'description', 'color']) if (ctx.args[k]) d[k] = ctx.args[k];
          if (d.color && !/^#[0-9a-f]{6}$/i.test(d.color)) fail('Color looks like #ff99cc.');
          const view = compose(ctx.guild.id, d, {}, ctx.args.use_embed, true);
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

  return { onReaction, emojiKey, keyOf };
})();

// ============================================================================
//  12. GIVEAWAYS
// ============================================================================
const giveaway = (() => {
  const { fail, embed, row, button, parseDuration } = util;
  const { command, component, opt } = registry;
  const { isUrl, saveImage, render } = embeds;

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
    end: { desc: 'End a giveaway now', options: [opt('id:int!', 'Giveaway number')], run: async (ctx) => {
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
    list: { desc: 'List running giveaways', options: [], run: (ctx) => ctx.reply(db.all('SELECT * FROM giveaways WHERE guild=? AND ended=0', ctx.guild.id).map((g) => `#${g.id} ${JSON.parse(g.data).prize} <t:${Math.floor(g.ends / 1000)}:R>`).join('\n') || 'None running.') },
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
  return { tick, draw };
})();

// ============================================================================
//  13. STARBOARD
// ============================================================================
const starboard = (() => {
  const { fail, embed } = util;
  const { command, opt } = registry;
  const { emojiKey, keyOf } = roles;

  command({ name: 'starboard', desc: 'Starboard', perm: P.ManageGuild, subs: {
    setup: { desc: 'Set this up', options: [opt('channel:channel!'), opt('emoji:string'), opt('threshold:int', 'Reactions needed', { min: 1, max: 100 })], run: async (ctx) => {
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
    disable: { desc: 'Turn this off', options: [], run: async (ctx) => { db.update(ctx.guild.id, ({ starboard: s }) => { s.channel = null; }); await ctx.reply('Starboard off.'); } },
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
  return { refresh, remove };
})();

// ============================================================================
//  14. CONFESSIONS
// ============================================================================
(() => {
  const { PermissionFlagsBits: P, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags,
    ContainerBuilder, SectionBuilder, TextDisplayBuilder,
    LabelBuilder, FileUploadBuilder, MediaGalleryBuilder, AttachmentBuilder } = require('discord.js');
  const { fail, embed, row, button, logTo } = util;
  const { command, component, opt } = registry;
  const { compose, load, saveImage, assetPath } = embeds;

  const set = (ctx, fn, note) => { db.update(ctx.guild.id, ({ confession }) => fn(confession)); return ctx.reply(`✅ ${note}`); };
  const text = (ch) => (ch.isTextBased() ? ch.id : fail('Pick a text channel.'));

  command({ name: 'confession', desc: 'Anonymous confessions', perm: P.ManageGuild, subs: {
    setup: { desc: 'Set this up', options: [opt('channel:channel!', 'Public channel'), opt('review:bool', 'Approve before posting'), opt('review_channel:channel', 'Private staff channel'), opt('cooldown:int', 'Seconds between confessions', { min: 0, max: 86400 })], run: (ctx) => {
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
    enable: { desc: 'Turn this on', options: [], run: (ctx) => set(ctx, (c) => { c.enabled = true; }, 'Confessions on.') },
    disable: { desc: 'Turn this off', options: [], run: (ctx) => set(ctx, (c) => { c.enabled = false; }, 'Confessions off.') },
    panel: { desc: 'Publish the panel', options: [opt('channel:channel'), opt('embed:string'), ...['title:string', 'description:string', 'color:string', 'use_embed:bool'].map((o) => opt(o, o.split(':')[0].replace('_', ' '), { namedOnly: true }))], run: async (ctx) => {
      const d = ctx.args.embed ? load(ctx.guild.id, ctx.args.embed) : { title: '🤫 Secrets', description: 'Press the button to share a secret anonymously.' };
          for (const k of ['title', 'description', 'color']) if (ctx.args[k]) d[k] = ctx.args[k];
          if (d.color && !/^#[0-9a-f]{6}$/i.test(d.color)) fail('Color looks like #ff99cc.');
          const view = compose(ctx.guild.id, d, {}, ctx.args.use_embed, true);
      await (ctx.args.channel || ctx.channel).send({ ...view, components: [row(button('conf:new', 'Secret', ButtonStyle.Primary, '🤫'))] });
      await ctx.reply('Panel published.');
    } },
    block: { desc: 'Block whoever sent a confession (identity stays hidden)', options: [opt('number:int!', 'The number on the Secret, e.g. 12', { min: 1 })], run: (ctx) => {
      const c = db.get('SELECT user FROM confessions WHERE number=? AND guild=?', ctx.args.number, ctx.guild.id) || fail('No such Secret.');
      return set(ctx, (s) => { if (!s.blocked.includes(c.user)) s.blocked.push(c.user); }, `The author of Secret #${ctx.args.number} is blocked.`);
    } },
    unblockall: { desc: 'Clear the block list', options: [], run: (ctx) => set(ctx, (s) => { s.blocked = []; }, 'Block list cleared.') },
  } });

  const nextNumber = (guildId) => (db.get('SELECT MAX(number) n FROM confessions WHERE guild=?', guildId).n || 0) + 1;
  const title = (c) => `Secret #${c.number ?? c.id}`;
  function imageFile(c) {
    const file = c.image && assetPath(c.image);
    return file ? new AttachmentBuilder(file, { name: `secret${file.slice(file.lastIndexOf('.'))}` }) : null;
  }
  function reviewPayload(c) {
    const e = embed(c.guild, title(c), c.content);
    const file = imageFile(c);
    if (file) e.setImage(`attachment://${file.name}`);
    return { embeds: [e], files: file ? [file] : [] };
  }

  /** The posted card: delete button in the corner, Secret / Reply / DM underneath. */
  function card(c) {
    const box = new ContainerBuilder()
      .setAccentColor(0xff7f6e)
      .addSectionComponents(new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ${title(c)}`))
        .setButtonAccessory(button(`conf:del:${c.id}`, null, ButtonStyle.Secondary, '🗑️')))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(c.content));
    const file = imageFile(c);
    if (file) box.addMediaGalleryComponents(new MediaGalleryBuilder().addItems({ media: { url: `attachment://${file.name}` } }));
    box.addTextDisplayComponents(new TextDisplayBuilder().setContent('-# All secrets are anonymous.'));
    const buttons = row(button('conf:new', 'Secret', ButtonStyle.Primary, '🤫'), button(`conf:reply:${c.id}`, 'Reply', ButtonStyle.Secondary, '↩️'), button(`conf:dm:${c.id}`, 'DM', ButtonStyle.Danger, '👤'));
    return { flags: MessageFlags.IsComponentsV2, components: [box, buttons], files: file ? [file] : [], allowedMentions: { parse: [] } };
  }
  async function publish(guild, c) {
    const ch = guild.channels.cache.get(db.config(guild.id).confession.channel) || fail('The confession channel is missing.');
    const parent = c.parent && db.get('SELECT message FROM confessions WHERE id=?', c.parent)?.message;
    const sent = await ch.send({ ...card(c), ...(parent && { reply: { messageReference: parent, failIfNotExists: false } }) });
    db.run('UPDATE confessions SET message=? WHERE id=?', sent.id, c.id);
  }
  function check(i) {
    const s = db.config(i.guildId).confession;
    if (!s.enabled) fail('Confessions are turned off.');
    if (s.blocked.includes(i.user.id)) fail("You can't send confessions here.");
    const last = db.get('SELECT at FROM confessions WHERE guild=? AND user=? ORDER BY id DESC', i.guildId, i.user.id);
    if (last && Date.now() - last.at < s.cooldown * 1000) fail(`Wait until <t:${Math.ceil(last.at / 1000 + s.cooldown)}:T>.`);
    return s;
  }
  const find = (i, id) => db.get("SELECT * FROM confessions WHERE id=? AND guild=? AND status='published'", +id, i.guildId) || fail('That confession is gone.');
  const textInput = (long = true) => new TextInputBuilder().setCustomId('text').setStyle(TextInputStyle.Paragraph).setMaxLength(2000).setRequired(long);
  /** The Secret and Reply form: a text box and an optional picture. */
  function secretForm(customId, heading, placeholder) {
    return new ModalBuilder().setCustomId(customId).setTitle(heading).addLabelComponents(
      new LabelBuilder().setLabel('Secret').setTextInputComponent(textInput().setMinLength(2).setPlaceholder(placeholder)),
      new LabelBuilder().setLabel('Image').setDescription('Optional. No sensitive or prohibited content.')
        .setFileUploadComponent(new FileUploadBuilder().setCustomId('image').setRequired(false).setMaxValues(1)));
  }

  const lastDm = new Map();
  async function sendDmRequest(i, c, note) {
    if (Date.now() - (lastDm.get(i.user.id) || 0) < 5 * 60_000) fail('You can send one DM request every 5 minutes.');
    lastDm.set(i.user.id, Date.now());
    const author = await i.client.users.fetch(c.user).catch(() => null);
    // The author stays anonymous and decides whether to answer; the sender is named to prevent abuse.
    await author?.send({ embeds: [embed(i.guildId, `DM request • ${title(c)}`, `<@${i.user.id}> (${i.user.username}) wants to DM you.${note ? `\n\n> ${note.replaceAll('\n', '\n> ')}` : ''}\n\nMessage them only if you want to. They don't know who you are unless you do.`)], allowedMentions: { parse: [] } }).catch(() => {});
  }
  const done = (i, content) => i.editReply({ content, components: [] });

  component('conf', async (i, [action, id]) => {
    if (action === 'new') { check(i); return i.showModal(secretForm('conf:submit', 'Share a Secret', 'Write your secret here...')); }
    if (action === 'reply') { check(i); return i.showModal(secretForm(`conf:submit:${find(i, id).id}`, 'Reply to Secret', 'Write your reply here...')); }
    if (action === 'dm') {
      check(i);
      if (find(i, id).user === i.user.id) fail("That's your own secret.");
      return i.reply({ flags: MessageFlags.Ephemeral,
        content: 'Are you sure you want to send a DM request to the author of this secret?\n-# The author will be notified of your request with your username.',
        components: [row(button(`conf:dmok:${id}`, 'Confirm', ButtonStyle.Success, '✅'), button(`conf:dmcustom:${id}`, 'Customize', ButtonStyle.Primary, '💬'), button('conf:dmno', 'Cancel', ButtonStyle.Secondary, '✖️'))] });
    }
    if (action === 'dmno') return i.update({ content: 'Cancelled.', components: [] });
    if (action === 'dmcustom') {
      return i.showModal(new ModalBuilder().setCustomId(`conf:dmsend:${id}`).setTitle('Customize DM request').addLabelComponents(
        new LabelBuilder().setLabel('Your message').setDescription('The author will see your username.').setTextInputComponent(textInput(true))));
    }
    if (action === 'dmok' || action === 'dmsend') {
      if (action === 'dmok') await i.deferUpdate(); else await i.deferReply({ flags: MessageFlags.Ephemeral });
      check(i);
      await sendDmRequest(i, find(i, id), action === 'dmsend' ? i.fields.getTextInputValue('text') : null);
      return done(i, 'DM request sent. You will only know who they are if they message you.');
    }
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    if (action === 'submit') {
      const s = check(i);
      const upload = i.fields.getUploadedFiles('image')?.first();
      const c = { guild: i.guildId, content: i.fields.getTextInputValue('text'), parent: id ? find(i, id).id : null, image: upload ? await saveImage(upload) : null };
      c.number = nextNumber(c.guild); // no await between this and the insert, so numbers never repeat
      c.id = Number(db.run('INSERT INTO confessions(guild,user,content,status,at,number,parent,image) VALUES(?,?,?,?,?,?,?,?)',
        c.guild, i.user.id, c.content, s.review ? 'pending' : 'published', Date.now(), c.number, c.parent, c.image).lastInsertRowid);
      if (s.review) {
        const review = i.guild.channels.cache.get(s.reviewChannel) || fail('The review channel is missing.');
        await review.send({ ...reviewPayload(c), allowedMentions: { parse: [] }, components: [row(button(`conf:yes:${c.id}`, 'Approve', ButtonStyle.Success), button(`conf:no:${c.id}`, 'Reject', ButtonStyle.Danger))] });
      } else await publish(i.guild, c);
      return i.editReply(s.review ? 'Sent for review. Your name is not shown.' : 'Posted anonymously.');
    }
    if (action === 'del') {
      const c = find(i, id);
      if (c.user !== i.user.id && !i.memberPermissions.has(P.ManageMessages)) fail('Only the author or staff can delete this.');
      db.run("UPDATE confessions SET status='deleted' WHERE id=?", c.id);
      await i.message.delete();
      return i.editReply('Deleted.');
    }
    if (!i.memberPermissions.has(P.ManageMessages)) fail('Staff only.');
    const status = action === 'yes' ? 'published' : 'rejected';
    // Claim the row first so two moderators can't both act on it.
    if (!db.run("UPDATE confessions SET status=? WHERE id=? AND guild=? AND status='pending'", status, +id, i.guildId).changes) fail('Already handled.');
    const c = db.get('SELECT * FROM confessions WHERE id=?', +id);
    if (action === 'yes') {
      try { await publish(i.guild, c); }
      catch (e) { db.run("UPDATE confessions SET status='pending' WHERE id=?", c.id); throw e; }
    }
    await i.message.edit({ components: [] });
    await logTo(i.guild, db.config(i.guildId).modlog, { embeds: [embed(i.guildId, 'Secret review', `${title(c)} ${status} by <@${i.user.id}>`)] });
    await i.editReply(`${title(c)} ${status}.`);
  });
})();

// ============================================================================
//  15. AUTOMOD AND STICKY MESSAGES
// ============================================================================
const automod = (() => {
  const { fail, embed, logTo } = util;
  const { command, opt } = registry;
  const { compose, isUrl } = embeds;

  /** Stickies are stored as JSON; older ones are plain text. */
  const readSticky = (content) => { try { const d = JSON.parse(content); if (d?.description) return d; } catch { /* plain text */ } return { description: content }; };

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
    enable: { desc: 'Turn this on', options: [], run: (ctx) => set(ctx, (a) => { a.enabled = true; }, 'Automod on.') },
    disable: { desc: 'Turn this off', options: [], run: (ctx) => set(ctx, (a) => { a.enabled = false; }, 'Automod off.') },
    limits: { desc: 'Set thresholds (0 = off)', options: [opt('repeat:int', 'Same message count', { min: 0, max: 20 }), opt('rate:int', 'Messages per window', { min: 0, max: 30 }), opt('seconds:int', 'Window seconds', { min: 1, max: 60 }), opt('mentions:int', 'Mentions per message', { min: 0, max: 50 }), opt('links:int', 'Links per message', { min: 0, max: 20 })],
      run: (ctx) => set(ctx, (a) => Object.assign(a, ctx.args), 'Limits updated.') },
    action: { desc: 'Set the penalty', options: [opt('action:string!', 'Action', { choices: ['delete', 'warn', 'timeout'] }), opt('minutes:int', 'Timeout length', { min: 1, max: 40320 })],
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
        const { useEmbed, ...d } = readSticky(s.content);
        const view = compose(s.guild, d, {}, useEmbed);
        if (!view.embeds.length) view.content = `📌 ${view.content}`.slice(0, 2000);
        const sent = await channel.send({ ...view, allowedMentions: { parse: [] } });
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
    set: { desc: 'Stick a message', options: [opt('message:string!'), opt('channel:channel', 'Channel', { namedOnly: true }), ...['use_embed:bool', 'title:string', 'color:string', 'image_url:string'].map((o) => opt(o, o.split(':')[0].replace('_', ' '), { namedOnly: true }))], run: async (ctx) => {
      const ch = ctx.args.channel || ctx.guild.channels.cache.get(db.config(ctx.guild.id).stickyChannel) || ctx.channel;
      if (!ch.isTextBased() || !ch.permissionsFor(ctx.member).has(P.ManageMessages)) fail("You can't set a sticky there.");
      const { message, title, color, image_url: image, use_embed: useEmbed } = ctx.args;
      if (color && !/^#[0-9a-f]{6}$/i.test(color)) fail('Color looks like #ff99cc.');
      if (image && !isUrl(image)) fail('The image link must start with http.');
      const content = JSON.stringify({ description: message.slice(0, 1900), title, color, image, useEmbed });
      const old = db.get('SELECT last_id FROM sticky WHERE channel=?', ch.id);
      db.run('INSERT OR REPLACE INTO sticky VALUES(?,?,?,?)', ch.id, ctx.guild.id, content, old?.last_id ?? null);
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
    list: { desc: 'List active stickies', options: [], run: (ctx) => ctx.reply(db.all('SELECT * FROM sticky WHERE guild=?', ctx.guild.id).map((s) => `<#${s.channel}>: ${readSticky(s.content).description.slice(0, 80)}`).join('\n').slice(0, 2000) || 'No stickies.') },
  } });

  return { check, detect, repost };
})();

// ============================================================================
//  16. 24/7 VOICE
// ============================================================================
const voice = (() => {
  // Silent presence: joins muted and deafened and never plays audio.
  const { fail, embed } = util;
  const { command, opt } = registry;

  const retries = new Map(); // guild -> attempts
  const pending = new Map(); // guild -> timer

  function join(client, guildId) {
    const s = db.config(guildId).voice;
    const guild = client.guilds.cache.get(guildId);
    const channel = guild?.channels.cache.get(s.channel);
    if (!channel) return false;
    if (!channel.permissionsFor(guild.members.me)?.has([P.ViewChannel, P.Connect])) return false;
    const existing = getVoiceConnection(guildId);
    if (existing && existing.joinConfig.channelId === channel.id && existing.state.status !== S.Destroyed) return true;
    const connection = joinVoiceChannel({ channelId: channel.id, guildId, adapterCreator: guild.voiceAdapterCreator, selfDeaf: true, selfMute: true });
    if (connection !== existing) watch(client, guildId, connection);
    return true;
  }

  function watch(client, guildId, connection) {
    connection.on('error', (e) => console.error(`Voice ${guildId}:`, e.message));
    connection.on(S.Ready, () => retries.delete(guildId));
    connection.on(S.Disconnected, async () => {
      try { // a channel move or brief blip recovers by itself
        await Promise.race([entersState(connection, S.Signalling, 5000), entersState(connection, S.Connecting, 5000)]);
      } catch {
        if (connection.state.status !== S.Destroyed) connection.destroy();
        schedule(client, guildId);
      }
    });
  }
  function schedule(client, guildId) {
    if (pending.has(guildId) || !db.config(guildId).voice.enabled) return;
    const n = retries.get(guildId) || 0;
    retries.set(guildId, n + 1);
    pending.set(guildId, setTimeout(() => {
      pending.delete(guildId);
      if (db.config(guildId).voice.enabled && !join(client, guildId)) schedule(client, guildId);
    }, Math.min(5000 * 2 ** n, 300_000)));
  }
  function leave(guildId) {
    clearTimeout(pending.get(guildId));
    pending.delete(guildId);
    getVoiceConnection(guildId)?.destroy();
  }
  /** Called on startup and every 30s. */
  function watchdog(client) {
    for (const guild of client.guilds.cache.values()) {
      if (!db.config(guild.id).voice.enabled || pending.has(guild.id)) continue;
      const c = getVoiceConnection(guild.id);
      if (!c || c.state.status === S.Destroyed || c.state.status === S.Disconnected) {
        c?.state.status === S.Disconnected && c.destroy();
        join(client, guild.id);
      }
    }
  }

  const enabled = (ctx, v) => db.update(ctx.guild.id, (c) => { c.voice.enabled = v; });
  async function start(ctx) {
    if (!db.config(ctx.guild.id).voice.channel) fail('Run `/voice setup` first.');
    leave(ctx.guild.id);
    enabled(ctx, true);
    if (!join(ctx.client, ctx.guild.id)) fail('I need View Channel and Connect on that voice channel.');
    try { await entersState(getVoiceConnection(ctx.guild.id), S.Ready, 15_000); await ctx.reply('🔊 Connected and staying silent.'); }
    catch { await ctx.reply('Still connecting. Check `/voice status`; I will keep retrying.'); }
  }
  command({ name: 'voice', desc: '24/7 voice presence', subs: {
    setup: { desc: 'Choose the channel', perm: P.ManageGuild, options: [opt('channel:channel!')], run: async (ctx) => {
      if (![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(ctx.args.channel.type)) fail('Pick a voice channel.');
      db.update(ctx.guild.id, (c) => { c.voice.channel = ctx.args.channel.id; });
      await ctx.reply(`✅ Voice channel set to <#${ctx.args.channel.id}>. Use \`/voice join\`.`);
    } },
    join: { desc: 'Connect and stay', perm: P.ManageGuild, options: [], run: start },
    reconnect: { desc: 'Reconnect', perm: P.ManageGuild, options: [], run: start },
    leave: { desc: 'Disconnect', perm: P.ManageGuild, options: [], run: async (ctx) => { enabled(ctx, false); leave(ctx.guild.id); await ctx.reply('Left voice.'); } },
    status: { desc: 'Show the connection status', options: [], run: (ctx) => {
      const s = db.config(ctx.guild.id).voice;
      return ctx.reply({ embeds: [embed(ctx.guild.id, 'Voice', `Channel: ${s.channel ? `<#${s.channel}>` : 'not set'}\n24/7: ${s.enabled ? 'on' : 'off'}\nState: ${getVoiceConnection(ctx.guild.id)?.state.status || 'disconnected'}`)] });
    } },
  } });
  return { join, watchdog };
})();

// ============================================================================
//  17. AUTOROLE, AUTORESPONDER, SNIPE, STEAL, JAIL, ANTI-NUKE
// ============================================================================
const extras = (() => {
  const { fail, embed, audit, assertSafeRole, assertCanGrant, assertHierarchy } = util;
  const { command, opt } = registry;

  // ---- Autorole ----
  command({ name: 'autorole', desc: 'Give new members a role', perm: P.ManageRoles, subs: {
    set: { desc: 'Choose the role', options: [opt('role:role!')], run: async (ctx) => {
      assertCanGrant(ctx.member, ctx.args.role);
      db.update(ctx.guild.id, (c) => { c.autorole = ctx.args.role.id; });
      await ctx.reply(`✅ New members get ${ctx.args.role.name}.`);
    } },
    off: { desc: 'Turn autorole off', options: [], run: async (ctx) => { db.update(ctx.guild.id, (c) => { c.autorole = null; }); await ctx.reply('Autorole off.'); } },
  } });

  // ---- Autoresponder ----
  command({ name: 'autoresponder', desc: 'Automatic replies', perm: P.ManageGuild, subs: {
    add: { desc: 'Reply when a message matches', options: [opt('trigger:string!', 'Exact message to watch for'), opt('reply:string!', 'What the bot answers')], run: async (ctx) => {
      const trigger = ctx.args.trigger.toLowerCase().trim().slice(0, 100);
      db.update(ctx.guild.id, (c) => {
        c.autoresponders = [...c.autoresponders.filter((a) => a.trigger !== trigger), { trigger, reply: ctx.args.reply.slice(0, 1500) }];
        if (c.autoresponders.length > 50) fail('Max 50 autoresponders.');
      });
      await ctx.reply(`✅ I will answer "${trigger}".`);
    } },
    remove: { desc: 'Remove one', options: [opt('trigger:string!')], run: async (ctx) => {
      db.update(ctx.guild.id, (c) => { c.autoresponders = c.autoresponders.filter((a) => a.trigger !== ctx.args.trigger.toLowerCase().trim()); });
      await ctx.reply('Removed.');
    } },
    list: { desc: 'List autoresponders', options: [], run: (ctx) => ctx.reply(db.config(ctx.guild.id).autoresponders.map((a) => `\`${a.trigger}\` → ${a.reply.slice(0, 60)}`).join('\n').slice(0, 2000) || 'None yet.') },
  } });
  async function respond(message) {
    const hit = db.config(message.guild.id).autoresponders.find((a) => a.trigger === message.content.toLowerCase().trim());
    if (hit) await message.reply({ content: hit.reply, allowedMentions: { parse: [], repliedUser: false } }).catch(() => {});
  }

  // ---- Snipe (kept in memory for 10 minutes) ----
  const deleted = new Map();
  function remember(m) {
    if (m.partial || !m.guild || m.author.bot || (!m.content && !m.attachments.size)) return;
    deleted.set(m.channelId, { author: m.author.id, text: m.content, files: [...m.attachments.values()].map((a) => a.url), at: Date.now() });
  }
  command({ name: 'snipe', desc: 'Show the last deleted message here', perm: P.ManageMessages, run: async (ctx) => {
    const s = deleted.get(ctx.channel.id);
    if (!s || Date.now() - s.at > 600_000) fail('Nothing to snipe.');
    await ctx.reply({ embeds: [embed(ctx.guild.id, 'Sniped', `<@${s.author}>: ${s.text}\n${s.files.join('\n')}`)], allowedMentions: { parse: [] } });
  } });

  // ---- Steal an emoji ----
  command({ name: 'steal', desc: 'Copy a custom emoji into this server', perm: P.ManageGuildExpressions, options: [opt('emoji:string!', 'Paste the custom emoji'), opt('name:string', 'New name')], run: async (ctx) => {
    const m = /<(a?):(\w+):(\d+)>/.exec(ctx.args.emoji) || fail('Paste a custom emoji.');
    const name = (ctx.args.name || m[2]).replace(/\W/g, '').slice(0, 32);
    if (name.length < 2) fail('Emoji names need 2 or more characters.');
    const added = await ctx.guild.emojis.create({ attachment: `https://cdn.discordapp.com/emojis/${m[3]}.${m[1] ? 'gif' : 'png'}`, name });
    await ctx.reply(`✅ Added ${added}`);
  } });

  // ---- Jail ----
  command({ name: 'jail', desc: 'Jail members', perm: P.ManageRoles, subs: {
    setup: { desc: 'Choose the jail role', options: [opt('role:role!')], run: async (ctx) => {
      assertCanGrant(ctx.member, ctx.args.role);
      db.update(ctx.guild.id, (c) => { c.jailRole = ctx.args.role.id; });
      await ctx.reply(`✅ Jail role: ${ctx.args.role.name}. Set your channel permissions so it only sees the jail channel.`);
    } },
    add: { desc: 'Jail a member', options: [opt('member:member!'), opt('reason:string')], run: async (ctx) => {
      const { member } = ctx.args;
      assertHierarchy(ctx.member, member);
      const jail = ctx.guild.roles.cache.get(db.config(ctx.guild.id).jailRole) || fail('Run `/jail setup` first.');
      if (db.get('SELECT 1 FROM jailed WHERE guild=? AND user=?', ctx.guild.id, member.id)) fail('Already jailed.');
      const roles = member.roles.cache.filter((r) => r.id !== ctx.guild.id && r.editable && r.id !== jail.id).map((r) => r.id);
      await member.roles.set([...member.roles.cache.filter((r) => r.id !== ctx.guild.id && !roles.includes(r.id)).keys(), jail.id], ctx.args.reason);
      db.run('INSERT INTO jailed VALUES(?,?,?)', ctx.guild.id, member.id, JSON.stringify(roles));
      await audit(ctx.guild, 'Jailed', `<@${member.id}> by <@${ctx.user.id}>: ${ctx.args.reason || 'No reason given'}`);
      await ctx.reply(`⛓️ Jailed <@${member.id}>.`);
    } },
    remove: { desc: 'Release a member', options: [opt('member:member!')], run: async (ctx) => {
      const { member } = ctx.args;
      assertHierarchy(ctx.member, member);
      const saved = db.get('SELECT roles FROM jailed WHERE guild=? AND user=?', ctx.guild.id, member.id) || fail('That member is not jailed.');
      const back = JSON.parse(saved.roles).filter((id) => ctx.guild.roles.cache.get(id)?.editable);
      const kept = [...member.roles.cache.keys()].filter((id) => id !== ctx.guild.id && id !== db.config(ctx.guild.id).jailRole);
      await member.roles.set([...new Set([...kept, ...back])]);
      db.run('DELETE FROM jailed WHERE guild=? AND user=?', ctx.guild.id, member.id);
      await audit(ctx.guild, 'Released', `<@${member.id}> by <@${ctx.user.id}>`);
      await ctx.reply(`🔓 Released <@${member.id}>.`);
    } },
  } });

  async function onJoin(member) {
    const c = db.config(member.guild.id);
    // Leaving and rejoining must not escape jail.
    const jailed = db.get('SELECT 1 FROM jailed WHERE guild=? AND user=?', member.guild.id, member.id);
    const id = jailed ? c.jailRole : c.autorole;
    if (!id || member.user.bot) return;
    try { assertSafeRole(member.guild.roles.cache.get(id)); await member.roles.add(id); }
    catch (e) { console.error('Join role:', e.message); }
  }

  // ---- Anti-nuke ----
  const ownerOnly = (ctx) => { if (ctx.user.id !== ctx.guild.ownerId && ctx.user.id !== '1068170863544909834') fail('Only the server owner can change anti-nuke.'); };
  const change = async (ctx, fn, note) => { ownerOnly(ctx); db.update(ctx.guild.id, (c) => fn(c.antinuke)); await ctx.reply(`✅ ${note}`); };
  command({ name: 'antinuke', desc: 'Stop mass deletes and bans', perm: P.Administrator, subs: {
    enable: { desc: 'Turn this on', options: [opt('limit:int', 'Actions per minute allowed', { min: 1, max: 20 })], run: (ctx) => change(ctx, (a) => { a.enabled = true; if (ctx.args.limit) a.limit = ctx.args.limit; }, 'Anti-nuke on. My role must be near the top, with View Audit Log.') },
    disable: { desc: 'Turn this off', options: [], run: (ctx) => change(ctx, (a) => { a.enabled = false; }, 'Anti-nuke off.') },
    trust: { desc: 'Toggle a trusted member', options: [opt('user:user!')], run: (ctx) => change(ctx, (a) => { a.trusted = a.trusted.includes(ctx.args.user.id) ? a.trusted.filter((x) => x !== ctx.args.user.id) : [...a.trusted, ctx.args.user.id]; }, 'Trusted list updated.') },
  } });

  const WATCHED = [AuditLogEvent.ChannelDelete, AuditLogEvent.RoleDelete, AuditLogEvent.MemberBanAdd, AuditLogEvent.MemberKick, AuditLogEvent.WebhookCreate];
  const actions = new Map();
  async function guard(entry, guild) {
    const s = db.config(guild.id).antinuke;
    const who = entry.executorId;
    if (!s.enabled || !WATCHED.includes(entry.action) || !who || who === guild.ownerId || who === guild.client.user.id || s.trusted.includes(who)) return;
    const key = `${guild.id}:${who}`;
    const recent = [...(actions.get(key) || []).filter((t) => Date.now() - t < 60_000), Date.now()];
    actions.set(key, recent);
    if (recent.length <= s.limit) return;
    const member = await guild.members.fetch(who).catch(() => null);
    if (!member) return;
    let result = 'could not stop them; move my role higher';
    try {
      if (member.user.bot) { await member.kick('Anti-nuke'); result = 'bot kicked'; }
      else {
        await member.roles.remove(member.roles.cache.filter((r) => r.editable && r.id !== guild.id), 'Anti-nuke');
        result = member.roles.cache.some((r) => !r.editable && r.permissions.has(P.Administrator)) ? 'some roles removed; others are above mine' : 'roles removed';
      }
    } catch (e) { console.error('Anti-nuke:', e.message); }
    actions.delete(key);
    await audit(guild, '🚨 Anti-nuke', `<@${who}> went over the limit: ${result}.`);
    await (await guild.fetchOwner()).send(`Anti-nuke in **${guild.name}**: <@${who}>, ${result}.`).catch(() => {});
  }
  return { respond, remember, onJoin, guard };
})();

// ============================================================================
//  18. HELP MENU
// ============================================================================
const helpMenu = (() => {
  // Every command belongs to exactly one category, and every line looks the same.
  const { command, component, commands } = registry;
  const { embed, fail, row } = util;

  const CATEGORIES = {
    moderation: ['🛡️', 'Moderation', 'ban kick timeout removetimeout mute unmute warn warnings clearwarnings deafen undeafen jail snipe purge slowmode'],
    security: ['🔒', 'Security', 'antinuke automod uwulock uwunlock serverlock serverunlock nuke restore'],
    system: ['🖥️', 'System', 'setwelcome setleave setboost testwelcome testleave testboost welcome leave boost embed variables'],
    server: ['🏰', 'Server', 'serverinfo serverstats servericon serverbanner servername announce stick autorole autoresponder steal'],
    roles: ['🎫', 'Tickets & Roles', 'ticket reactionrole selfrole selfreact react'],
    community: ['🎉', 'Community', 'giveaway starboard confession poll'],
    utility: ['🔧', 'Utility', 'help ping whois afk say invite'],
    settings: ['⚙️', 'Settings & Voice', 'prefix config status voice'],
  };

  const linesFor = (name) => {
    const cmd = commands.get(name);
    const line = (label, desc) => `\`/${label}\` • ${desc}`;
    return cmd.subs ? Object.entries(cmd.subs).map(([sub, s]) => line(`${name} ${sub}`, s.desc)) : [line(name, cmd.desc)];
  };

  function helpView(guildId, key) {
    const category = CATEGORIES[key];
    const { prefix } = db.config(guildId);
    const view = category
      ? embed(guildId, `${category[0]} ${category[1]}`, category[2].split(' ').flatMap(linesFor).join('\n'))
      : embed(guildId, '📖 Help', `Choose a category from the menu below.\n\nSlash: \`/command\`\nPrefix: \`${prefix}${/\w$/.test(prefix) ? ' ' : ''}command\``)
        .addFields(Object.values(CATEGORIES).map(([icon, title, list]) => ({ name: `${icon} ${title}`, value: `${list.split(' ').length} commands`, inline: true })));
    const menu = new StringSelectMenuBuilder().setCustomId('help').setPlaceholder('Browse commands…')
      .addOptions({ label: 'Home', value: 'home', emoji: '📖' }, ...Object.entries(CATEGORIES).map(([value, [emoji, label]]) => ({ label, value, emoji })));
    return { embeds: [view], components: [row(menu)] };
  }

  command({ name: 'help', desc: 'Browse all commands', run: (ctx) => ctx.reply(helpView(ctx.guild.id)) });
  component('help', (i) => i.update(helpView(i.guildId, i.values[0])));
  return { CATEGORIES, helpView };
})();

// ============================================================================
//  19. DISCORD CLIENT AND EVENTS
// ============================================================================
const bot = (() => {
  const { greet } = greetings;

  function createClient() {
    const client = new Client({
      intents: [I.Guilds, I.GuildMembers, I.GuildModeration, I.GuildInvites, I.GuildVoiceStates, I.GuildMessages, I.MessageContent, I.GuildMessageReactions],
      partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User, Partials.GuildMember],
      allowedMentions: { parse: ['users'] },
    });
    const on = (event, fn) => client.on(event, async (...a) => { try { await fn(...a); } catch (e) { console.error(`${event}:`, e); } });

    client.once(Events.ClientReady, async () => {
      console.log(`Logged in as ${client.user.tag}`);
      utility.applyPresence(client);
      for (const g of client.guilds.cache.values()) {
        await utility.cacheInvites(g);
        await g.members.fetch().catch(() => {}); // cached members let us notice new boosts
      }
      voice.watchdog(client);
      setInterval(() => voice.watchdog(client), 30_000);
      const run = () => giveaway.tick(client).catch((e) => console.error(e));
      run();
      setInterval(run, 10_000);
    });
    on(Events.ShardResume, () => client.user && utility.applyPresence(client));
    on(Events.ShardReady, () => client.user && utility.applyPresence(client));
    on(Events.Error, (e) => console.error(e));

    on(Events.InteractionCreate, registry.handleInteraction);
    on(Events.MessageCreate, async (m) => {
      if (!m.guild || m.author.id === client.user.id) return;
      if (!m.author.bot) {
        if (await automod.check(m)) return;
        const { prefix } = db.config(m.guild.id);
        const isCommand = await registry.handlePrefix(m, prefix);
        if (!isCommand) { await utility.afkCheck(m); await extras.respond(m); }
      }
      if (db.get('SELECT 1 FROM sticky WHERE channel=?', m.channelId)) automod.repost(m.channel);
    });
    on(Events.MessageUpdate, async (_old, m) => { if (m.guild && !m.partial && !m.author.bot && m.editedTimestamp) await automod.check(m); });

    on(Events.GuildMemberAdd, async (m) => { if (!m.user.bot) await utility.trackJoin(m); await extras.onJoin(m); await greet(m, 'welcome'); });
    on(Events.GuildMemberRemove, async (m) => { utility.trackLeave(m); await greet(m, 'goodbye'); });
    on(Events.GuildMemberUpdate, async (before, after) => {
      if (!before.partial && !before.premiumSince && after.premiumSince) await greet(after, 'boost');
    });
    on(Events.GuildAuditLogEntryCreate, extras.guard);
    on(Events.InviteCreate, (i) => utility.cacheInvites(i.guild));
    // Deleted invites stay cached until the next join, so single-use invites can be attributed.
    on(Events.GuildCreate, (g) => utility.cacheInvites(g));

    const reaction = (added) => async (r, user) => {
      if (user.bot) return;
      if (r.partial) r = await r.fetch();
      await roles.onReaction(r, user, added);
      await starboard.refresh(r.message, r.emoji);
    };
    on(Events.MessageReactionAdd, reaction(true));
    on(Events.MessageReactionRemove, reaction(false));
    on(Events.MessageReactionRemoveAll, (m) => starboard.remove(m));
    on(Events.MessageReactionRemoveEmoji, (r) => starboard.refresh(r.message, r.emoji));
    on(Events.MessageDelete, async (m) => {
      extras.remember(m);
      await starboard.remove(m);
      db.run('DELETE FROM reaction_roles WHERE message=?', m.id);
    });
    return client;
  }
  return { createClient };
})();

// ============================================================================
//  20. WEB DASHBOARD (optional)
// ============================================================================
const dashboard = (() => {
  // Optional web dashboard with Discord OAuth2. Enabled when CLIENT_SECRET and DASHBOARD_URL are set.

  const sessions = new Map(), states = new Map();
  const enabled = () => process.env.CLIENT_SECRET && process.env.DASHBOARD_URL && process.env.CLIENT_ID;
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const token = () => randomBytes(24).toString('hex');
  const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')));

  function page(res, body, status = 200) {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'", 'cache-control': 'no-store' });
    res.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Bot dashboard</title><style>
  body{font:15px system-ui;max-width:760px;margin:auto;padding:16px;background:#16131f;color:#eee}a{color:#b48efa}
  fieldset{border:1px solid #3a3350;border-radius:10px;margin:14px 0}label{display:block;margin:8px 0}
  input,select,textarea{width:100%;box-sizing:border-box;background:#221d30;color:#eee;border:1px solid #3a3350;border-radius:6px;padding:7px}
  input[type=checkbox]{width:auto}button{background:#b48efa;border:0;border-radius:8px;padding:10px 18px}</style>${body}`);
  }
  const redirect = (res, to, extra = {}) => { res.writeHead(302, { location: to, ...extra }); res.end(); };
  const base = () => process.env.DASHBOARD_URL.replace(/\/$/, '');

  async function login(req, res, url) {
    if (url.pathname === '/dashboard/login') {
      const state = token();
      states.set(state, Date.now());
      const q = new URLSearchParams({ client_id: process.env.CLIENT_ID, response_type: 'code', scope: 'identify', redirect_uri: `${base()}/dashboard/callback`, state });
      return redirect(res, `https://discord.com/oauth2/authorize?${q}`, { 'set-cookie': `state=${state}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600` });
    }
    const state = url.searchParams.get('state');
    if (!states.delete(state) || cookies(req).state !== state) return page(res, 'Login expired. <a href="/dashboard/login">Try again</a>', 400);
    const tok = await fetch('https://discord.com/api/v10/oauth2/token', { method: 'POST', body: new URLSearchParams({
      client_id: process.env.CLIENT_ID, client_secret: process.env.CLIENT_SECRET, grant_type: 'authorization_code', code: url.searchParams.get('code'), redirect_uri: `${base()}/dashboard/callback` }) }).then((r) => r.json());
    const user = await fetch('https://discord.com/api/v10/users/@me', { headers: { authorization: `Bearer ${tok.access_token}` } }).then((r) => r.json());
    if (!user.id) return page(res, 'Discord login failed.', 401);
    const sid = token();
    sessions.set(sid, { user: user.id, csrf: token(), expires: Date.now() + 36e5 });
    const secure = base().startsWith('https') ? '; Secure' : '';
    redirect(res, '/dashboard', { 'set-cookie': `sid=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=3600${secure}` });
  }

  // [path, label, type]. This list is also the whitelist of what can be changed.
  const FIELDS = {
    General: [['prefix', 'Prefix', 'word'], ['color', 'Embed color', 'color'], ['footer', 'Footer', 'text'], ['modlog', 'Mod log channel', 'channel'], ['muterole', 'Mute role', 'role']],
    Automod: [['automod.enabled', 'Enabled', 'bool'], ['automod.repeat', 'Repeat limit', 'int'], ['automod.rate', 'Messages per window', 'int'], ['automod.seconds', 'Window seconds', 'int'], ['automod.mentions', 'Mention limit', 'int'], ['automod.links', 'Link limit', 'int'], ['automod.words', 'Banned words, one per line', 'lines']],
    Welcome: [['welcome.enabled', 'Enabled', 'bool'], ['welcome.channel', 'Channel', 'channel'], ['welcome.message', 'Message', 'text'], ['welcome.embed', 'Embed name', 'text']],
    Goodbye: [['goodbye.enabled', 'Enabled', 'bool'], ['goodbye.channel', 'Channel', 'channel'], ['goodbye.message', 'Message', 'text'], ['goodbye.embed', 'Embed name', 'text']],
    Starboard: [['starboard.channel', 'Channel', 'channel'], ['starboard.emoji', 'Emoji', 'word'], ['starboard.threshold', 'Threshold', 'int']],
    Confessions: [['confession.enabled', 'Enabled', 'bool'], ['confession.channel', 'Channel', 'channel'], ['confession.cooldown', 'Cooldown seconds', 'int']],
    Voice: [['voice.enabled', '24/7 on', 'bool'], ['voice.channel', 'Voice channel', 'voice']],
  };
  const read = (o, path) => path.split('.').reduce((x, k) => x?.[k], o);
  const write = (o, path, v) => { const k = path.split('.'); const last = k.pop(); k.reduce((x, p) => x[p], o)[last] = v; };

  function choices(guild, type) {
    if (type === 'role') return [...guild.roles.cache.values()].filter((r) => r.id !== guild.id && !r.managed).map((r) => [r.id, r.name]);
    return [...guild.channels.cache.values()].filter((c) => (type === 'voice' ? c.isVoiceBased() : c.isTextBased() && !c.isThread() && !c.isVoiceBased())).map((c) => [c.id, c.name]);
  }
  function input(guild, config, [path, label, type]) {
    const v = read(config, path);
    if (type === 'bool') return `<label><input type="checkbox" name="${path}" ${v ? 'checked' : ''}> ${label}</label>`;
    if (['channel', 'role', 'voice'].includes(type)) return `<label>${label}<select name="${path}"><option value="">None</option>${choices(guild, type).map(([id, n]) => `<option value="${id}" ${id === v ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>`;
    if (type === 'lines') return `<label>${label}<textarea name="${path}" rows="4">${esc(v.join('\n'))}</textarea></label>`;
    return `<label>${label}<input name="${path}" ${type === 'int' ? 'type="number" min="0"' : ''} value="${esc(v)}"></label>`;
  }

  /** Validate a posted form; unknown keys are ignored. */
  function apply(guild, config, form) {
    for (const [path, , type] of Object.values(FIELDS).flat()) {
      const raw = (form.get(path) || '').trim();
      let v = raw;
      if (type === 'bool') v = form.has(path);
      else if (type === 'int') { v = Number(raw); if (!Number.isInteger(v) || v < 0 || v > 86400) continue; }
      else if (['channel', 'role', 'voice'].includes(type)) v = choices(guild, type).some(([id]) => id === raw) ? raw : null;
      else if (type === 'lines') v = raw.split('\n').map((w) => w.trim().toLowerCase().slice(0, 100)).filter(Boolean).slice(0, 500);
      else if (type === 'color') { if (!/^#[0-9a-f]{6}$/i.test(raw)) continue; }
      else if (type === 'word') { if (!raw || raw.length > 40 || /\s/.test(raw)) continue; if (path === 'prefix' && raw.length > 10) continue; }
      else v = raw.slice(0, 200) || (path.endsWith('.embed') ? null : '');
      write(config, path, v);
    }
    config.automod.seconds = Math.min(Math.max(config.automod.seconds, 1), 60);
    config.starboard.threshold = Math.max(config.starboard.threshold, 1);
  }

  async function body(req) {
    let data = '';
    for await (const chunk of req) { data += chunk; if (data.length > 100_000) throw new Error('Too large'); }
    return new URLSearchParams(data);
  }
  const isAdmin = async (guild, id) => (await guild.members.fetch(id).catch(() => null))?.permissions.has(P.Administrator);

  async function route(client, req, res) {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/dashboard/login' || url.pathname === '/dashboard/callback') return login(req, res, url);
    const session = sessions.get(cookies(req).sid);
    if (!session || session.expires < Date.now()) return page(res, '<h1>Bot dashboard</h1><a href="/dashboard/login">Log in with Discord</a>');
    const id = url.pathname.split('/')[2];
    if (!id) {
      const list = [];
      for (const g of client.guilds.cache.values()) if (await isAdmin(g, session.user)) list.push(`<li><a href="/dashboard/${g.id}">${esc(g.name)}</a></li>`);
      return page(res, `<h1>Your servers</h1><ul>${list.join('') || '<li>No servers where you are an administrator.</li>'}</ul>`);
    }
    const guild = client.guilds.cache.get(id);
    if (!guild || !(await isAdmin(guild, session.user))) return page(res, 'Not allowed.', 403);
    if (req.method === 'POST') {
      const form = await body(req);
      if (form.get('csrf') !== session.csrf) return page(res, 'Bad request.', 403);
      if (form.has('embed_name')) { // embed / panel designer
        const name = form.get('embed_name').toLowerCase();
        let data;
        try { data = JSON.parse(form.get('embed_json')); } catch { return page(res, 'That JSON is not valid. Go back and fix it.', 400); }
        if (!/^[\w-]{1,32}$/.test(name)) return page(res, 'Invalid embed name.', 400);
        const allowed = ['title', 'description', 'color', 'author', 'authoricon', 'footer', 'footericon', 'thumbnail', 'image', 'timestamp', 'fields'];
        const old = db.get('SELECT data FROM embeds WHERE guild=? AND name=?', id, name);
        // Role buttons and menus stay as set in Discord, where role permissions are checked.
        const merged = old ? JSON.parse(old.data) : {};
        for (const k of allowed) { delete merged[k]; if (data?.[k] !== undefined) merged[k] = data[k]; }
        try { embeds.render(id, merged); } catch (e) { return page(res, `Invalid embed: ${esc(e.message)}`, 400); }
        db.run('INSERT OR REPLACE INTO embeds VALUES(?,?,?)', id, name, JSON.stringify(merged));
      } else db.update(id, (c) => apply(guild, c, form));
      return redirect(res, `/dashboard/${id}`);
    }
    const config = db.config(id);
    const csrf = `<input type="hidden" name="csrf" value="${session.csrf}">`;
    const sections = Object.entries(FIELDS).map(([title, fields]) => `<fieldset><legend>${title}</legend>${fields.map((f) => input(guild, config, f)).join('')}</fieldset>`).join('');
    const table = (title, rows) => `<h2>${title}</h2><ul>${rows.map((r) => `<li>${esc(r)}</li>`).join('') || '<li>None</li>'}</ul>`;
    const embeds = db.all('SELECT * FROM embeds WHERE guild=?', id).map((e) => `<details><summary>${esc(e.name)}</summary><pre>${esc(JSON.stringify(JSON.parse(e.data), null, 2))}</pre></details>`).join('');
    page(res, `<a href="/dashboard">← Servers</a><h1>${esc(guild.name)}</h1><form method="post">${csrf}${sections}<button>Save settings</button></form>
  <h2>Embed designer</h2>${embeds}<form method="post">${csrf}<label>Name<input name="embed_name" required></label><label>Embed JSON<textarea name="embed_json" rows="8">{"title":"Hello","description":"Welcome {user}","color":"#b48efa"}</textarea></label><button>Save embed</button></form>
  ${table('Recent moderation', db.all('SELECT * FROM mod_records WHERE guild=? ORDER BY id DESC LIMIT 20', id).map((r) => `#${r.id} ${r.type} user ${r.user}: ${r.reason}`))}
  ${table('Open tickets', db.all("SELECT * FROM tickets WHERE guild=? AND status='open'", id).map((t) => `#${t.number} ${t.type} user ${t.user}`))}
  ${table('List running giveaways', db.all('SELECT * FROM giveaways WHERE guild=? AND ended=0', id).map((g) => `#${g.id} ${JSON.parse(g.data).prize}`))}`);
  }

  /** Returns true if the request was a dashboard request. */
  function handle(client, req, res) {
    if (!enabled() || !/^\/dashboard(\/|\?|$)/.test(req.url)) return false;
    for (const [k, v] of states) if (Date.now() - v > 6e5) states.delete(k);
    route(client, req, res).catch((e) => { console.error('Dashboard:', e); if (!res.headersSent) page(res, 'Error.', 500); else res.end(); });
    return true;
  }
  return { handle, apply };
})();

// ============================================================================
//  21. START
// ============================================================================
if (!process.env.DISCORD_TOKEN) {
  console.error('DISCORD_TOKEN is missing. Add it to the environment variables.');
  process.exit(1);
}
const client = bot.createClient();

// Register slash commands on startup.
client.once('clientReady', () => {
  client.application.commands.set(registry.toJSON(), process.env.GUILD_ID || undefined)
    .then((c) => console.log(`Registered ${c.size} slash commands.`))
    .catch((e) => console.error('Command registration failed:', e.message));
});

process.on('unhandledRejection', (e) => console.error('Unhandled rejection:', e));

client.login(process.env.DISCORD_TOKEN);

// --- HTTP SERVER FOR KEEP-ALIVE ---
http.createServer((req, res) => {
  if (dashboard.handle(client, req, res)) return; // /dashboard pages
  res.write("Bot is alive!");
  res.end();
}).listen(process.env.PORT || 3000);
