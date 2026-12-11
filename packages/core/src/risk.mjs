// Deterministic rug-risk engine. Every flag carries its evidence:
// { rule, severity, metric, value, threshold, source } so memos/cards can
// link each figure back to the Coingecko endpoint that produced it.
// Score: 100 = clean, 0 = avoid. Rules are intentionally conservative and
// explainable — judges check that numbers are right, not that the model is clever.

const SEVERITY_POINTS = { critical: 40, high: 22, medium: 10, low: 4 };

export function assessToken({ token, pools, holders, trades, now = Date.now() }) {
  const t = token?.data?.attributes ?? {};
  const poolList = pools?.data ?? [];
  const topPool = [...poolList].sort(
    (a, b) => num(b.attributes?.reserve_in_usd) - num(a.attributes?.reserve_in_usd),
  )[0];
  const p = topPool?.attributes ?? {};
  const holderList = Array.isArray(holders?.data) ? holders.data : (holders?.data?.attributes?.holders ?? []);
  const flags = [];
  const add = (rule, severity, metric, value, threshold, source) =>
    flags.push({ rule, severity, metric, value, threshold, source });

  // Authorities (token security)
  if (t.mint_authority) add("mint-authority-live", "critical", "mint_authority", t.mint_authority, null, "tokenInfo");
  if (t.freeze_authority) add("freeze-authority-live", "high", "freeze_authority", t.freeze_authority, null, "tokenInfo");

  // Holder concentration (exclude pool/treasury-like entries is caller's job; we report raw)
  const top10Pct = holderList.slice(0, 10).reduce((s, h) => s + num(h.attributes?.percentage ?? h.percentage), 0);
  if (holderList.length && top10Pct > 50)
    add("holder-concentration", "critical", "top10_holder_pct", round(top10Pct), 50, "topHolders");
  else if (holderList.length && top10Pct > 40)
    add("holder-concentration", "high", "top10_holder_pct", round(top10Pct), 40, "topHolders");
  else if (holderList.length && top10Pct > 30)
    add("holder-concentration", "medium", "top10_holder_pct", round(top10Pct), 30, "topHolders");

  // Liquidity depth, absolute and vs market cap
  const liquidityUsd = poolList.reduce((s, x) => s + num(x.attributes?.reserve_in_usd), 0);
  const marketCap = num(t.market_cap_usd) || num(t.fdv_usd);
  if (liquidityUsd > 0 && liquidityUsd < 10_000)
    add("thin-liquidity", "high", "total_liquidity_usd", round(liquidityUsd), 10_000, "tokenPools");
  else if (liquidityUsd > 0 && liquidityUsd < 50_000)
    add("thin-liquidity", "medium", "total_liquidity_usd", round(liquidityUsd), 50_000, "tokenPools");
  // Ratio only matters when absolute depth is small; large caps always look
  // "thin" against mcap on a single DEX pool.
  if (marketCap > 0 && liquidityUsd < 1_000_000 && liquidityUsd / marketCap < 0.005)
    add("liquidity-mcap-ratio", "high", "liquidity_to_mcap", round(liquidityUsd / marketCap, 4), 0.005, "tokenPools+tokenInfo");
  else if (marketCap > 0 && liquidityUsd < 5_000_000 && liquidityUsd / marketCap < 0.02)
    add("liquidity-mcap-ratio", "medium", "liquidity_to_mcap", round(liquidityUsd / marketCap, 4), 0.02, "tokenPools+tokenInfo");

  // Pool age
  const created = p.pool_created_at ? Date.parse(p.pool_created_at) : NaN;
  const ageHours = Number.isFinite(created) ? (now - created) / 3.6e6 : null;
  if (ageHours !== null && ageHours < 1)
    add("brand-new-pool", "medium", "top_pool_age_hours", round(ageHours, 2), 1, "tokenPools");
  else if (ageHours !== null && ageHours < 24)
    add("young-pool", "low", "top_pool_age_hours", round(ageHours, 1), 24, "tokenPools");

  // Sell pressure from recent trades on the top pool
  const tradeList = trades?.data ?? [];
  if (tradeList.length >= 20) {
    const sells = tradeList.filter((x) => x.attributes?.kind === "sell").length;
    const sellPct = (sells / tradeList.length) * 100;
    if (sellPct > 70) add("sell-pressure", "medium", "sell_trade_pct", round(sellPct), 70, "poolTrades");
  }

  // Extreme 24h move on the top pool
  const change24h = num(p.price_change_percentage?.h24);
  if (Math.abs(change24h) > 200)
    add("extreme-move-24h", "medium", "price_change_24h_pct", round(change24h), 200, "tokenPools");

  const deducted = flags.reduce((s, f) => s + SEVERITY_POINTS[f.severity], 0);
  const score = Math.max(0, 100 - deducted);
  const verdict = score >= 80 ? "looks-clean" : score >= 55 ? "caution" : score >= 30 ? "high-risk" : "avoid";

  return {
    score,
    verdict,
    flags,
    evidence: {
      symbol: t.symbol ?? null,
      name: t.name ?? null,
      price_usd: num(t.price_usd) || null,
      market_cap_usd: marketCap || null,
      total_liquidity_usd: round(liquidityUsd),
      top10_holder_pct: holderList.length ? round(top10Pct) : null,
      top_pool: topPool
        ? { address: topPool.attributes?.address ?? topPool.id, dex: p.dex_id ?? topPool.relationships?.dex?.data?.id ?? null, age_hours: ageHours === null ? null : round(ageHours, 1) }
        : null,
      assessed_at: new Date(now).toISOString(),
    },
  };
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}
function round(v, digits = 0) {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}
