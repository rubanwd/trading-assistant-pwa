/**
 * Список монет бота: топ за капіталізацією (CoinGecko), що мають безстроковий USDT-контракт на Bybit.
 * Стейблкоїни, токенізоване золото, обгортки й стейкінгові токени не беруться: вони не рухаються самі по собі.
 */

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Рядок /coins/markets CoinGecko: лише поля, які потрібні. */
export interface CapRow {
  symbol: string;
  name: string;
  current_price: number | null;
  market_cap_rank: number | null;
}

export interface LinearInstrument {
  symbol: string;
  baseCoin: string;
}

const STABLE = new Set([
  "USDT", "USDC", "USDE", "DAI", "USDS", "FDUSD", "TUSD", "PYUSD", "USD1", "RLUSD", "USDG", "USDY", "USYC", "BUIDL", "USD0", "USDD",
  "GHO", "FRAX", "LUSD", "CRVUSD", "EURC", "EURS", "BSC-USD", "USDTB", "USDF", "SUSDE", "SUSDS", "USDX", "USDB", "USDL", "USDP",
]);
const WRAPPED = new Set([
  "WBTC", "WETH", "WBNB", "WSOL", "STETH", "WSTETH", "WEETH", "EETH", "CBBTC", "CBETH", "RETH", "METH", "JITOSOL", "MSOL", "BNSOL",
  "LBTC", "SOLVBTC", "TBTC", "BTCB", "CLBTC", "RSETH", "EZETH", "BETH", "WBETH", "STSOL", "JUPSOL", "WBT",
]);
const GOLD = new Set(["XAUT", "PAXG", "KAU", "XAUM"]);

/** Чи це монета, що рухається сама: не стейблкоїн, не золото, не обгортка. */
export function isTradableCoin(row: CapRow): boolean {
  const sym = row.symbol.toUpperCase();
  const name = row.name.toLowerCase();
  if (STABLE.has(sym) || WRAPPED.has(sym) || GOLD.has(sym)) return false;
  if (/wrapped|staked|bridged|\bgold\b|tokenized|treasury/.test(name)) return false;
  // Невідомий стейблкоїн чи токенізований фонд: ціна біля $1 (або €1) і «usd»/«eur»/«dollar» у назві чи символі.
  const p = row.current_price;
  if (p !== null && p > 0.85 && p < 1.35 && /usd|eur|dollar|euro/.test(`${sym.toLowerCase()} ${name}`)) return false;
  return true;
}

/** Множники, з якими Bybit називає дешеві монети: SHIB1000USDT, 1000PEPEUSDT. */
const ALIASES = (sym: string) => [sym, `1000${sym}`, `10000${sym}`, `1000000${sym}`, `${sym}1000`];

/** Перші n монет за капіталізацією, для яких є контракт на Bybit. */
export function topUniverse(rows: CapRow[], instruments: LinearInstrument[], n: number): string[] {
  const byBase = new Map(instruments.map((i) => [i.baseCoin.toUpperCase(), i.symbol]));
  const out: string[] = [];
  const sorted = [...rows].sort((a, b) => (a.market_cap_rank ?? 1e9) - (b.market_cap_rank ?? 1e9));
  for (const row of sorted) {
    if (out.length >= n) break;
    if (!isTradableCoin(row)) continue;
    const symbol = ALIASES(row.symbol.toUpperCase())
      .map((a) => byBase.get(a))
      .find((s) => s !== undefined);
    if (symbol && !out.includes(symbol)) out.push(symbol);
  }
  return out;
}

/** Рядок тікерів біржі: обіг за добу по кожному контракту. */
export interface TurnoverRow {
  symbol: string;
  turnover24h: number;
  change24hPct?: number | null;
}

/**
 * «Найгарячіші» монети: топ-n безстрокових USDT-контрактів за обігом за добу.
 *
 * Чому не за капіталізацією, як у решти ботів: бот Breakout Retest шукає пробій там, де зараз
 * торгують, а не там, де велика монета. Обіг біржа віддає одним запитом і він змінюється щодня,
 * тож список оновлюється кожного циклу й не потребує CoinGecko.
 *
 * `instruments` — ті самі контракти, що й у решти ботів (без акцій і ETF); стейблкоїни, золото й
 * обгортки викидаються за базовою монетою: пара USDC/USDT має величезний обіг і нульовий рух.
 */
export function hotUniverse(tickers: TurnoverRow[], instruments: LinearInstrument[], n: number): string[] {
  const base = new Map(instruments.map((i) => [i.symbol, i.baseCoin.toUpperCase()]));
  const plain = (coin: string) => coin.replace(/^1000+/, "").replace(/1000+$/, "");
  return [...tickers]
    .filter((t) => {
      const coin = base.get(t.symbol);
      if (!coin || !Number.isFinite(t.turnover24h) || t.turnover24h <= 0) return false;
      const bare = plain(coin);
      return !STABLE.has(coin) && !STABLE.has(bare) && !WRAPPED.has(coin) && !WRAPPED.has(bare) && !GOLD.has(coin) && !GOLD.has(bare);
    })
    .sort((a, b) => b.turnover24h - a.turnover24h || a.symbol.localeCompare(b.symbol))
    .slice(0, n)
    .map((t) => t.symbol);
}

/**
 * Скільки рядків CoinGecko просити, щоб набрати `need` монет з контрактом на Bybit.
 *
 * Не кожен рядок стає монетою списку: відпадають стейблкоїни, золото, обгортки й усе, чого немає
 * безстроковим USDT-контрактом на Bybit. На проді топ-100 давав 57 монет, тобто приблизно половину,
 * тож просимо вдвічі більше рядків, ніж треба монет. Менше 100 не просимо ніколи (так було завжди,
 * і для топ-50 цього вистачає), більше 250 не дозволяє сам CoinGecko.
 */
export const capRowsNeeded = (need: number) => Math.min(250, Math.max(100, need * 2));

/**
 * Монети за капіталізацією з CoinGecko. `need` — скільки монет має бути в списку бота; скільки рядків
 * за ним просити, рахує `capRowsNeeded`. Одна сторінка: CoinGecko віддає до 250 рядків за запит, тож
 * другий запит не потрібен навіть найширшому списку.
 */
export async function marketCaps(fetcher: FetchLike, key?: string, need = 50): Promise<CapRow[]> {
  const res = await fetcher(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=${capRowsNeeded(need)}&page=1`, {
    // CoinGecko відхиляє запити без User-Agent.
    headers: { accept: "application/json", "user-agent": "trading-assistant/1.0", ...(key ? { "x-cg-demo-api-key": key } : {}) },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`CoinGecko: HTTP ${res.status}`);
  }
  const rows = (await res.json()) as unknown;
  if (!Array.isArray(rows)) throw new Error("CoinGecko: несподівана відповідь");
  return rows.flatMap((r): CapRow[] =>
    r && typeof r.symbol === "string" && typeof r.name === "string"
      ? [{ symbol: r.symbol, name: r.name, current_price: typeof r.current_price === "number" ? r.current_price : null, market_cap_rank: typeof r.market_cap_rank === "number" ? r.market_cap_rank : null }]
      : [],
  );
}
