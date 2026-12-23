// An MCP server, so AI assistants (Claude, ChatGPT, Home Assistant's voice
// assistant, Claude Code...) can read Stat Scraps' scores, stats, rankings,
// ratings, recruiting and news the same way Scrappy does. It serves
// Scrappy's tools (src/scrappy.js and src/sitetools.js), all read-only.
//
//   POST /mcp   JSON-RPC 2.0, the Streamable HTTP transport, stateless:
//               every request is answered with one JSON response.
//   GET  /mcp   405 (no server-sent stream; nothing is pushed).
//
// Off unless MCP_ENABLED=true or MCP_API_KEY is set. With MCP_API_KEY, each
// request must carry it as "Authorization: Bearer <key>" or ?key=<key> (for
// apps that only take a URL). Rate limited per IP (MCP_RATE_PER_MINUTE).
//
// Spec: https://modelcontextprotocol.io/specification/2025-11-25

const crypto = require('crypto');
const express = require('express');
const { rateLimit } = require('./security');
const scrappy = require('./scrappy');
const { version } = require('../package.json');

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const LATEST = PROTOCOL_VERSIONS[0];

const INSTRUCTIONS = `Stat Scraps is a sports site: live scores, schedules, rankings, standings, stats, news and its own ratings model for college football (its specialty) and ${Object.keys(require('./sports').SPORTS).length - 1} other leagues. `
  + 'Call find_team first when a team is named, then pass its id to the other tools. Data is live from ESPN and CollegeFootballData.com; times are UTC ISO dates. '
  + "get_ratings and get_postseason projections are Stat Scraps' own model, not official.";

function sameKey(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

function mcpEnabled(env = process.env) {
  return String(env.MCP_ENABLED || '').toLowerCase() === 'true' || !!env.MCP_API_KEY;
}

function toolList() {
  return scrappy.TOOLS.map((t) => ({
    name: t.name,
    title: t.name.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()),
    description: t.description,
    inputSchema: t.input_schema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }));
}

const result = (id, value) => ({ jsonrpc: '2.0', id, result: value });
const failure = (id, code, message) => ({ jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message } });

async function handleMessage(msg, { runTool = scrappy.runTool } = {}) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return failure(msg && msg.id, -32600, 'Invalid request');
  }
  const { id, method } = msg;
  const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
  // A notification (no id) gets no answer.
  if (id === undefined || id === null) return null;

  switch (method) {
    case 'initialize': {
      const asked = params.protocolVersion;
      return result(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : LATEST,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'stat-scraps', title: 'Stat Scraps', version },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return result(id, {});
    case 'tools/list':
      return result(id, { tools: toolList() });
    case 'tools/call': {
      const name = typeof params.name === 'string' ? params.name : '';
      if (!scrappy.TOOLS.some((t) => t.name === name)) return failure(id, -32602, `Unknown tool: ${name}`);
      const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {};
      const r = await runTool(name, args);
      return result(id, { content: [{ type: 'text', text: r.content }], isError: !!r.isError });
    }
    default:
      return failure(id, -32601, `Method not found: ${method}`);
  }
}

// DNS rebinding guard from the spec: a browser page on another site must
// not be able to call this server. Requests without an Origin (every
// non-browser client) are fine.
function originAllowed(req, env) {
  const origin = req.get('origin');
  if (!origin) return true;
  let host;
  try { host = new URL(origin).host; } catch { return false; }
  if (host === req.get('host')) return true;
  if (env.PUBLIC_URL) {
    try { if (host === new URL(env.PUBLIC_URL).host) return true; } catch { /* ignore */ }
  }
  return String(env.MCP_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean).includes(origin);
}

function createMcpRouter({ env = process.env, runTool, logger = console } = {}) {
  const router = express.Router();
  const enabled = mcpEnabled(env);
  const key = env.MCP_API_KEY || '';
  const limit = rateLimit({ windowMs: 60 * 1000, max: Number(env.MCP_RATE_PER_MINUTE) || 60 });

  function guard(req, res, next) {
    res.set('Cache-Control', 'no-store');
    if (!enabled) return res.status(404).json(failure(null, -32000, 'The MCP server is off. Set MCP_ENABLED=true or MCP_API_KEY to turn it on.'));
    if (!originAllowed(req, env)) return res.status(403).json(failure(null, -32000, 'Origin not allowed'));
    if (key) {
      const auth = req.get('authorization') || '';
      const given = auth.startsWith('Bearer ') ? auth.slice(7).trim() : (typeof req.query.key === 'string' ? req.query.key : '');
      if (!given || !sameKey(given, key)) {
        res.set('WWW-Authenticate', 'Bearer realm="stat-scraps"');
        return res.status(401).json(failure(null, -32001, 'Missing or wrong API key'));
      }
    }
    return next();
  }

  router.post('/', guard, limit, async (req, res) => {
    const version = req.get('mcp-protocol-version');
    if (version && !PROTOCOL_VERSIONS.includes(version)) {
      return res.status(400).json(failure(null, -32600, `Unsupported MCP-Protocol-Version: ${version}`));
    }
    const body = req.body;
    if (Array.isArray(body)) return res.status(400).json(failure(null, -32600, 'Batches are not supported'));
    try {
      const answer = await handleMessage(body, { runTool });
      if (answer === null) return res.status(202).end();
      return res.json(answer);
    } catch (err) {
      logger.warn(`[mcp] ${err.message}`);
      return res.status(500).json(failure(body && body.id, -32603, 'Internal error'));
    }
  });
  router.get('/', guard, (req, res) => res.status(405).set('Allow', 'POST').json(failure(null, -32000, 'Use POST')));
  router.delete('/', guard, (req, res) => res.status(405).set('Allow', 'POST').end());

  return router;
}

module.exports = { createMcpRouter, handleMessage, toolList, mcpEnabled, PROTOCOL_VERSIONS };
