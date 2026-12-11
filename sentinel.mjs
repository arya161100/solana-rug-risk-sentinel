#!/usr/bin/env node
// Rug-risk sentinel agent (Long Tail hackathon — AI Agents track).
//
// Autonomous agent: scans new Solana pools via the Coingecko onchain
// megafilter (Analyst), scores each base token with the deterministic risk
// engine in ./packages/core, and writes a grounded brief — every figure
// cites the endpoint it came from. The same checkToken()/scanNewPools() are
// exposed over MCP in mcp.mjs so other agents can call them before trading.
//
// Usage (from this folder):
//   node sentinel.mjs --fixture                 offline demo data
//   node sentinel.mjs                           live scan, 10 newest pools
//   node sentinel.mjs --scan --limit 5 --min-liquidity 5000
//   node sentinel.mjs --check <mint-address>    single-token verdict
//
// Live mode needs COINGECKO_API_KEY (Analyst plan) in the environment or in
// ./.env (repo root). The key is never printed.
import { loadEnv } from "./packages/core/src/env.mjs";
import { CoingeckoClient } from "./packages/core/src/coingecko.mjs";
import { assessToken } from "./packages/core/src/risk.mjs";
import { FIXTURES } from "./packages/core/fixtures/tokens.mjs";

loadEnv(); // ./.env, then ./.env relative to cwd (app folder -> repo root)

export const client = new CoingeckoClient({ fixtures: FIXTURES });

const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

// The onchain API can take 10-25s per call from some networks; bound every
// request so one slow endpoint degrades to a warning/error, never a hang.
function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms).unref?.(),
    ),
  ]);
}

// Required calls get one retry: under parallel load the API queues requests
// and a first attempt can time out while a retry succeeds.
async function withRetry(makePromise, ms, label) {
  try {
    return await withTimeout(makePromise(), ms, label);
  } catch {
    await new Promise((r) => setTimeout(r, 2000));
    return withTimeout(makePromise(), ms, label);
  }
}

export function assertSolanaAddress(address) {
  if (typeof address !== "string" || !BASE58_ADDRESS.test(address.trim()))
    throw new Error(`Invalid Solana address: ${JSON.stringify(address)}`);
  return address.trim();
}

/**
 * Score one Solana token. Merges mint/freeze authority from Solana RPC
 * (Coingecko tokenInfo omits them) into the token attributes before scoring,
 * and re-labels those flags' source honestly as the RPC call.
 * Optional sub-calls (holders, trades, authorities) degrade to warnings
 * instead of failing the whole check.
 */
export async function checkToken(address) {
  address = assertSolanaAddress(address);
  const warnings = [];

  const [tokenRes, poolsRes, holdersRes, authRes] = await Promise.allSettled([
    withRetry(() => client.tokenInfo(address), 60_000, "tokenInfo"),
    withRetry(() => client.tokenPools(address), 60_000, "tokenPools"),
    withTimeout(client.topHolders(address), 60_000, "topHolders"),
    withTimeout(client.mintAuthorities(address), 60_000, "mintAuthorities"),
  ]);
  if (tokenRes.status === "rejected") throw tokenRes.reason;
  if (poolsRes.status === "rejected") throw poolsRes.reason;

  const token = tokenRes.value;
  const pools = poolsRes.value;
  const holders = holdersRes.status === "fulfilled" ? holdersRes.value : { data: [] };
  if (holdersRes.status === "rejected")
    warnings.push(`topHolders unavailable: ${holdersRes.reason.message}`);

  // Merge authorities (Solana RPC getAccountInfo, jsonParsed mint account).
  let authorities = null;
  if (authRes.status === "fulfilled") {
    authorities = authRes.value;
    token.data ??= {};
    token.data.attributes ??= {};
    token.data.attributes.mint_authority = authorities.mint_authority;
    token.data.attributes.freeze_authority = authorities.freeze_authority;
  } else {
    warnings.push(`mintAuthorities (Solana RPC) unavailable: ${authRes.reason.message}`);
  }

  // Recent trades on the deepest pool (same pool the risk engine ages).
  const topPool = [...(pools.data ?? [])].sort(
    (a, b) => Number(b.attributes?.reserve_in_usd ?? 0) - Number(a.attributes?.reserve_in_usd ?? 0),
  )[0];
  const topPoolAddress = topPool?.attributes?.address;
  let trades = { data: [] };
  if (topPoolAddress) {
    try {
      trades = await withTimeout(client.poolTrades(topPoolAddress), 60_000, "poolTrades");
    } catch (err) {
      warnings.push(`poolTrades unavailable: ${err.message}`);
    }
  }

  const result = assessToken({ token, pools, holders, trades });
  // Authority flags were sourced from Solana RPC, not tokenInfo — say so.
  for (const flag of result.flags)
    if (flag.rule === "mint-authority-live" || flag.rule === "freeze-authority-live")
      flag.source = "solanaRpc:getAccountInfo";
  result.evidence.mint_authority = authorities?.mint_authority ?? null;
  result.evidence.freeze_authority = authorities?.freeze_authority ?? null;
  result.evidence.authorities_source = authorities ? "solanaRpc:getAccountInfo" : null;

  return { address, ...result, warnings, attribution: "Data by Coingecko API" };
}

