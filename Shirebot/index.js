require('dotenv').config({ quiet: true });
const http = require('http');
const { createClient } = require('./src/client');
const dashboard = require('./src/dashboard');

if (!process.env.DISCORD_TOKEN) {
  console.error('DISCORD_TOKEN is missing. Copy .env.example to .env and fill it in.');
  process.exit(1);
}
const client = createClient();

process.on('unhandledRejection', (e) => console.error('Unhandled rejection:', e));

client.login(process.env.DISCORD_TOKEN);

// --- HTTP SERVER FOR KEEP-ALIVE ---
http.createServer((req, res) => {
  if (dashboard.handle(client, req, res)) return; // /dashboard pages
  res.write("Bot is alive!");
  res.end();
}).listen(process.env.PORT || 3000);
