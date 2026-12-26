const { PermissionFlagsBits: P } = require('discord.js');
const db = require('../db');
const { fail, embed, parseDuration, assertHierarchy, audit, confirm } = require('../util');
const { command, opt } = require('../registry');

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
