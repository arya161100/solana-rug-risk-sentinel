#!/usr/bin/env node
// MCP server (stdio, JSON-RPC 2.0, protocol 2024-11-05) exposing the
// rug-risk sentinel as tools other agents can call before trading on Solana:
//
//   check_token     { address }                          -> grounded verdict JSON
//   scan_new_pools  { limit?, min_liquidity_usd? }       -> scored new-pool brief
//
// Zero dependencies: newline-delimited JSON-RPC over stdin/stdout.
// stdout carries ONLY JSON-RPC frames; diagnostics go to stderr.
//
// Run: node mcp.mjs   (needs COINGECKO_API_KEY in env or ./.env)
import { createInterface } from "node:readline";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

// MCP clients launch servers from arbitrary working directories. Anchor cwd
// to this folder first so sentinel's loadEnv() finds ./.env (longtail
// root) regardless of where the client started us.
process.chdir(dirname(fileURLToPath(import.meta.url)));
const { checkToken, scanNewPools, brief } = await import("./sentinel.mjs");

const PROTOCOL_VERSION = "2024-11-05";

const TOOLS = [
  {
    name: "check_token",
    description:
      "Score rug risk for a Solana token mint address before trading. Returns a deterministic 0-100 score, verdict (looks-clean/caution/high-risk/avoid), and evidence-backed flags; every figure cites its source endpoint (Coingecko onchain tokenInfo/tokenPools/topHolders/poolTrades, Solana RPC getAccountInfo for mint/freeze authority). Data by Coingecko API.",
    inputSchema: {
      type: "object",
      properties: {
        address: {
          type: "string",
          description: "Solana token mint address (base58), e.g. DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263 (BONK)",
        },
      },
      required: ["address"],
    },
  },
  {
    name: "scan_new_pools",
    description:
      "Scan the newest Solana pools via the Coingecko onchain megafilter and score each base token for rug risk. Returns a compact brief: per-pool score, verdict, liquidity, dex, and triggered flag rules. Data by Coingecko API.",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          description: "Max pools to score (default 10, max 20)",
          minimum: 1,
          maximum: 20,
        },
        min_liquidity_usd: {
          type: "number",
          description: "Minimum pool liquidity in USD (default 1000)",
          minimum: 0,
        },
      },
    },
  },
];

async function callTool(name, args = {}) {
  if (name === "check_token") {
    const r = await checkToken(args.address);
    return { ...r, brief: brief(r.address, r) };
  }
  if (name === "scan_new_pools") {
    const scan = await scanNewPools({
      limit: args.limit ?? 10,
      minLiquidityUsd: args.min_liquidity_usd ?? 1000,
    });
    // Compact brief for agent consumption; full evidence stays in check_token.
    return {
      scanned_at: scan.scanned_at,
      min_liquidity_usd: scan.min_liquidity_usd,
      count: scan.count,
      pools: scan.results.map((r) =>
        r.error
          ? { address: r.address, dex: r.pool.dex, error: r.error }
          : {
              address: r.address,
              symbol: r.evidence.symbol,
              dex: r.pool.dex,
              pool_created_at: r.pool.pool_created_at,
              score: r.score,
              verdict: r.verdict,
              liquidity_usd: r.evidence.total_liquidity_usd,
              top10_holder_pct: r.evidence.top10_holder_pct,
              mint_authority: r.evidence.mint_authority,
              freeze_authority: r.evidence.freeze_authority,
              flags: r.flags.map((f) => `${f.rule} [${f.severity}] ${f.metric}=${f.value} (threshold ${f.threshold}, ${f.source})`),
              warnings: r.warnings,
            },
      ),
      attribution: scan.attribution,
    };
  }
  throw new Error(`Unknown tool: ${name}`);
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

async function handle(req) {
  const { id, method, params } = req;
  const isNotification = id === undefined || id === null;
  try {
    let result;
    switch (method) {
      case "initialize":
        result = {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: "ai-agent-sentinel", version: "0.1.0" },
        };
        break;
      case "ping":
        result = {};
        break;
      case "tools/list":
        result = { tools: TOOLS };
        break;
      case "tools/call": {
        try {
          const data = await callTool(params?.name, params?.arguments ?? {});
          result = { content: [{ type: "text", text: JSON.stringify(data, null, 2) }], isError: false };
        } catch (err) {
          result = { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
        }
        break;
      }
      default:
        if (isNotification) return; // e.g. notifications/initialized
        send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
        return;
    }
    if (!isNotification) send({ jsonrpc: "2.0", id, result });
  } catch (err) {
    if (!isNotification)
      send({ jsonrpc: "2.0", id, error: { code: -32603, message: err.message } });
  }
}

const rl = createInterface({ input: process.stdin, terminal: false });
// Serialize handling so responses stay in request order even when a tool
// call (network) is slower than the next request (e.g. ping).
let queue = Promise.resolve();
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  queue = queue.then(async () => {
    let req;
    try {
      req = JSON.parse(trimmed);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    await handle(req);
  });
});
rl.on("close", () => queue.then(() => process.exit(0)));

console.error("ai-agent-sentinel MCP server ready (stdio, protocol 2024-11-05)");
