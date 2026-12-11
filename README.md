# Rug-Risk Sentinel Agent (Long Tail — AI Agents)

An autonomous agent that guards Solana trades. It scans the newest Solana
pools, scores each token's rug risk with a deterministic, explainable engine,
and writes grounded briefs where **every figure cites the endpoint it came
from** — no hallucinated numbers. The same checks are exposed as an **MCP
server**, so other agents can call `check_token` before they trade and
`scan_new_pools` to see what just launched and how risky it looks.

Score: 100 = clean, 0 = avoid. Verdicts: `looks-clean` (≥80), `caution`
(≥55), `high-risk` (≥30), `avoid` (<30). Every flag carries
`{ rule, severity, metric, value, threshold, source }`.

Data by Coingecko API.

## Setup

Requirements: Node.js ≥ 18. Zero npm dependencies.

```bash
# 1. Add your Coingecko Analyst-plan key (megafilter is Analyst-exclusive).
#    Either export it, or put it in ./.env (repo root) — see .env.example.
cp .env.example ./.env   # then edit ./.env and fill in the key
#    …or: export COINGECKO_API_KEY=<your key> COINGECKO_PLAN=analyst

# 2. Offline demo (synthetic fixtures, no key needed):
node sentinel.mjs --fixture

# 3. Live scan of the 10 newest Solana pools (min liquidity $1,000):
node sentinel.mjs
node sentinel.mjs --scan --limit 5 --min-liquidity 5000

# 4. Single-token verdict (brief + JSON):
node sentinel.mjs --check DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263   # BONK
```

Never commit a real key: `.env` is gitignored, `.env.example` contains only
a placeholder.

## MCP server

`mcp.mjs` is a dependency-free MCP server over stdio (JSON-RPC 2.0,
protocol `2024-11-05`): `initialize`, `tools/list`, `tools/call`, `ping`.

| Tool | Arguments | Returns |
| --- | --- | --- |
| `check_token` | `{ address }` — Solana mint (base58) | Verdict JSON: score, verdict, evidence-backed flags, evidence, warnings, brief, attribution |
| `scan_new_pools` | `{ limit? = 10 (max 20), min_liquidity_usd? = 1000 }` | Compact scored brief of the newest pools: symbol, dex, score, verdict, liquidity, top-10 holder %, authorities, flag rules |

Example MCP client configuration (Claude Desktop / Cursor style):

```json
{
  "mcpServers": {
    "ai-agent-sentinel": {
      "command": "node",
      "args": ["/absolute/path/to/solana-rug-risk-sentinel/mcp.mjs"],
      "env": {
        "COINGECKO_API_KEY": "<your Analyst key>",
        "COINGECKO_PLAN": "analyst"
      }
    }
  }
}
```

If `./.env` exists, the `env` block can be omitted — the server anchors
its working directory to this folder so the key is found regardless of where
the MCP client launches it.

Quick manual test:

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"0"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"check_token","arguments":{"address":"DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"}}}' \
  '{"jsonrpc":"2.0","id":4,"method":"ping"}' \
  | node mcp.mjs
```

## How Coingecko API is used

All market data comes from the Coingecko **onchain** API (Analyst plan,
`pro-api.coingecko.com`, `x-cg-pro-api-key` header), via the shared client in
`./packages/core/src/coingecko.mjs`:

- **New-pool discovery** — `GET /onchain/pools/megafilter?networks=solana&min_liquidity_usd=…&sort=pool_created_at_desc`
  (Analyst-exclusive). Base-token ids arrive as `solana_<mint>`; the dex id
  comes from `relationships.dex.data.id`.
- **Token info** — `GET /onchain/networks/solana/tokens/{address}`: symbol,
  price, market cap/FDV.
- **Token pools** — `GET /onchain/networks/solana/tokens/{address}/pools`:
  liquidity (reserve USD), pool age, 24h price change, dex.
- **Top holders** — `GET /onchain/networks/solana/tokens/{address}/top_holders`:
  holder-concentration rule (top-10 %).
- **Pool trades** — `GET /onchain/networks/solana/pools/{pool}/trades`:
  sell-pressure rule on the deepest pool.

Risk rules (deterministic, in `./packages/core/src/risk.mjs`): live
mint/freeze authority, holder concentration, thin liquidity, liquidity/mcap
ratio, brand-new/young pool, sell pressure, extreme 24h move. Each flag
names its source endpoint, and briefs/JSON repeat that citation per figure.

Robustness notes: scans are bounded (default 10 pools, max 20) with small
concurrency; every request has a timeout, required calls retry once, and
per-token failures degrade to `{ address, error }` entries or `warnings`
(data gaps) instead of aborting the scan. The onchain API can be slow
(10–25 s/call observed), so a live scan takes a minute or more — progress is
logged to stderr, briefs stream to stdout as tokens finish.

Known limitation: total liquidity sums the pools returned by the token-pools
endpoint (first page), so very widely-listed tokens can understate depth;
the figure is always labeled with its source.

Data by Coingecko API.

## How Solana is used

- The agent is Solana-native: it discovers and scores **Solana** pools and
  tokens (pump.fun, Raydium, Orca, Meteora, …) and is meant to sit in front
  of Solana trades — an agent checks a mint with `check_token` before
  swapping, and watches fresh launches with `scan_new_pools`.
- **Mint/freeze authority** — the strongest rug signals — are read directly
  from Solana mainnet via JSON-RPC `getAccountInfo` (`jsonParsed` mint
  account), because Coingecko token info omits them. Authority flags cite
  `solanaRpc:getAccountInfo` as their source; if RPC is unreachable the
  brief says "unknown" rather than guessing "none". Set `SOLANA_RPC_URL` to
  use your own endpoint (default: public mainnet-beta).
- Addresses are validated as base58 Solana mints before any call.

## Layout

- `sentinel.mjs` — agent core (`checkToken`, `scanNewPools`, `brief`) + CLI.
- `mcp.mjs` — MCP stdio server exposing the two tools.
- `./packages/core/` — shared Coingecko client, risk engine, fixtures.
- `.env.example` — placeholder config (no real key).

Data by Coingecko API.

## Screenshots

![check_token brief (live)](screenshots/01-check-bonk.png)

![scan_new_pools brief (live)](screenshots/02-scan-new-pools.png)
