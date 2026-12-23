const test = require('node:test');
const assert = require('node:assert');
require('./helpers');
const { createApp } = require('../src/app');
const ds = require('../src/datasource');
const ratings = require('../src/ratings');
const { TOOLS } = require('../src/scrappy');
const { slim } = require('../src/sitetools');

const BASE = { NODE_ENV: 'production', ADMIN_PASSWORD: 'a-real-password', SESSION_SECRET: 'x'.repeat(40) };

async function start(env) {
  const app = createApp({ env: { ...BASE, ...env }, logger: { warn() {} } });
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

const rpc = (url, body, headers = {}) => fetch(`${url}/mcp`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
  body: JSON.stringify(body),
});

test('the MCP server is off by default', async () => {
  const app = await start({});
  try {
    const res = await rpc(app.url, { jsonrpc: '2.0', id: 1, method: 'ping' });
    assert.strictEqual(res.status, 404);
  } finally { await app.close(); }
});

test('MCP: initialize, list tools, call a tool', async () => {
  const original = ds.getTeams;
  ds.getTeams = async () => [{ id: '259', name: 'Virginia Tech Hokies', abbreviation: 'VT' }];
  const app = await start({ MCP_ENABLED: 'true' });
  try {
    const init = await (await rpc(app.url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } })).json();
    assert.strictEqual(init.result.protocolVersion, '2025-06-18');
    assert.ok(init.result.capabilities.tools);
    assert.strictEqual(init.result.serverInfo.name, 'stat-scraps');

    const note = await rpc(app.url, { jsonrpc: '2.0', method: 'notifications/initialized' });
    assert.strictEqual(note.status, 202);

    const list = await (await rpc(app.url, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
    const names = list.result.tools.map((t) => t.name);
    assert.deepStrictEqual(names, TOOLS.map((t) => t.name));
    assert.ok(names.includes('get_ratings') && names.includes('get_recruiting'));
    assert.ok(!names.includes('web_search'));
    assert.ok(list.result.tools.every((t) => t.inputSchema && t.inputSchema.type === 'object' && t.annotations.readOnlyHint));

    const call = await (await rpc(app.url, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'find_team', arguments: { query: 'hokies' } } })).json();
    assert.strictEqual(call.result.isError, false);
    assert.match(call.result.content[0].text, /Virginia Tech Hokies/);

    const unknown = await (await rpc(app.url, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'drop_tables' } })).json();
    assert.strictEqual(unknown.error.code, -32602);
    const nomethod = await (await rpc(app.url, { jsonrpc: '2.0', id: 5, method: 'resources/list' })).json();
    assert.strictEqual(nomethod.error.code, -32601);

    assert.strictEqual((await fetch(`${app.url}/mcp`)).status, 405);
    assert.strictEqual((await rpc(app.url, { jsonrpc: '2.0', id: 6, method: 'ping' }, { 'MCP-Protocol-Version': '1999-01-01' })).status, 400);
  } finally {
    ds.getTeams = original;
    await app.close();
  }
});

test('MCP: an API key is required when set, and other sites are refused', async () => {
  const app = await start({ MCP_API_KEY: 'sekrit' });
  try {
    const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
    assert.strictEqual((await rpc(app.url, ping)).status, 401);
    assert.strictEqual((await rpc(app.url, ping, { Authorization: 'Bearer nope' })).status, 401);
    assert.strictEqual((await rpc(app.url, ping, { Authorization: 'Bearer sekrit' })).status, 200);
    assert.strictEqual((await fetch(`${app.url}/mcp?key=sekrit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ping) })).status, 200);
    assert.strictEqual((await rpc(app.url, ping, { Authorization: 'Bearer sekrit', Origin: 'https://evil.example' })).status, 403);
  } finally { await app.close(); }
});

test('get_ratings keeps the model numbers and drops betting edges and logos', async () => {
  const original = ratings.getRatings;
  ratings.getRatings = async () => ({
    available: true, season: 2026, gamesRated: 700, sims: 10000, titleLabel: 'Win conference',
    teams: [
      { id: '259', name: 'Virginia Tech Hokies', abbreviation: 'VT', logo: 'x.png', rating: 12.5, rank: 20, lastGame: {}, nextGame: {} },
      { id: '258', name: 'Virginia Cavaliers', abbreviation: 'UVA', logo: 'y.png', rating: 3, rank: 60 },
    ],
    upcoming: [{ id: 'g1', home: { id: '259', name: 'VT', logo: 'x' }, away: { id: '258', name: 'UVA' }, homeWinPct: 80, modelSpread: -9.5, edge: 3, lean: 'home' }],
  });
  try {
    const { runTool } = require('../src/scrappy');
    const out = JSON.parse((await runTool('get_ratings', { team: 'Hokies' })).content);
    assert.deepStrictEqual(out.teams.map((t) => t.id), ['259']);
    assert.strictEqual(out.teams[0].logo, undefined);
    assert.strictEqual(out.upcoming[0].homeWinPct, 80);
    assert.strictEqual(out.upcoming[0].edge, undefined);
    assert.strictEqual(out.upcoming[0].lean, undefined);
  } finally { ratings.getRatings = original; }
});

test('recruiting tools say what is missing without a CFBD key', async () => {
  const { runTool } = require('../src/scrappy');
  const saved = process.env.CFBD_API_KEY;
  delete process.env.CFBD_API_KEY;
  try {
    const out = JSON.parse((await runTool('get_recruiting', { team: 'Virginia Tech' })).content);
    assert.match(out.error, /CFBD_API_KEY/);
  } finally { if (saved !== undefined) process.env.CFBD_API_KEY = saved; }
});

test('slim drops page-only keys and shortens long lists', () => {
  const out = slim({ a: 1, logo: 'x', links: [], color: 'fff', list: Array.from({ length: 100 }, (_, i) => ({ i, href: 'h' })) }, { maxArray: 5 });
  assert.deepStrictEqual(out, { a: 1, list: [{ i: 0 }, { i: 1 }, { i: 2 }, { i: 3 }, { i: 4 }] });
});

test('/llms.txt describes the API, and the MCP server only when it is on', async () => {
  const off = await start({});
  const on = await start({ MCP_ENABLED: 'true', PUBLIC_URL: 'https://scores.example' });
  try {
    const a = await (await fetch(`${off.url}/llms.txt`)).text();
    assert.match(a, /^# Stat Scraps/);
    assert.match(a, /\/api\/scoreboard/);
    assert.ok(!a.includes('/mcp'));
    const b = await (await fetch(`${on.url}/llms.txt`)).text();
    assert.match(b, /https:\/\/scores\.example\/mcp/);
  } finally { await off.close(); await on.close(); }
});
