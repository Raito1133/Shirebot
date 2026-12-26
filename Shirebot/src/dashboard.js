// Optional web dashboard with Discord OAuth2. Enabled when CLIENT_SECRET and DASHBOARD_URL are set.
const { randomBytes } = require('crypto');
const { PermissionFlagsBits: P } = require('discord.js');
const db = require('./db');

const sessions = new Map(), states = new Map();
const enabled = () => process.env.CLIENT_SECRET && process.env.DASHBOARD_URL && process.env.CLIENT_ID;
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const token = () => randomBytes(24).toString('hex');
const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')));

function page(res, body, status = 200) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'", 'cache-control': 'no-store' });
  res.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Bot dashboard</title><style>
body{font:15px system-ui;max-width:760px;margin:auto;padding:16px;background:#16131f;color:#eee}a{color:#b48efa}
fieldset{border:1px solid #3a3350;border-radius:10px;margin:14px 0}label{display:block;margin:8px 0}
input,select,textarea{width:100%;box-sizing:border-box;background:#221d30;color:#eee;border:1px solid #3a3350;border-radius:6px;padding:7px}
input[type=checkbox]{width:auto}button{background:#b48efa;border:0;border-radius:8px;padding:10px 18px}</style>${body}`);
}
const redirect = (res, to, extra = {}) => { res.writeHead(302, { location: to, ...extra }); res.end(); };
const base = () => process.env.DASHBOARD_URL.replace(/\/$/, '');

async function login(req, res, url) {
  if (url.pathname === '/dashboard/login') {
    const state = token();
    states.set(state, Date.now());
    const q = new URLSearchParams({ client_id: process.env.CLIENT_ID, response_type: 'code', scope: 'identify', redirect_uri: `${base()}/dashboard/callback`, state });
    return redirect(res, `https://discord.com/oauth2/authorize?${q}`, { 'set-cookie': `state=${state}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600` });
  }
  const state = url.searchParams.get('state');
  if (!states.delete(state) || cookies(req).state !== state) return page(res, 'Login expired. <a href="/dashboard/login">Try again</a>', 400);
  const tok = await fetch('https://discord.com/api/v10/oauth2/token', { method: 'POST', body: new URLSearchParams({
    client_id: process.env.CLIENT_ID, client_secret: process.env.CLIENT_SECRET, grant_type: 'authorization_code', code: url.searchParams.get('code'), redirect_uri: `${base()}/dashboard/callback` }) }).then((r) => r.json());
  const user = await fetch('https://discord.com/api/v10/users/@me', { headers: { authorization: `Bearer ${tok.access_token}` } }).then((r) => r.json());
  if (!user.id) return page(res, 'Discord login failed.', 401);
  const sid = token();
  sessions.set(sid, { user: user.id, csrf: token(), expires: Date.now() + 36e5 });
  const secure = base().startsWith('https') ? '; Secure' : '';
  redirect(res, '/dashboard', { 'set-cookie': `sid=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=3600${secure}` });
}

// [path, label, type]. This list is also the whitelist of what can be changed.
const FIELDS = {
  General: [['prefix', 'Prefix', 'word'], ['color', 'Embed color', 'color'], ['footer', 'Footer', 'text'], ['modlog', 'Mod log channel', 'channel'], ['muterole', 'Mute role', 'role']],
  Automod: [['automod.enabled', 'Enabled', 'bool'], ['automod.repeat', 'Repeat limit', 'int'], ['automod.rate', 'Messages per window', 'int'], ['automod.seconds', 'Window seconds', 'int'], ['automod.mentions', 'Mention limit', 'int'], ['automod.links', 'Link limit', 'int'], ['automod.words', 'Banned words, one per line', 'lines']],
  Welcome: [['welcome.enabled', 'Enabled', 'bool'], ['welcome.channel', 'Channel', 'channel'], ['welcome.message', 'Message', 'text'], ['welcome.embed', 'Embed name', 'text']],
  Goodbye: [['goodbye.enabled', 'Enabled', 'bool'], ['goodbye.channel', 'Channel', 'channel'], ['goodbye.message', 'Message', 'text'], ['goodbye.embed', 'Embed name', 'text']],
  Starboard: [['starboard.channel', 'Channel', 'channel'], ['starboard.emoji', 'Emoji', 'word'], ['starboard.threshold', 'Threshold', 'int']],
  Confessions: [['confession.enabled', 'Enabled', 'bool'], ['confession.channel', 'Channel', 'channel'], ['confession.cooldown', 'Cooldown seconds', 'int']],
  Voice: [['voice.enabled', '24/7 on', 'bool'], ['voice.channel', 'Voice channel', 'voice']],
};
const read = (o, path) => path.split('.').reduce((x, k) => x?.[k], o);
const write = (o, path, v) => { const k = path.split('.'); const last = k.pop(); k.reduce((x, p) => x[p], o)[last] = v; };

function choices(guild, type) {
  if (type === 'role') return [...guild.roles.cache.values()].filter((r) => r.id !== guild.id && !r.managed).map((r) => [r.id, r.name]);
  return [...guild.channels.cache.values()].filter((c) => (type === 'voice' ? c.isVoiceBased() : c.isTextBased() && !c.isThread() && !c.isVoiceBased())).map((c) => [c.id, c.name]);
}
function input(guild, config, [path, label, type]) {
  const v = read(config, path);
  if (type === 'bool') return `<label><input type="checkbox" name="${path}" ${v ? 'checked' : ''}> ${label}</label>`;
  if (['channel', 'role', 'voice'].includes(type)) return `<label>${label}<select name="${path}"><option value="">None</option>${choices(guild, type).map(([id, n]) => `<option value="${id}" ${id === v ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>`;
  if (type === 'lines') return `<label>${label}<textarea name="${path}" rows="4">${esc(v.join('\n'))}</textarea></label>`;
  return `<label>${label}<input name="${path}" ${type === 'int' ? 'type="number" min="0"' : ''} value="${esc(v)}"></label>`;
}

/** Validate a posted form; unknown keys are ignored. */
function apply(guild, config, form) {
  for (const [path, , type] of Object.values(FIELDS).flat()) {
    const raw = (form.get(path) || '').trim();
    let v = raw;
    if (type === 'bool') v = form.has(path);
    else if (type === 'int') { v = Number(raw); if (!Number.isInteger(v) || v < 0 || v > 86400) continue; }
    else if (['channel', 'role', 'voice'].includes(type)) v = choices(guild, type).some(([id]) => id === raw) ? raw : null;
    else if (type === 'lines') v = raw.split('\n').map((w) => w.trim().toLowerCase().slice(0, 100)).filter(Boolean).slice(0, 500);
    else if (type === 'color') { if (!/^#[0-9a-f]{6}$/i.test(raw)) continue; }
    else if (type === 'word') { if (!raw || raw.length > 40 || /\s/.test(raw)) continue; if (path === 'prefix' && raw.length > 10) continue; }
    else v = raw.slice(0, 200) || (path.endsWith('.embed') ? null : '');
    write(config, path, v);
  }
  config.automod.seconds = Math.min(Math.max(config.automod.seconds, 1), 60);
  config.starboard.threshold = Math.max(config.starboard.threshold, 1);
}

async function body(req) {
  let data = '';
  for await (const chunk of req) { data += chunk; if (data.length > 100_000) throw new Error('Too large'); }
  return new URLSearchParams(data);
}
const isAdmin = async (guild, id) => (await guild.members.fetch(id).catch(() => null))?.permissions.has(P.Administrator);

async function route(client, req, res) {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/dashboard/login' || url.pathname === '/dashboard/callback') return login(req, res, url);
  const session = sessions.get(cookies(req).sid);
  if (!session || session.expires < Date.now()) return page(res, '<h1>Bot dashboard</h1><a href="/dashboard/login">Log in with Discord</a>');
  const id = url.pathname.split('/')[2];
  if (!id) {
    const list = [];
    for (const g of client.guilds.cache.values()) if (await isAdmin(g, session.user)) list.push(`<li><a href="/dashboard/${g.id}">${esc(g.name)}</a></li>`);
    return page(res, `<h1>Your servers</h1><ul>${list.join('') || '<li>No servers where you are an administrator.</li>'}</ul>`);
  }
  const guild = client.guilds.cache.get(id);
  if (!guild || !(await isAdmin(guild, session.user))) return page(res, 'Not allowed.', 403);
  if (req.method === 'POST') {
    const form = await body(req);
    if (form.get('csrf') !== session.csrf) return page(res, 'Bad request.', 403);
    if (form.has('embed_name')) { // embed / panel designer
      const name = form.get('embed_name').toLowerCase();
      let data;
      try { data = JSON.parse(form.get('embed_json')); } catch { return page(res, 'That JSON is not valid. Go back and fix it.', 400); }
      if (!/^[\w-]{1,32}$/.test(name)) return page(res, 'Invalid embed name.', 400);
      const allowed = ['title', 'description', 'color', 'author', 'authoricon', 'footer', 'footericon', 'thumbnail', 'image', 'timestamp', 'fields'];
      const old = db.get('SELECT data FROM embeds WHERE guild=? AND name=?', id, name);
      // Role buttons and menus stay as set in Discord, where role permissions are checked.
      const merged = old ? JSON.parse(old.data) : {};
      for (const k of allowed) { delete merged[k]; if (data?.[k] !== undefined) merged[k] = data[k]; }
      try { require('./community/embeds').render(id, merged); } catch (e) { return page(res, `Invalid embed: ${esc(e.message)}`, 400); }
      db.run('INSERT OR REPLACE INTO embeds VALUES(?,?,?)', id, name, JSON.stringify(merged));
    } else db.update(id, (c) => apply(guild, c, form));
    return redirect(res, `/dashboard/${id}`);
  }
  const config = db.config(id);
  const csrf = `<input type="hidden" name="csrf" value="${session.csrf}">`;
  const sections = Object.entries(FIELDS).map(([title, fields]) => `<fieldset><legend>${title}</legend>${fields.map((f) => input(guild, config, f)).join('')}</fieldset>`).join('');
  const table = (title, rows) => `<h2>${title}</h2><ul>${rows.map((r) => `<li>${esc(r)}</li>`).join('') || '<li>None</li>'}</ul>`;
  const embeds = db.all('SELECT * FROM embeds WHERE guild=?', id).map((e) => `<details><summary>${esc(e.name)}</summary><pre>${esc(JSON.stringify(JSON.parse(e.data), null, 2))}</pre></details>`).join('');
  page(res, `<a href="/dashboard">← Servers</a><h1>${esc(guild.name)}</h1><form method="post">${csrf}${sections}<button>Save settings</button></form>
<h2>Embed designer</h2>${embeds}<form method="post">${csrf}<label>Name<input name="embed_name" required></label><label>Embed JSON<textarea name="embed_json" rows="8">{"title":"Hello","description":"Welcome {user}","color":"#b48efa"}</textarea></label><button>Save embed</button></form>
${table('Recent moderation', db.all('SELECT * FROM mod_records WHERE guild=? ORDER BY id DESC LIMIT 20', id).map((r) => `#${r.id} ${r.type} user ${r.user}: ${r.reason}`))}
${table('Open tickets', db.all("SELECT * FROM tickets WHERE guild=? AND status='open'", id).map((t) => `#${t.number} ${t.type} user ${t.user}`))}
${table('Running giveaways', db.all('SELECT * FROM giveaways WHERE guild=? AND ended=0', id).map((g) => `#${g.id} ${JSON.parse(g.data).prize}`))}`);
}

/** Returns true if the request was a dashboard request. */
function handle(client, req, res) {
  if (!enabled() || !/^\/dashboard(\/|\?|$)/.test(req.url)) return false;
  for (const [k, v] of states) if (Date.now() - v > 6e5) states.delete(k);
  route(client, req, res).catch((e) => { console.error('Dashboard:', e); if (!res.headersSent) page(res, 'Error.', 500); else res.end(); });
  return true;
}
module.exports = { handle, apply };
