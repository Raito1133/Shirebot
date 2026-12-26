// Silent presence: joins muted and deafened and never plays audio.
const { joinVoiceChannel, getVoiceConnection, entersState, VoiceConnectionStatus: S } = require('@discordjs/voice');
const { PermissionFlagsBits: P, ChannelType } = require('discord.js');
const db = require('./db');
const { fail, embed } = require('./util');
const { command, opt } = require('./registry');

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
  status: { desc: 'Connection status', options: [], run: (ctx) => {
    const s = db.config(ctx.guild.id).voice;
    return ctx.reply({ embeds: [embed(ctx.guild.id, 'Voice', `Channel: ${s.channel ? `<#${s.channel}>` : 'not set'}\n24/7: ${s.enabled ? 'on' : 'off'}\nState: ${getVoiceConnection(ctx.guild.id)?.state.status || 'disconnected'}`)] });
  } },
} });
module.exports = { join, watchdog };
