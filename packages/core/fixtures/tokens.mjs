// SYNTHETIC fixtures shaped like Coingecko onchain responses, for offline
// development before the Analyst key arrives. NOT real market data — never
// ship these numbers as results. Live mode replaces them via the API.

const hoursAgo = (h) => new Date(Date.now() - h * 3.6e6).toISOString();
const trades = (buys, sells) => ({
  data: [
    ...Array.from({ length: buys }, () => ({ attributes: { kind: "buy" } })),
    ...Array.from({ length: sells }, () => ({ attributes: { kind: "sell" } })),
  ],
});
const holders = (pcts) => ({ data: pcts.map((percentage) => ({ attributes: { percentage } })) });

export const FIXTURES = {
  healthy: {
    token: { data: { attributes: { symbol: "SOLX", name: "Fixture Healthy", price_usd: "172.40", market_cap_usd: "84000000000", mint_authority: null, freeze_authority: null } } },
    pools: { data: [{ id: "pool-healthy", attributes: { address: "pool-healthy", dex_id: "raydium", reserve_in_usd: "42000000", pool_created_at: hoursAgo(24 * 400), price_change_percentage: { h24: "2.1" } } }] },
    holders: holders([4.2, 3.1, 2.4, 1.8, 1.5, 1.2, 1.0, 0.9, 0.8, 0.7]),
    trades: trades(26, 24),
  },
  risky: {
    token: { data: { attributes: { symbol: "MOON2", name: "Fixture Risky Launch", price_usd: "0.00042", market_cap_usd: "420000", mint_authority: "MintAuth1111111111111111111111111111111111", freeze_authority: null } } },
    pools: { data: [{ id: "pool-risky", attributes: { address: "pool-risky", dex_id: "pump-fun", reserve_in_usd: "8500", pool_created_at: hoursAgo(3), price_change_percentage: { h24: "340" } } }] },
    holders: holders([18, 11, 8, 6, 5, 4, 3, 2.5, 2, 1.5]),
    trades: trades(8, 32),
  },
  caution: {
    token: { data: { attributes: { symbol: "MID", name: "Fixture Mid Cap", price_usd: "1.85", market_cap_usd: "26000000", mint_authority: null, freeze_authority: "FreezeAuth11111111111111111111111111111111" } } },
    pools: { data: [{ id: "pool-caution", attributes: { address: "pool-caution", dex_id: "orca", reserve_in_usd: "310000", pool_created_at: hoursAgo(24 * 90), price_change_percentage: { h24: "-12" } } }] },
    holders: holders([9, 6, 5, 4, 3.5, 3, 2.5, 2, 1.8, 1.5]),
    trades: trades(20, 20),
  },
};
FIXTURES.default = FIXTURES.healthy;
