// One command definition drives both the slash command and the prefix command.
const { SlashCommandBuilder, PermissionsBitField, ChannelType, MessageFlags, InteractionContextType } = require('discord.js');
const { UserError, fail } = require('./util');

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

async function execute(cmd, sub, ctx) {
  const spec = sub ? cmd.subs[sub] : cmd;
  const perm = spec.perm ?? cmd.perm;
  if (perm && !ctx.member.permissions.has(perm)) {
    fail(`You need: ${new PermissionsBitField(perm).toArray().join(', ')}`);
  }
  if (cmd.owner && ctx.user.id !== process.env.OWNER_ID) fail('Only the bot owner can use this.');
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

module.exports = { commands, command, component, opt, toJSON, parsePrefix, handleInteraction, handlePrefix };