/**
 * Scan the newest Solana pools (megafilter) and score each base token.
 * Bounded (default 10, max 20) with small concurrency (the API is slow —
 * 10-25s/call observed — so purely sequential scans take minutes), and
 * per-token failures are reported as { address, error } entries instead of
 * aborting the scan. onResult(entry, index) fires as each token finishes.
 */
export async function scanNewPools({ limit = 10, minLiquidityUsd = 1000, concurrency = 2, onResult } = {}) {
  const capped = Math.max(1, Math.min(20, Math.floor(limit) || 10));
  // Over-fetch: several newest pools can share one base token, and dedupe
  // below would otherwise shrink the scan under the requested limit.
  const pools = await withTimeout(
    client.newSolanaPools({ minLiquidityUsd, limit: Math.min(20, capped * 2) }), 60_000, "megafilter",
  );

  const seen = new Set();
  const entries = [];
  for (const pool of pools.data ?? []) {
    // Megafilter base token id format: "solana_<mint address>".
    const address = pool.relationships?.base_token?.data?.id?.replace(/^solana_/, "");
    if (!address || seen.has(address)) continue;
    seen.add(address);
    entries.push({
      address,
      pool: {
        address: pool.attributes?.address ?? null,
        name: pool.attributes?.name ?? null,
        dex: pool.relationships?.dex?.data?.id ?? null,
        reserve_in_usd: Number(pool.attributes?.reserve_in_usd ?? 0) || null,
        pool_created_at: pool.attributes?.pool_created_at ?? null,
      },
    });
  }

  entries.splice(capped);
  const results = new Array(entries.length);
  let next = 0;
  async function worker() {
    while (next < entries.length) {
      const i = next++;
      const { address, pool } = entries[i];
      try {
        const r = await checkToken(address);
        results[i] = { address, pool, score: r.score, verdict: r.verdict, flags: r.flags, evidence: r.evidence, warnings: r.warnings };
      } catch (err) {
        results[i] = { address, pool, error: err.message };
      }
      onResult?.(results[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, worker));
  return {
    scanned_at: new Date().toISOString(),
    min_liquidity_usd: minLiquidityUsd,
    count: results.length,
    results,
    attribution: "Data by Coingecko API",
  };
}

export function brief(address, r) {
  const e = r.evidence;
  const lines = [
    `## ${e.symbol ?? address} — ${r.verdict} (score ${r.score}/100)`,
    `- Token \`${address}\``,
    `- Price $${e.price_usd ?? "n/a"} (tokenInfo) · Liquidity $${e.total_liquidity_usd.toLocaleString()} (tokenPools) · Top-10 holders ${e.top10_holder_pct === null ? "n/a" : e.top10_holder_pct + "%"} (topHolders)`,
    e.authorities_source
      ? `- Mint authority: ${e.mint_authority ?? "none"} · Freeze authority: ${e.freeze_authority ?? "none"} (${e.authorities_source})`
      : `- Mint/freeze authority: unknown (Solana RPC unavailable — see data gaps)`,
  ];
  if (e.top_pool)
    lines.push(`- Top pool ${e.top_pool.address} on ${e.top_pool.dex ?? "unknown dex"}, age ${e.top_pool.age_hours ?? "n/a"}h (tokenPools)`);
  for (const f of r.flags)
    lines.push(`- ⚠ ${f.rule} [${f.severity}]: ${f.metric} = ${f.value}, threshold ${f.threshold} [${f.source}]`);
  if (!r.flags.length) lines.push("- No risk flags triggered.");
  for (const w of r.warnings ?? []) lines.push(`- ⚠ data gap: ${w}`);
  lines.push(`- Assessed ${e.assessed_at} · Data by Coingecko API`);
  return lines.join("\n");
}

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const check = argValue("--check");
  if (process.argv.includes("--fixture") || (!client.apiKey && !check)) {
    console.log("# Sentinel brief (fixture data — set COINGECKO_API_KEY for live scan)\n");
    for (const name of ["healthy", "caution", "risky"]) {
      const r = assessToken(FIXTURES[name]);
      r.evidence.mint_authority = FIXTURES[name].token?.data?.attributes?.mint_authority ?? null;
      r.evidence.freeze_authority = FIXTURES[name].token?.data?.attributes?.freeze_authority ?? null;
      r.evidence.authorities_source = "fixture";
      console.log(brief(name, r), "\n");
    }
  } else if (check) {
    const r = await checkToken(check);
    console.log(brief(r.address, r));
    console.log("\n" + JSON.stringify(r, null, 2));
  } else {
    const limit = Number(argValue("--limit") ?? 10);
    const minLiquidityUsd = Number(argValue("--min-liquidity") ?? 1000);
    console.log(`# Sentinel brief — scanning up to ${limit} new pools (min liquidity $${minLiquidityUsd})\n`);
    const scan = await scanNewPools({
      limit,
      minLiquidityUsd,
      onResult: (r) => {
        console.error(`[sentinel] ${r.address} -> ${r.error ? "ERROR" : `${r.verdict} (${r.score}/100)`}`);
        if (r.error) console.log(`## ${r.address} — ERROR\n- ${r.error}\n`);
        else console.log(brief(r.address, r), "\n");
      },
    });
    console.log(`Scanned ${scan.count} pools at ${scan.scanned_at} · Data by Coingecko API`);
  }
}
