const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const file = process.env.DB_PATH || './data/bot.db';
if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
const db = new DatabaseSync(file);

db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS guild_config(guild TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS global(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS mod_records(id INTEGER PRIMARY KEY, guild TEXT, user TEXT, moderator TEXT, type TEXT, reason TEXT, at INTEGER, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS sticky(channel TEXT PRIMARY KEY, guild TEXT, content TEXT, last_id TEXT);
CREATE TABLE IF NOT EXISTS locks(channel TEXT, guild TEXT, kind TEXT, prev TEXT, PRIMARY KEY(channel, kind));
CREATE TABLE IF NOT EXISTS backups(id INTEGER PRIMARY KEY, guild TEXT, channel TEXT, data TEXT, at INTEGER);
CREATE TABLE IF NOT EXISTS embeds(guild TEXT, name TEXT, data TEXT, PRIMARY KEY(guild, name));
CREATE TABLE IF NOT EXISTS tickets(id INTEGER PRIMARY KEY, guild TEXT, channel TEXT, user TEXT, type TEXT, number INTEGER, claimed TEXT, status TEXT);
CREATE TABLE IF NOT EXISTS reaction_roles(guild TEXT, channel TEXT, message TEXT, emoji TEXT, role TEXT, removable INTEGER, PRIMARY KEY(message, emoji));
CREATE TABLE IF NOT EXISTS giveaways(id INTEGER PRIMARY KEY, guild TEXT, channel TEXT, message TEXT, data TEXT, ends INTEGER, ended INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS entries(giveaway INTEGER, user TEXT, PRIMARY KEY(giveaway, user));
CREATE TABLE IF NOT EXISTS starboard(message TEXT PRIMARY KEY, guild TEXT, star_message TEXT);
CREATE TABLE IF NOT EXISTS confessions(id INTEGER PRIMARY KEY, guild TEXT, user TEXT, content TEXT, status TEXT, at INTEGER);
CREATE TABLE IF NOT EXISTS invite_joins(guild TEXT, member TEXT, inviter TEXT, code TEXT, fake INTEGER, gone INTEGER DEFAULT 0, at INTEGER, PRIMARY KEY(guild, member));
CREATE TABLE IF NOT EXISTS afk(guild TEXT, user TEXT, reason TEXT, at INTEGER, PRIMARY KEY(guild, user));
CREATE TABLE IF NOT EXISTS polls(message TEXT PRIMARY KEY, guild TEXT, author TEXT, question TEXT, options TEXT, ended INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS votes(message TEXT, user TEXT, choice INTEGER, PRIMARY KEY(message, user));
`);

const run = (sql, ...p) => db.prepare(sql).run(...p);
const get = (sql, ...p) => db.prepare(sql).get(...p);
const all = (sql, ...p) => db.prepare(sql).all(...p);

const defaults = () => ({
  prefix: '!', color: '#b48efa', footer: '', brand: '', modlog: null, muterole: null,
  automod: { enabled: false, repeat: 3, rate: 6, seconds: 5, mentions: 5, links: 0, words: [], action: 'warn', timeoutMinutes: 5, exemptRoles: [] },
  welcome: { enabled: false, channel: null, message: 'Welcome {user} to **{server}**! You are member #{membercount}.', embed: null, image: null },
  goodbye: { enabled: false, channel: null, message: '**{username}** left {server}.', embed: null, image: null },
  stickyChannel: null,
  ticket: { staff: [], category: null, log: null, types: [], counter: 0 },
  selfrole: { roles: [], limit: 0 },
  selfreact: { role: null, emojis: [], channels: [] },
  starboard: { channel: null, emoji: '⭐', threshold: 3, ignored: [] },
  confession: { enabled: false, channel: null, review: false, reviewChannel: null, cooldown: 60, blocked: [] },
  voice: { channel: null, enabled: false },
});

function config(guild) {
  const row = get('SELECT data FROM guild_config WHERE guild=?', guild);
  const base = defaults();
  if (!row) return base;
  const saved = JSON.parse(row.data);
  for (const [k, v] of Object.entries(saved)) {
    base[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...base[k], ...v } : v;
  }
  return base;
}
function save(guild, data) {
  run('INSERT INTO guild_config VALUES(?,?) ON CONFLICT(guild) DO UPDATE SET data=excluded.data', guild, JSON.stringify(data));
}
/** Read-modify-write in one synchronous step. */
function update(guild, fn) { const c = config(guild); fn(c); save(guild, c); return c; }
const getGlobal = (k) => { const r = get('SELECT value FROM global WHERE key=?', k); return r ? JSON.parse(r.value) : null; };
const setGlobal = (k, v) => run('INSERT INTO global VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, JSON.stringify(v));

module.exports = { db, run, get, all, config, save, update, getGlobal, setGlobal };
