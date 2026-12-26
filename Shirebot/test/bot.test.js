process.env.DB_PATH = ':memory:';
const { test } = require('node:test');
const assert = require('node:assert');
const { PermissionsBitField } = require('discord.js');
const db = require('../src/db');
const registry = require('../src/registry');
require('../src/load');
const { createClient } = require('../src/client');

const G = '100000000000000001';
const member = (id, admin = true) => ({ id, permissions: new PermissionsBitField(admin ? 8n : 0n), roles: { cache: new Map() } });
function message(content, m = member('200000000000000001')) {
  const replies = [];
  return { content, replies, member: m, author: { id: m.id }, guild: { id: G, channels: { cache: new Map() } }, channel: { id: '3' },
    attachments: new Map(), client: {}, reply: async (p) => (replies.push(p), p) };
}

test('slash command definitions are valid and within Discord limits', () => {
  const json = registry.toJSON();
  assert.ok(json.length <= 100);
  assert.ok(json.some((c) => c.name === 'ban'));
  assert.ok(createClient());
});

test('settings persist and merge with defaults', () => {
  db.update(G, (c) => { c.prefix = 'sex'; });
  assert.equal(db.config(G).prefix, 'sex');
  assert.equal(db.config(G).automod.repeat, 3);
});

test('the "sex" prefix needs a space and ignores ordinary words', async () => {
  assert.equal(await registry.handlePrefix(message('sexy outfit'), 'sex'), false);
  assert.equal(await registry.handlePrefix(message('sex is a word'), 'sex'), false);
  const m = message('sex prefix view');
  assert.equal(await registry.handlePrefix(m, 'sex'), true);
  assert.match(m.replies[0].content, /sex/);
});

test('prefix arguments parse, including durations and reasons', async () => {
  const target = { id: '300000000000000001' };
  const guild = { members: { fetch: async () => target }, channels: { cache: new Map() } };
  const r = await registry.parsePrefix('timeout <@300000000000000001> 10m being   rude', guild);
  assert.equal(r.args.member, target);
  assert.equal(r.args.duration, '10m');
  assert.equal(r.args.reason, 'being   rude');
  const p = await registry.parsePrefix('poll "Best pet?" cat | dog', guild);
  assert.deepEqual([p.args.question, p.args.options], ['Best pet?', 'cat | dog']);
});

test('members without permission are refused', async () => {
  const m = message('!automod enable', member('200000000000000002', false));
  await registry.handlePrefix(m, '!');
  assert.match(m.replies[0].content, /You need/);
  assert.equal(db.config(G).automod.enabled, false);
});

test('automod detection', () => {
  const { detect } = require('../src/automod');
  const s = { ...db.config(G).automod, words: ['bad'] };
  const msg = (content) => ({ content, createdTimestamp: 10000 });
  assert.equal(detect(s, msg('so bad!'), []), 'banned word');
  assert.equal(detect(s, msg('badminton'), []), null);
  assert.equal(detect(s, msg('hi'), Array(3).fill({ text: 'hi', t: 10000 })), 'repeated messages');
});

test('giveaway draw never repeats a winner', () => {
  const { draw } = require('../src/community/giveaway');
  const w = draw([['a', 5], ['b', 1], ['c', 1]], 5);
  assert.equal(new Set(w).size, 3);
});

test('status and streaming activity payloads', () => {
  const { presenceData } = require('../src/commands/utility');
  const p = presenceData({ status: 'idle', activity: { type: 'streaming', text: 'x', url: 'https://twitch.tv/x' } });
  assert.equal(p.status, 'idle');
  assert.equal(p.activities[0].type, 1);
});

test('embed templates render with variables', () => {
  const { render } = require('../src/community/embeds');
  const v = render(G, { title: 'Hi {username}', description: '{server}: {membercount}' }, { username: 'a', server: 's', membercount: 3 });
  assert.equal(v.embeds[0].data.title, 'Hi a');
  assert.equal(v.embeds[0].data.description, 's: 3');
});

test('links and multi-word text survive prefix parsing', async () => {
  const guild = { channels: { cache: new Map() } };
  assert.equal((await registry.parsePrefix('say hello world https://x.com/a', guild)).args.message, 'hello world https://x.com/a');
  assert.equal((await registry.parsePrefix('status activity playing with fire', guild)).args.text, 'with fire');
  assert.equal((await registry.parsePrefix('giveaway start 1h 2 Nitro classic', guild)).args.prize, 'Nitro classic');
  const s = await registry.parsePrefix('status activity streaming Live url:https://twitch.tv/x', guild);
  assert.equal(s.args.url, 'https://twitch.tv/x');
});

test('invite statistics queries run', async () => {
  const utility = require('../src/commands/utility');
  utility.trackLeave({ id: '1', guild: { id: G } });
  for (const content of ['!invite stats', '!invite leaderboard']) {
    const m = message(content, member(content.length > 15 ? '200000000000000008' : '200000000000000009'));
    m.author.username = 'u';
    await registry.handlePrefix(m, '!');
    assert.ok(m.replies[0].embeds, content);
  }
});
