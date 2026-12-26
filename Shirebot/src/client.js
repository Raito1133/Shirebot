const { Client, GatewayIntentBits: I, Partials, Events } = require('discord.js');
const db = require('./db');
const registry = require('./registry');
require('./load');
const automod = require('./automod');
const utility = require('./commands/utility');
const { greet } = require('./community/greet');
const giveaway = require('./community/giveaway');
const starboard = require('./community/starboard');
const roles = require('./community/roles');
const voice = require('./voice');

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
    for (const g of client.guilds.cache.values()) await utility.cacheInvites(g);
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
      if (!isCommand) await utility.afkCheck(m);
    }
    if (db.get('SELECT 1 FROM sticky WHERE channel=?', m.channelId)) automod.repost(m.channel);
  });
  on(Events.MessageUpdate, async (_old, m) => { if (m.guild && !m.partial && !m.author.bot && m.editedTimestamp) await automod.check(m); });

  on(Events.GuildMemberAdd, async (m) => { if (!m.user.bot) await utility.trackJoin(m); await greet(m, 'welcome'); });
  on(Events.GuildMemberRemove, async (m) => { utility.trackLeave(m); await greet(m, 'goodbye'); });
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
    await starboard.remove(m);
    db.run('DELETE FROM reaction_roles WHERE message=?', m.id);
  });
  return client;
}
module.exports = { createClient };
