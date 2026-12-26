const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits: P, MessageFlags } = require('discord.js');
const db = require('./db');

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
  const b = new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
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

module.exports = { UserError, fail, embed, parseDuration, assertSafeRole, assertCanGrant, assertHierarchy, logTo, audit, row, button, confirm };
