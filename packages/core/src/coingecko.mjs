// Thin Coingecko onchain client (Solana). Zero dependencies, Node >= 18.
// Analyst (hackathon) key -> pro-api host + x-cg-pro-api-key header.
// No key -> fixture mode, so the whole stack runs offline before the key arrives.
// Endpoint paths follow Coingecko onchain docs; verify against
// https://docs.coingecko.com/reference/onchain-introduction once the key lands —
// each path is a one-line fix here if docs differ.

const PRO_BASE = "https://pro-api.coingecko.com/api/v3";
const DEMO_BASE = "https://api.coingecko.com/api/v3";

export class CoingeckoClient {
  constructor({ apiKey = process.env.COINGECKO_API_KEY, plan = process.env.COINGECKO_PLAN ?? "analyst", fixtures = null } = {}) {
    this.apiKey = apiKey || null;
    this.plan = plan;
    this.fixtures = fixtures; // { [tokenAddress]: { token, pools, holders, trades } }
    this.base = plan === "demo" ? DEMO_BASE : PRO_BASE;
  }

  get mode() {
    return this.apiKey ? `live-${this.plan}` : "fixture";
  }

  async #get(path) {
    const res = await fetch(`${this.base}${path}`, {
      headers: this.apiKey
        ? this.plan === "demo"
          ? { "x-cg-demo-api-key": this.apiKey }
          : { "x-cg-pro-api-key": this.apiKey }
        : {},
    });
    if (!res.ok) throw new Error(`Coingecko ${res.status} on ${path}: ${await res.text()}`);
    return res.json();
  }

  #fixture(address, kind) {
    const entry = this.fixtures?.[address] ?? this.fixtures?.default;
    if (!entry?.[kind]) throw new Error(`No fixture ${kind} for ${address} and no API key set`);
    return structuredClone(entry[kind]);
  }

  /** Token info incl. security flags (mint/freeze authority) — /onchain/networks/solana/tokens/{address} */
  async tokenInfo(address) {
    if (!this.apiKey) return this.#fixture(address, "token");
    return this.#get(`/onchain/networks/solana/tokens/${address}`);
  }

  /** Pools for a token — /onchain/networks/solana/tokens/{address}/pools */
  async tokenPools(address) {
    if (!this.apiKey) return this.#fixture(address, "pools");
    return this.#get(`/onchain/networks/solana/tokens/${address}/pools`);
  }

  /** Top holders — /onchain/networks/solana/tokens/{address}/top_holders */
  async topHolders(address) {
    if (!this.apiKey) return this.#fixture(address, "holders");
    return this.#get(`/onchain/networks/solana/tokens/${address}/top_holders`);
  }

  /** Recent trades for a pool — /onchain/networks/solana/pools/{pool}/trades */
  async poolTrades(poolAddress) {
    if (!this.apiKey) return this.#fixture(poolAddress, "trades");
    return this.#get(`/onchain/networks/solana/pools/${poolAddress}/trades`);
  }

  /**
   * Pool OHLCV — /onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}
   * opts.beforeTimestamp (unix seconds): only candles before that moment.
   * opts.token: "base" (default) or "quote" — which pool token the USD
   * prices refer to; response meta names both. Verified live 2026-12-11.
   */
  async poolOhlcv(poolAddress, timeframe = "hour", aggregate = 1, limit = 168, opts = {}) {
    if (!this.apiKey) return this.#fixture(poolAddress, "ohlcv");
    const q = new URLSearchParams({ aggregate: String(aggregate), limit: String(limit) });
    if (opts.beforeTimestamp) q.set("before_timestamp", String(Math.floor(opts.beforeTimestamp)));
    if (opts.token) q.set("token", opts.token);
    return this.#get(`/onchain/networks/solana/pools/${poolAddress}/ohlcv/${timeframe}?${q}`);
  }

  /** Wallet trades — /onchain/networks/solana/wallets/{address}/trades */
  async walletTrades(address) {
    if (!this.apiKey) return this.#fixture(address, "walletTrades");
    return this.#get(`/onchain/networks/solana/wallets/${address}/trades`);
  }

  /** Mint/freeze authority from Solana RPC (Coingecko tokenInfo omits them). */
  async mintAuthorities(address, rpcUrl = process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com") {
    const res = await fetch(rpcUrl, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo",
        params: [address, { encoding: "jsonParsed" }] }),
    });
    if (!res.ok) throw new Error(`Solana RPC ${res.status}`);
    const info = (await res.json())?.result?.value?.data?.parsed?.info ?? {};
    return { mint_authority: info.mintAuthority ?? null, freeze_authority: info.freezeAuthority ?? null };
  }

  /** New pools via megafilter (Analyst exclusive) — /onchain/pools/megafilter */
  async newSolanaPools({ minLiquidityUsd = 1000, limit = 50 } = {}) {
    if (!this.apiKey) return this.#fixture("megafilter", "pools");
    const q = new URLSearchParams({
      networks: "solana",
      min_liquidity_usd: String(minLiquidityUsd),
      sort: "pool_created_at_desc",
      page: "1",
    });
    const data = await this.#get(`/onchain/pools/megafilter?${q}`);
    return { data: (data.data ?? []).slice(0, limit) };
  }
}
