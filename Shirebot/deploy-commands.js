require('dotenv').config({ quiet: true });
const { REST, Routes } = require('discord.js');
const registry = require('./src/registry');
require('./src/load');

const { DISCORD_TOKEN, CLIENT_ID, GUILD_ID } = process.env;
if (!DISCORD_TOKEN || !CLIENT_ID) throw new Error('Set DISCORD_TOKEN and CLIENT_ID in .env');
const body = registry.toJSON();
const route = GUILD_ID ? Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID) : Routes.applicationCommands(CLIENT_ID);
new REST().setToken(DISCORD_TOKEN).put(route, { body })
  .then(() => console.log(`Registered ${body.length} commands ${GUILD_ID ? 'in the test server' : 'globally'}.`))
  .catch((e) => { console.error(e); process.exit(1); });
