const { PermissionFlagsBits: P } = require('discord.js');
const db = require('../db');
const { fail } = require('../util');
const { command, opt } = require('../registry');
const { render, load, saveImage, isUrl, fill } = require('./embeds');

function build(member, kind) {
  const g = member.guild;
  const s = db.config(g.id)[kind];
  const vars = { user: `<@${member.id}>`, username: member.user.username, server: g.name, membercount: g.memberCount };
  const template = s.embed ? load(g.id, s.embed) : { title: kind === 'welcome' ? 'Welcome ✨' : 'Goodbye 👋', description: s.message };
  const data = { ...template };
  data.description ??= s.message;
  data.thumbnail ??= member.displayAvatarURL({ size: 512 });
  data.author ??= g.name;
  data.authoricon ??= g.iconURL() ?? undefined;
  if (s.image) data.image = s.image;
  // Mentions inside embeds don't ping, so ping in the content for welcomes.
  return { ...render(g.id, data, vars), content: kind === 'welcome' ? fill('{user}', vars) : undefined, allowedMentions: { users: [member.id] } };
}

async function greet(member, kind) {
  const s = db.config(member.guild.id)[kind];
  if (!s.enabled || !s.channel) return;
  const ch = member.guild.channels.cache.get(s.channel);
  if (ch) await ch.send(build(member, kind)).catch((e) => console.error(`${kind}:`, e.message));
}

for (const kind of ['welcome', 'goodbye']) {
  command({ name: kind, desc: `${kind} messages`, perm: P.ManageGuild, subs: {
    setup: { desc: 'Configure', options: [opt('channel:channel'), opt('enabled:bool'), opt('message:string', '{user} {username} {server} {membercount}'), opt('embed:string', 'Saved embed name, or none'), opt('image:attachment', 'Banner or background'), opt('image_url:string', 'Or an image URL, or none')], run: async (ctx) => {
      const a = ctx.args, patch = {};
      if (a.channel) { if (!a.channel.isTextBased()) fail('Pick a text channel.'); patch.channel = a.channel.id; patch.enabled = true; }
      if (a.enabled !== undefined) patch.enabled = a.enabled;
      if (a.message) patch.message = a.message.slice(0, 1000);
      if (a.embed) { if (a.embed !== 'none') load(ctx.guild.id, a.embed); patch.embed = a.embed === 'none' ? null : a.embed; }
      if (a.image) patch.image = await saveImage(a.image);
      else if (a.image_url) { if (a.image_url !== 'none' && !isUrl(a.image_url)) fail('Bad URL.'); patch.image = a.image_url === 'none' ? null : a.image_url; }
      db.update(ctx.guild.id, (c) => Object.assign(c[kind], patch));
      await ctx.reply(`✅ ${kind} settings saved. Try \`/${kind} test\`.`);
    } },
    test: { desc: 'Preview using you', options: [], run: (ctx) => ctx.reply(build(ctx.member, kind)) },
  } });
}
module.exports = { greet };
