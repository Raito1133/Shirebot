const fs = require('fs');
const path = require('path');
const { EmbedBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, PermissionFlagsBits: P, MessageFlags } = require('discord.js');
const db = require('../db');
const { fail, embed, row, button, assertCanGrant, assertSafeRole } = require('../util');
const { command, component, opt } = require('../registry');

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

const fill = (text, vars) => String(text).replace(/\{(user|username|server|membercount)\}/g, (all, k) => vars[k] ?? all);

/** Turn a stored template into { embeds, files }. */
function render(guildId, d, vars = {}) {
  const e = embed(guildId);
  const files = [];
  const img = (v) => {
    if (!v) return null;
    if (!v.startsWith('asset:')) return fill(v, vars);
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
  return r ? JSON.parse(r.data) : fail(`No embed named \`${name}\`. Create it with \`/embed create\`.`);
}
const store = (guildId, name, d) => db.run('INSERT OR REPLACE INTO embeds VALUES(?,?,?)', guildId, name.toLowerCase(), JSON.stringify(d));

async function edit(ctx, fn) {
  const d = load(ctx.guild.id, ctx.args.name);
  await fn(d);
  const view = render(ctx.guild.id, d);
  view.components = components(d);
  await ctx.reply({ content: '✅ Saved. Preview:', ...view }); // Discord rejects invalid data here, before we store it
  store(ctx.guild.id, ctx.args.name, d);
}

const PROPS = ['title', 'description', 'color', 'author', 'authoricon', 'footer', 'footericon', 'thumbnail', 'image', 'timestamp'];
const NAME = opt('name:string!', 'Embed name');

command({ name: 'embed', desc: 'Design and publish embeds', perm: P.ManageGuild, subs: {
  create: { desc: 'New embed', options: [NAME], run: async (ctx) => {
    const name = ctx.args.name.toLowerCase();
    if (!/^[\w-]{1,32}$/.test(name)) fail('Names use letters, numbers, - and _ (max 32).');
    if (db.get('SELECT 1 FROM embeds WHERE guild=? AND name=?', ctx.guild.id, name)) fail('That name exists.');
    store(ctx.guild.id, name, {});
    await ctx.reply(`Created \`${name}\`. Now use \`/embed set\`.`);
  } },
  set: { desc: 'Set a property (value "none" clears it)', options: [NAME, opt('property:string!', 'Property', { choices: PROPS }), opt('value:string', 'Text, hex color or image URL'), opt('attachment:attachment', 'Upload an image instead')], run: (ctx) => edit(ctx, async (d) => {
    const { property: p, attachment } = ctx.args;
    let v = ctx.args.value;
    const picture = ['authoricon', 'footericon', 'thumbnail', 'image'].includes(p);
    if (attachment) { if (!picture) fail('Attachments only work for image properties.'); v = await saveImage(attachment); }
    else if (!v) fail('Give a value or an attachment.');
    else if (v === 'none') return void delete d[p];
    else if (picture && !isUrl(v)) fail('Give an http(s) image URL.');
    else if (p === 'color' && !/^#[0-9a-f]{6}$/i.test(v)) fail('Color looks like #ff99cc.');
    d[p] = v;
  }) },
  field: { desc: 'Add a field, or clear all fields', options: [NAME, opt('title:string', 'Field title'), opt('text:string', 'Field text'), opt('inline:bool'), opt('clear:bool')], run: (ctx) => edit(ctx, (d) => {
    if (ctx.args.clear) return void delete d.fields;
    if (!ctx.args.title || !ctx.args.text) fail('Give a title and text.');
    d.fields = [...(d.fields || []), { name: ctx.args.title, value: ctx.args.text, inline: ctx.args.inline }];
    if (d.fields.length > 25) fail('Max 25 fields.');
  }) },
  button: { desc: 'Add a role or link button, or clear them', options: [NAME, opt('label:string', 'Button text'), opt('role:role', 'Role to toggle'), opt('url:string', 'Or a link'), opt('style:string', 'Color', { choices: ['Primary', 'Secondary', 'Success', 'Danger'] }), opt('emoji:string'), opt('clear:bool')], run: (ctx) => edit(ctx, (d) => {
    const a = ctx.args;
    if (a.clear) return void delete d.buttons;
    if (!a.label || (!a.role === !a.url)) fail('Give a label and either a role or a url.');
    if (a.role) { assertCanGrant(ctx.member, a.role); if (d.buttons?.some((b) => b.role === a.role.id)) fail('That role already has a button.'); }
    else if (!isUrl(a.url)) fail('That link is not valid.');
    d.buttons = [...(d.buttons || []), { label: a.label.slice(0, 80), role: a.role?.id, url: a.url, style: a.style, emoji: a.emoji }];
    if (d.buttons.length > 20) fail('Max 20 buttons.');
  }) },
  dropdown: { desc: 'Add a role to the dropdown, or clear it', options: [NAME, opt('role:role'), opt('label:string'), opt('clear:bool')], run: (ctx) => edit(ctx, (d) => {
    if (ctx.args.clear) return void delete d.menu;
    const { role } = ctx.args;
    if (!role) fail('Pick a role.');
    assertCanGrant(ctx.member, role);
    d.menu = [...(d.menu || []).filter((o) => o.role !== role.id), { role: role.id, label: (ctx.args.label || role.name).slice(0, 100) }];
    if (d.menu.length > 25) fail('Max 25 options.');
  }) },
  preview: { desc: 'Preview privately', options: [NAME], run: (ctx) => edit(ctx, () => {}) },
  send: { desc: 'Publish to a channel', options: [NAME, opt('channel:channel!')], run: async (ctx) => {
    const { channel } = ctx.args;
    if (!channel.isTextBased() || !channel.permissionsFor(ctx.member).has(P.SendMessages)) fail("You can't post there.");
    const d = load(ctx.guild.id, ctx.args.name);
    const msg = await channel.send({ ...render(ctx.guild.id, d), components: components(d) });
    await ctx.reply(`Published: ${msg.url}`);
  } },
  list: { desc: 'Saved embeds', options: [], run: (ctx) => ctx.reply(db.all('SELECT name FROM embeds WHERE guild=?', ctx.guild.id).map((r) => `\`${r.name}\``).join(', ') || 'None yet.') },
  delete: { desc: 'Delete an embed', options: [NAME], run: async (ctx) => {
    load(ctx.guild.id, ctx.args.name);
    db.run('DELETE FROM embeds WHERE guild=? AND name=?', ctx.guild.id, ctx.args.name.toLowerCase());
    await ctx.reply('Deleted.');
  } },
} });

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

module.exports = { render, components, load, store, saveImage, fill, isUrl };
