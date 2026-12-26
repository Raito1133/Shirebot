const { PermissionFlagsBits: P } = require('discord.js');
const db = require('../db');
const { fail, embed, audit, assertCanGrant } = require('../util');
const { command, opt } = require('../registry');

async function set(ctx, fn, note) {
  db.update(ctx.guild.id, fn);
  await audit(ctx.guild, 'Configuration changed', `<@${ctx.user.id}>: ${note}`);
  await ctx.reply(`✅ ${note}`);
}

command({ name: 'prefix', desc: 'Server prefix', subs: {
  set: { desc: 'Change the prefix', perm: P.ManageGuild, options: [opt('prefix:string!')], run: (ctx) => {
    const p = ctx.args.prefix.trim();
    if (!p || p.length > 10 || /\s/.test(p)) fail('A prefix is 1–10 characters with no spaces.');
    return set(ctx, (c) => { c.prefix = p; }, `Prefix is now \`${p}\``);
  } },
  view: { desc: 'Show the prefix', options: [], run: (ctx) => ctx.reply(`Prefix: \`${db.config(ctx.guild.id).prefix}\``) },
  reset: { desc: 'Back to !', perm: P.ManageGuild, options: [], run: (ctx) => set(ctx, (c) => { c.prefix = '!'; }, 'Prefix reset to `!`') },
} });

command({ name: 'config', desc: 'Server settings and branding', perm: P.ManageGuild, subs: {
  modlog: { desc: 'Moderation log channel', options: [opt('channel:channel!')], run: (ctx) => {
    if (!ctx.args.channel.isTextBased()) fail('Pick a text channel.');
    return set(ctx, (c) => { c.modlog = ctx.args.channel.id; }, `Logs go to <#${ctx.args.channel.id}>`);
  } },
  muterole: { desc: 'Role used by /mute', options: [opt('role:role!')], run: (ctx) => {
    assertCanGrant(ctx.member, ctx.args.role);
    return set(ctx, (c) => { c.muterole = ctx.args.role.id; }, `Mute role: ${ctx.args.role.name}. Remember to deny it Send Messages in your channels.`);
  } },
  color: { desc: 'Default embed color', options: [opt('hex:string!', 'e.g. #b48efa')], run: (ctx) => {
    if (!/^#[0-9a-f]{6}$/i.test(ctx.args.hex)) fail('Use a hex color like #b48efa');
    return set(ctx, (c) => { c.color = ctx.args.hex; }, `Color set to ${ctx.args.hex}`);
  } },
  footer: { desc: 'Default footer text', options: [opt('text:string!')], run: (ctx) => set(ctx, (c) => { c.footer = ctx.args.text.slice(0, 200); }, 'Footer updated') },
  name: { desc: 'Bot nickname and brand in this server', options: [opt('name:string!')], run: async (ctx) => {
    const name = ctx.args.name.slice(0, 32);
    await ctx.guild.members.me.setNickname(name);
    await set(ctx, (c) => { c.brand = name; }, `I'm now called ${name}`);
  } },
  view: { desc: 'Show settings', options: [], run: (ctx) => {
    const c = db.config(ctx.guild.id);
    return ctx.reply({ embeds: [embed(ctx.guild.id, 'Settings', `Prefix: \`${c.prefix}\`\nColor: ${c.color}\nModlog: ${c.modlog ? `<#${c.modlog}>` : 'off'}\nMute role: ${c.muterole ? `<@&${c.muterole}>` : 'none'}\nAutomod: ${c.automod.enabled ? 'on' : 'off'}`)] });
  } },
} });
