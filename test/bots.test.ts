import { describe, expect, it } from "vitest";
import {
  BOT_DEFAULTS,
  botEnabledKey,
  botKeys,
  BOTS,
  botResultPct,
  COUNTER_BOT_IDS,
  COUNTER_LIMITS,
  counterCfg,
  DUAL_LIMITS,
  MODE_ORDER,
  PROFILE_LIMITS,
  profileConfig,
  sortBots,
  TUBE_BOT_IDS,
  TUBE_DEFAULTS,
  TUBE_KEYS,
  TUBE_LIMITS,
  tubeConfig,
  type BotRankInput,
  type TubeConfig,
} from "../src/shared/bots";
import { SETTINGS, validateSettings } from "../src/shared/settings";
import { AI_ANALYST_RULES, AI_BOT_IDS, AI_DEFAULTS, AI_EXTRA_IDS, aiConfig, aiEnabled, aiKeys } from "../src/shared/aiBots";
import { aiSystem } from "../src/worker/pickPrompts";
import {
  MIN_GAP_ATR,
  movementScore,
  planCycle,
  rankTube,
  resolveTube,
  tubeFeatures,
  tubeFeeR,
  tubeMarket,
  tubeOrders,
  type TubeFeatures,
  type TubeTrade,
} from "../src/worker/bots/tube";
import { netR, outcomeOf, tubeGroup, tubeSummarize, type TubeRecord } from "../src/worker/bots/tubeStats";
import { capRowsNeeded, isTradableCoin, marketCaps, topUniverse, type CapRow } from "../src/worker/bots/universe";
import { BybitLinear } from "../src/worker/market/bybit";
import type { Candle } from "../src/worker/market/types";
import { timeframeFeatures } from "../src/worker/snapshot";
import { ohlc, path, uptrend } from "./fixtures";

const H = 3_600_000;
const M15 = 15 * 60_000;
const NOW = 1_800_000_000_000;

function feature(symbol: string, over: Partial<TubeFeatures> = {}): TubeFeatures {
  return {
    symbol,
    price: 100,
    closedAt: NOW,
    atr: 2,
    atrPct: 2,
    ema20: 100,
    rsi: 50,
    volRatio: 1,
    change24hPct: 0,
    trend4h: "range",
    above200: null,
    score: 2,
    ...over,
  };
}

const cfg = (over: Partial<TubeConfig> = {}): TubeConfig => ({ ...TUBE_DEFAULTS, entryAtr: 2, stopAtr: 2, targetR: 1, minStopPct: 0, trendOnly: false, skipNeutral: false, ...over });

describe("ознаки й рейтинг руху", () => {
  it("ATR, EMA20, активність обсягу й тренд 4h зі свічок", () => {
    const rows = path(uptrend(300));
    const h1 = ohlc(rows, NOW);
    const f = tubeFeatures("ETHUSDT", h1, timeframeFeatures(ohlc(rows, NOW, 4 * H)))!;
    expect(f.price).toBe(h1[h1.length - 1]!.close);
    expect(f.atr).toBeGreaterThan(0);
    expect(f.atrPct).toBeCloseTo((f.atr / f.price) * 100, 3);
    // Ціна стоїть, а останні 6 годин обсяг утричі більший за звичайний.
    const flat = ohlc(path(Array.from({ length: 200 }, (_, i) => 100 + (i % 2))), NOW).map((c, i) => ({ ...c, volume: i >= 194 ? 300 : 100 }));
    expect(tubeFeatures("X", flat, null)!.volRatio).toBeCloseTo(3, 1);
    expect(f.trend4h).toBe("up");
    expect(f.above200).toBe(true);
    expect(f.score).toBe(movementScore(f.atrPct, f.volRatio));
  });

  it("замало свічок — немає ознак; без тижневої історії активність невідома", () => {
    expect(tubeFeatures("X", ohlc(path(uptrend(20)), NOW), null)).toBeNull();
    const f = tubeFeatures("X", ohlc(path(uptrend(60)), NOW), null)!;
    expect(f.volRatio).toBeNull();
    expect(f.trend4h).toBeNull();
  });

  it("бал руху: волатильність, підсилена активністю, з межами ×0.5…×2", () => {
    expect(movementScore(2, 1)).toBe(2);
    expect(movementScore(2, 4)).toBe(4);
    expect(movementScore(2, 100)).toBe(4);
    expect(movementScore(2, 0)).toBe(1);
    expect(movementScore(2, null)).toBe(2);
  });

  it("рейтинг від найрухливішої монети", () => {
    const list = [feature("A", { score: 1 }), feature("B", { score: 3 }), feature("C", { score: 2 })];
    expect(rankTube(list).map((f) => f.symbol)).toEqual(["B", "C", "A"]);
    expect(rankTube([feature("A", { atrPct: 5, volRatio: 0.5 }), feature("B", { atrPct: 1, volRatio: 3 })], "volume")[0]!.symbol).toBe("B");
  });

  it("напрямок ринку: BTC 4h і частка монет вище EMA200", () => {
    const up = [feature("BTCUSDT", { trend4h: "up", above200: true }), feature("ETHUSDT", { above200: true }), feature("SOLUSDT", { above200: true })];
    expect(tubeMarket(up).bias).toBe("bull");
    const down = up.map((f) => ({ ...f, trend4h: f.symbol === "BTCUSDT" ? ("down" as const) : f.trend4h, above200: false }));
    expect(tubeMarket(down).bias).toBe("bear");
    expect(tubeMarket(up.map((f) => ({ ...f, trend4h: "range" as const }))).bias).toBe("neutral");
  });
});

describe("лімітки", () => {
  const f = feature("ETHUSDT");

  it("бичачий ринок: шорт удвічі ближче до ціни, ніж лонг (правило counter)", () => {
    const [long, short] = tubeOrders(f, "bull", cfg());
    expect(long).toMatchObject({ side: "long", entry: 96, stop: 92, target: 100, offsetAtr: 2, near: false });
    expect(short).toMatchObject({ side: "short", entry: 102, stop: 106, target: 98, offsetAtr: 1, near: true });
  });

  it("ведмежий ринок — навпаки; нейтральний і off — однаково", () => {
    const [long, short] = tubeOrders(f, "bear", cfg());
    expect(long!.offsetAtr).toBe(1);
    expect(short!.offsetAtr).toBe(2);
    for (const [bias, c] of [["neutral", cfg()], ["bull", cfg({ biasSide: "off" })]] as const) {
      const o = tubeOrders(f, bias, c);
      expect(o.map((x) => x.offsetAtr)).toEqual([2, 2]);
      expect(o.every((x) => x.near === null)).toBe(true);
    }
  });

  it("правило trend: у бичачому ринку ближче лонг", () => {
    const [long, short] = tubeOrders(f, "bull", cfg({ biasSide: "trend" }));
    expect(long!.near).toBe(true);
    expect(short!.near).toBe(false);
  });

  it("тейк у R від ризику, стоп не ближче min_stop_pct, лімітка не ближче мінімального відступу", () => {
    const [long] = tubeOrders(f, "neutral", cfg({ targetR: 0.5, minStopPct: 10 }));
    // Ризик 10% від входу 96 замість 2 ATR.
    expect(long!.stop).toBeCloseTo(86.4, 6);
    expect(long!.target).toBeCloseTo(100.8, 6);
    const near = tubeOrders(f, "neutral", cfg({ entryAtr: 0.1 }));
    expect(near.map((o) => o.offsetAtr)).toEqual([MIN_GAP_ATR, MIN_GAP_ATR]);
    // Від EMA20: ціна вище середини — лонг далі від ціни.
    const [fromEma] = tubeOrders(feature("X", { price: 104, ema20: 100 }), "neutral", cfg(), 1, "ema");
    expect(fromEma!.entry).toBe(96);
  });

  it("непридатний ордер не ставиться: стоп лонга нижче нуля", () => {
    const orders = tubeOrders(feature("X", { price: 1, atr: 0.4 }), "neutral", cfg({ entryAtr: 1, stopAtr: 2 }));
    expect(orders.map((o) => o.side)).toEqual(["short"]);
  });
});

describe("пробій: стоп-ордери в бік руху", () => {
  it("лонг над ціною, шорт під нею; стоп за входом, тейк далі в бік руху", () => {
    const [long, short] = tubeOrders(feature("ETHUSDT"), "neutral", cfg(), 1, "price", "breakout");
    expect(long).toMatchObject({ side: "long", entry: 104, stop: 100, target: 108 });
    expect(short).toMatchObject({ side: "short", entry: 96, stop: 100, target: 92 });
  });

  it("правило «ближче» діє так само: бичачий ринок і counter — ближче шорт", () => {
    const [long, short] = tubeOrders(feature("ETHUSDT"), "bull", cfg(), 1, "price", "breakout");
    expect(long!.offsetAtr).toBe(2);
    expect(short!.offsetAtr).toBe(1);
  });
});

describe("план години", () => {
  const list = [feature("A", { score: 3 }), feature("B", { score: 2 }), feature("C", { score: 1.5 }), feature("D", { score: 1 })];

  it("три найрухливіші монети, по дві лімітки", () => {
    const plan = planCycle(list, [], cfg({ pickN: 3, maxPositions: 10 }));
    expect(plan.chosen).toEqual(["A", "B", "C"]);
    expect(plan.orders.map((o) => `${o.symbol}:${o.side}:${o.rank}`)).toEqual(["A:long:1", "A:short:1", "B:long:2", "B:short:2", "C:long:3", "C:short:3"]);
  });

  it("лише в бік руху: ціна над EMA20 — лише лонг, під — лише шорт", () => {
    const coins = [feature("A", { score: 3, price: 101, ema20: 100 }), feature("B", { score: 2, price: 99, ema20: 100 })];
    const plan = planCycle(coins, [], cfg({ pickN: 2, maxPositions: 10, trendOnly: true }));
    expect(plan.orders.map((o) => `${o.symbol}:${o.side}`)).toEqual(["A:long", "B:short"]);
    expect(plan.skipped).toEqual([
      { symbol: "A", side: "short", reason: "trend" },
      { symbol: "B", side: "long", reason: "trend" },
    ]);
  });

  it("ринок без напрямку з фільтром — ордерів немає", () => {
    const plan = planCycle(list, [], cfg({ skipNeutral: true }));
    expect(plan.idle).toBe("neutral");
    expect(plan.orders).toEqual([]);
    expect(plan.ranked).toHaveLength(4);
    const bull = list.map((f) => ({ ...f, above200: true, trend4h: f.symbol === "A" ? ("up" as const) : f.trend4h }));
    expect(planCycle(bull, [], cfg({ skipNeutral: true }), { leader: "A" }).idle).toBeNull();
  });

  it("по монеті й напрямку з відкритою позицією нового ордера немає; ліміт позицій рахує нові ордери", () => {
    const plan = planCycle(list, [{ symbol: "A", side: "long" }], cfg({ pickN: 3, maxPositions: 4 }));
    expect(plan.orders.map((o) => `${o.symbol}:${o.side}`)).toEqual(["A:short", "B:long", "B:short"]);
    expect(plan.skipped).toEqual([
      { symbol: "A", side: "long", reason: "position" },
      { symbol: "C", side: "long", reason: "slots" },
      { symbol: "C", side: "short", reason: "slots" },
    ]);
  });
});

/** Свічки 15m від t0: [high, low, close]. */
function m15(t0: number, rows: [number, number, number][]): Candle[] {
  return rows.map(([high, low, close], i) => ({ openTime: t0 + i * M15, closeTime: t0 + (i + 1) * M15 - 1, open: close, high, low, close, volume: 1 }));
}

describe("паперове виконання", () => {
  // Ордер поставлено о :04; живе годину; свічки 15m з :00.
  const hour = NOW - (NOW % H);
  const placedAt = hour + 4 * 60_000;
  const long: TubeTrade = { side: "long", entry: 96, stop: 92, target: 100, placedAt, expiresAt: placedAt + H, maxHoldMs: 2 * H };

  it("свічка, що почалась до постановки, не виконує; торкання ціни не рахується", () => {
    const res = resolveTube(long, m15(hour, [[101, 90, 100], [101, 96, 100], [101, 97, 100], [101, 97, 100]]), placedAt + H);
    expect(res.status).toBe("cancelled");
    expect(res.resolvedAt).toBe(placedAt + H);
    expect(resolveTube(long, m15(hour, [[101, 99, 100]]), placedAt + 10 * 60_000).status).toBe("pending");
  });

  it("свічка, що закривається після зняття, теж не виконує", () => {
    const res = resolveTube(long, m15(hour, [[101, 99, 100], [101, 99, 100], [101, 99, 100], [101, 99, 100], [101, 90, 95]]), placedAt + 2 * H);
    expect(res.status).toBe("cancelled");
  });

  it("вхід, потім тейк; у свічці входу тейк не зараховується", () => {
    const res = resolveTube(long, m15(hour, [[101, 99, 100], [101, 95.5, 99], [100.5, 98, 100]]), placedAt + H);
    expect(res).toEqual({ status: "target", filledAt: hour + M15, resolvedAt: hour + 3 * M15 - 1, exitPrice: 100, resultR: 1 });
  });

  it("стоп у свічці входу; стоп має перевагу над тейком", () => {
    expect(resolveTube(long, m15(hour, [[101, 99, 100], [97, 91, 93]]), placedAt + H).status).toBe("stop");
    const res = resolveTube(long, m15(hour, [[101, 99, 100], [97, 95, 96], [101, 91, 95]]), placedAt + H);
    expect(res).toMatchObject({ status: "stop", resultR: -1, exitPrice: 92 });
  });

  it("позиція живе до maxHold і закривається за останнім закриттям", () => {
    const rows: [number, number, number][] = [[101, 99, 100], [97, 95, 96], ...Array.from({ length: 10 }, (): [number, number, number] => [98, 95, 97])];
    const candles = m15(hour, rows);
    expect(resolveTube(long, candles, hour + 2 * H).status).toBe("open");
    const res = resolveTube(long, candles, hour + 4 * H);
    // Вхід о :15, термін через 2 год: остання свічка перед ним закрилась о 2:14:59.
    expect(res).toMatchObject({ status: "timeout", exitPrice: 97, resolvedAt: hour + M15 + 2 * H - 1, resultR: 0.25 });
  });

  it("шорт дзеркально", () => {
    const short: TubeTrade = { side: "short", entry: 104, stop: 108, target: 100, placedAt, expiresAt: placedAt + H, maxHoldMs: 2 * H };
    const res = resolveTube(short, m15(hour, [[101, 99, 100], [104.5, 101, 103], [104, 99.5, 100]]), placedAt + H);
    expect(res).toMatchObject({ status: "target", resultR: 1 });
  });

  it("стоп-ордер спрацьовує на торканні ціни входу", () => {
    const breakout: TubeTrade = { side: "long", entry: 104, stop: 100, target: 108, placedAt, expiresAt: placedAt + H, maxHoldMs: 2 * H, mode: "breakout" };
    expect(resolveTube(breakout, m15(hour, [[103, 99, 102], [104, 102, 103]]), placedAt + H).filledAt).toBe(hour + M15);
    expect(resolveTube(breakout, m15(hour, [[103, 99, 102], [103.9, 102, 103]]), placedAt + H).status).toBe("cancelled");
    expect(resolveTube(breakout, m15(hour, [[103, 99, 102], [104.5, 102, 104], [108.5, 103, 108]]), placedAt + H)).toMatchObject({ status: "target", resultR: 1 });
  });

  it("комісії: вхід і тейк maker, стоп і за часом taker", () => {
    const fees = { makerPct: 0.02, takerPct: 0.05 };
    expect(tubeFeeR(long, "target", 100, fees)).toBeCloseTo((96 * 0.0002 + 100 * 0.0002) / 4, 3);
    expect(tubeFeeR(long, "stop", 92, fees)).toBeCloseTo((96 * 0.0002 + 92 * 0.0005) / 4, 3);
    expect(tubeFeeR(long, "cancelled", null, fees)).toBeNull();
    // Пробій: вхід стоп-ордером за ринком.
    expect(tubeFeeR(long, "target", 100, fees, "breakout")).toBeCloseTo((96 * 0.0005 + 100 * 0.0002) / 4, 3);
  });
});

const record = (over: Partial<TubeRecord>): TubeRecord => ({
  id: 1,
  created_at: "2026-11-01T00:04:00Z",
  symbol: "ETHUSDT",
  side: "long",
  bias: "neutral",
  near: null,
  rank: 1,
  price: 100,
  entry: 96,
  stop: 92,
  target: 100,
  status: "pending",
  filled_at: null,
  resolved_at: null,
  exit_price: null,
  result_r: null,
  fee_r: null,
  ...over,
});

describe("облік бота", () => {
  it("R після комісій і результат угоди", () => {
    expect(netR(record({ status: "target", result_r: 1, fee_r: 0.01 }))).toBe(0.99);
    expect(netR(record({ status: "open", result_r: null }))).toBeNull();
    expect(outcomeOf(record({ status: "timeout", result_r: 0.005, fee_r: 0.01 }))).toBe("loss");
    expect(outcomeOf(record({ status: "timeout", result_r: 0.3, fee_r: 0.01 }))).toBe("win");
    expect(outcomeOf(record({ status: "cancelled" }))).toBe("cancelled");
  });

  it("групи: виконані, зняті, частка виконаних, розріз за ближчою й дальньою ліміткою", () => {
    const rows = [
      record({ status: "target", filled_at: "x", result_r: 0.5, fee_r: 0.01, near: 1, bias: "bull", side: "short" }),
      record({ status: "stop", filled_at: "x", result_r: -1, fee_r: 0.02, near: 0, bias: "bull" }),
      record({ status: "open", filled_at: "x" }),
      record({ status: "cancelled" }),
      record({ status: "cancelled" }),
      record({ status: "pending" }),
    ];
    const g = tubeGroup(rows);
    expect(g).toMatchObject({ orders: 6, filled: 3, cancelled: 2, pending: 1, open: 1, closed: 2, wins: 1, losses: 1, target: 1, stop: 1, totalR: -0.53 });
    expect(g.fillRate).toBeCloseTo(0.6, 6);
    const s = tubeSummarize(rows);
    expect(s.byDistance.near.wins).toBe(1);
    expect(s.byDistance.far.losses).toBe(1);
    expect(s.bySide.short.totalR).toBe(0.49);
    expect(s.bySymbol.map((x) => x.symbol)).toEqual(["ETHUSDT"]);
  });
});

describe("список монет бота", () => {
  const row = (symbol: string, rank: number, name = symbol, price = 10): CapRow => ({ symbol, name, current_price: price, market_cap_rank: rank });

  it("без стейблкоїнів, золота й обгорток", () => {
    expect(isTradableCoin(row("usdt", 3, "Tether", 1))).toBe(false);
    expect(isTradableCoin(row("usdx2", 30, "Some USD Coin", 1.001))).toBe(false);
    expect(isTradableCoin(row("xaut", 29, "Tether Gold", 4000))).toBe(false);
    expect(isTradableCoin(row("wbtc", 12, "Wrapped Bitcoin", 90000))).toBe(false);
    expect(isTradableCoin(row("steth", 8, "Lido Staked Ether", 3000))).toBe(false);
    expect(isTradableCoin(row("doge", 9, "Dogecoin", 0.2))).toBe(true);
  });

  it("топ за капіталізацією з контрактом на Bybit, з множниками в назвах", () => {
    const caps = [row("btc", 1), row("usdt", 2, "Tether", 1), row("shib", 4), row("leo", 3), row("eth", 2), row("pepe", 5)];
    const instruments = [
      { symbol: "BTCUSDT", baseCoin: "BTC" },
      { symbol: "ETHUSDT", baseCoin: "ETH" },
      { symbol: "SHIB1000USDT", baseCoin: "SHIB1000" },
      { symbol: "1000PEPEUSDT", baseCoin: "1000PEPE" },
    ];
    expect(topUniverse(caps, instruments, 10)).toEqual(["BTCUSDT", "ETHUSDT", "SHIB1000USDT", "1000PEPEUSDT"]);
    expect(topUniverse(caps, instruments, 2)).toEqual(["BTCUSDT", "ETHUSDT"]);
  });

  it("рядків CoinGecko просимо вдвічі більше, ніж треба монет: контракт на Bybit є не в кожної", () => {
    // На проді топ-100 давав 50 монет списку, тобто приблизно половину рядків.
    expect(capRowsNeeded(50)).toBe(100);
    // Топ-80 зі сотні рядків не набереться — звідси подвоєння.
    expect(capRowsNeeded(80)).toBe(160);
    // Менше сотні не просимо ніколи, більше 250 не дозволяє сам CoinGecko.
    expect(capRowsNeeded(10)).toBe(100);
    expect(capRowsNeeded(200)).toBe(250);
  });

  it("marketCaps просить стільки рядків, скільки треба списку", async () => {
    const urls: string[] = [];
    const fetcher = async (url: string) => {
      urls.push(url);
      return Response.json([{ symbol: "btc", name: "Bitcoin", current_price: 60000, market_cap_rank: 1 }]);
    };
    expect(await marketCaps(fetcher, undefined, 80)).toEqual([{ symbol: "btc", name: "Bitcoin", current_price: 60000, market_cap_rank: 1 }]);
    expect(urls[0]).toContain("per_page=160");
    await marketCaps(fetcher);
    expect(urls[1]).toContain("per_page=100");
  });

  it("контракти Bybit: лише безстрокові USDT, що торгуються, з усіх сторінок", async () => {
    const urls: string[] = [];
    const api = new BybitLinear(async (url) => {
      urls.push(url);
      const page = new URL(url).searchParams.get("cursor");
      const list = page
        ? [{ symbol: "SOLUSDT", status: "Trading", contractType: "LinearPerpetual", quoteCoin: "USDT", baseCoin: "SOL" }]
        : [
            { symbol: "BTCUSDT", status: "Trading", contractType: "LinearPerpetual", quoteCoin: "USDT", baseCoin: "BTC" },
            { symbol: "BTC-26DEC26", status: "Trading", contractType: "LinearFutures", quoteCoin: "USDT", baseCoin: "BTC" },
            { symbol: "ETHPERP", status: "Trading", contractType: "LinearPerpetual", quoteCoin: "USDC", baseCoin: "ETH" },
            { symbol: "OLDUSDT", status: "Closed", contractType: "LinearPerpetual", quoteCoin: "USDT", baseCoin: "OLD" },
            { symbol: "AAPLUSDT", status: "Trading", contractType: "LinearPerpetual", quoteCoin: "USDT", baseCoin: "AAPL", symbolType: "stock" },
          ];
      return Response.json({ retCode: 0, retMsg: "OK", result: { list, nextPageCursor: page ? "" : "next" } });
    });
    expect(await api.linearUsdt()).toEqual([
      { symbol: "BTCUSDT", baseCoin: "BTC" },
      { symbol: "SOLUSDT", baseCoin: "SOL" },
    ]);
    expect(urls).toHaveLength(2);
  });
});

describe("налаштування бота", () => {
  it("значення з бази, непридатні замінюються стартовими", () => {
    const c = tubeConfig({ [TUBE_KEYS.entryAtr]: 1.5, [TUBE_KEYS.pickN]: 2.5, [TUBE_KEYS.biasSide]: "trend", [TUBE_KEYS.stopAtr]: "3" });
    expect(c.entryAtr).toBe(1.5);
    expect(c.pickN).toBe(TUBE_DEFAULTS.pickN);
    expect(c.biasSide).toBe("trend");
    expect(c.stopAtr).toBe(TUBE_DEFAULTS.stopAtr);
  });

  it("другий бот має власні ключі з префіксом brk_ і власні стартові значення", () => {
    expect(botKeys("hvb").entryAtr).toBe("brk_entry_atr");
    const c = tubeConfig({ brk_entry_atr: 1.5, tube_entry_atr: 3, brk_trend_only: "off", brk_skip_neutral: "yes" }, "hvb");
    expect(c.entryAtr).toBe(1.5);
    expect(c.trendOnly).toBe(false);
    expect(c.skipNeutral).toBe(BOT_DEFAULTS.hvb.skipNeutral);
  });

  it("схема перевіряє кожне поле бота", () => {
    const { values, errors } = validateSettings({ tube_enabled: "off", tube_entry_atr: 1.5, tube_bias_side: "trend", tube_pick_n: 9, tube_bias_ratio: "2" });
    expect(values).toEqual({ tube_enabled: "off", tube_entry_atr: 1.5, tube_bias_side: "trend" });
    expect(Object.keys(errors).sort()).toEqual(["tube_bias_ratio", "tube_pick_n"]);
  });

  it("бот має назву", () => {
    expect(BOTS.map((b) => b.name)).toEqual([
      "High Value Tube", "High Value Breakout", "Channel 20/10", "Channel Multi 5", "Channel Multi 10", "Funding Carry", "Trend Basket", "Volume Profile",
      "Counter Trend", "Counter Trend Bull", "Counter Trend Short", "Counter Trend Short Raw", "Counter Trend Dual", "Counter Trend Dual Raw", "Counter Trend Real",
      "Event Driven", "Volume Spike", "Breakout Retest",
    ]);
  });
});

describe("порядок ботів у списку", () => {
  const r = (id: string, over: Partial<BotRankInput>): BotRankInput & { id: string } => ({ id, enabled: true, ...over });
  const ids = (list: (BotRankInput & { id: string })[]) => sortBots(list, 0.5).map((b) => b.id);

  it("переводить R у % капіталу ризиком на угоду", () => {
    expect(botResultPct({ enabled: true, stats30: { closed: 239, totalR: -17.71 } }, 0.5)).toBeCloseTo(-8.855, 6);
    expect(botResultPct({ enabled: true, event: { trades: 5, netR: -2.74 } }, 1)).toBeCloseTo(-2.74, 6);
    expect(botResultPct({ enabled: true, counter: { days: 17, netPct: 33.6 } }, 0.5)).toBe(33.6);
  });

  it("без закритих угод і без днів обліку результату немає", () => {
    expect(botResultPct({ enabled: true, stats30: { closed: 0, totalR: 0 } }, 0.5)).toBeNull();
    expect(botResultPct({ enabled: true, carry: { days: 0, netPct: 0 } }, 0.5)).toBeNull();
    expect(botResultPct({ enabled: true, trend: { days: 30, netPct: 0 } }, 0.5)).toBe(0);
  });

  it("вимкнені завжди внизу, хай навіть вони в плюсі", () => {
    const list = [
      r("off-plus", { enabled: false, stats30: { closed: 10, totalR: 40 } }),
      r("on-minus", { stats30: { closed: 10, totalR: -4 } }),
    ];
    expect(ids(list)).toEqual(["on-minus", "off-plus"]);
  });

  it("прибутковіші вище збиткових, в одній групі порівнюються R і відсотки", () => {
    const list = [
      r("hvt", { stats30: { closed: 239, totalR: -17.71 } }),
      r("ctr", { counter: { days: 17, netPct: 33.6 } }),
      r("evt", { event: { trades: 5, netR: -2.74 } }),
    ];
    expect(ids(list)).toEqual(["ctr", "evt", "hvt"]);
  });

  it("боти без результату йдуть після тих, у кого він є, у своєму порядку", () => {
    const list = [
      r("carry", { carry: { days: 0, netPct: 0 } }),
      r("trend", { trend: { days: 0, netPct: 0 } }),
      r("hvt", { stats30: { closed: 2, totalR: -1 } }),
    ];
    expect(ids(list)).toEqual(["hvt", "carry", "trend"]);
  });

  it("вимкнені між собою теж за результатом", () => {
    const list = [
      r("vp", { enabled: false, stats30: { closed: 73, totalR: -8.74 } }),
      r("spk", { enabled: false, spike: { trades: 0, netR: 0 } }),
      r("hvb", { enabled: false, stats30: { closed: 48, totalR: -8.14 } }),
    ];
    expect(ids(list)).toEqual(["hvb", "vp", "spk"]);
  });

  it("за типом стратегії: споріднені поруч, усередині типу — за результатом", () => {
    const list = [
      r("ctr", { mode: "counter", counter: { days: 17, netPct: -5 } }),
      r("c2010", { mode: "channel", stats30: { closed: 1, totalR: 0.4 } }),
      r("ctb", { mode: "counter", counter: { days: 17, netPct: 33.6 } }),
      r("carry", { mode: "carry", carry: { days: 30, netPct: 1 } }),
    ];
    expect(sortBots(list, 0.5, "strategy").map((b) => b.id)).toEqual(["c2010", "ctb", "ctr", "carry"]);
  });

  it("спершу нові: за номером міграції, і вимкнені не опускаються вниз", () => {
    const list = [
      r("hvt", { mode: "fade", since: 13, stats30: { closed: 10, totalR: 40 } }),
      r("cm10", { mode: "channel", since: 36, stats30: { closed: 0, totalR: 0 } }),
      r("cdr", { mode: "counter", since: 34, enabled: false, counter: { days: 3, netPct: 9 } }),
      r("evt", { mode: "event", since: 24, event: { trades: 5, netR: -2.74 } }),
    ];
    // cdr вимкнений, але доданий міграцією 34: у цьому порядку шукають саме останній доданий бот,
    // а новий бот часто стартує вимкненим, тож опускати його вниз означало б ховати відповідь.
    expect(sortBots(list, 0.5, "new").map((b) => b.id)).toEqual(["cm10", "cdr", "evt", "hvt"]);
  });

  it("кожен тип стратегії має місце в порядку й час появи", () => {
    for (const b of BOTS) {
      expect(MODE_ORDER).toContain(b.mode);
      expect(b.since).toBeGreaterThan(0);
    }
  });
});

describe("родина AI-ботів: налаштування", () => {
  it("стартові правила трьох нових ботів — ціль 3R і горизонт 48 год", () => {
    for (const id of AI_EXTRA_IDS) {
      expect(AI_DEFAULTS[id].targetR).toBe(3);
      expect(AI_DEFAULTS[id].horizonHours).toBe(48);
      expect(AI_DEFAULTS[id].entry).toBe("market");
    }
    expect(AI_DEFAULTS.aim.minRsi1h).toBe(70);
    expect(AI_DEFAULTS.ais.minRsi1h).toBe(75);
    expect(AI_DEFAULTS.aiw.stopAtr).toBe(2.5);
  });

  it("ключі налаштувань не перетинаються між ботами", () => {
    const keys = AI_EXTRA_IDS.flatMap((id) => Object.values(aiKeys(id)));
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((k) => k.startsWith("aim_") || k.startsWith("ais_") || k.startsWith("aiw_"))).toBe(true);
  });

  it("значення з бази заміняють стартові, сміття ігнорується", () => {
    const cfg = aiConfig("aim", { aim_min_rsi_1h: 72, aim_target_r: 2.5, aim_style: "short", aim_entry: "дурня", aim_horizon_hours: 9999 });
    expect(cfg.minRsi1h).toBe(72);
    expect(cfg.targetR).toBe(2.5);
    expect(cfg.style).toBe("short");
    // Невідоме значення й число поза межами — лишається стартове.
    expect(cfg.entry).toBe("market");
    expect(cfg.horizonHours).toBe(48);
  });

  it("AI Analyst читає власні ключі й лишається на своїх правилах", () => {
    const cfg = aiConfig("ai", { pick_min_rsi_1h: 65, pick_style: "swing", pick_horizon_hours: 24 });
    expect(cfg).toEqual(AI_ANALYST_RULES);
    expect(aiEnabled("ai", { pick_enabled: "off" })).toBe(false);
    expect(aiEnabled("aim", {})).toBe(true);
  });

  it("у кожного бота родини свій агент і свій промпт", () => {
    const prompts = AI_EXTRA_IDS.map((id) => aiSystem(id));
    expect(new Set(prompts).size).toBe(prompts.length);
    // Бот із широким стопом питає модель про +1R, а не про ціль: ціль у нього беруть 4% ідей.
    expect(aiSystem("aiw")).toContain("+1R");
    expect(aiSystem("ais")).toContain("-1");
    for (const [id, prompt] of AI_EXTRA_IDS.map((id) => [id, aiSystem(id)] as const)) {
      expect(prompt).toContain(`ціль ${AI_DEFAULTS[id].targetR}R`);
      expect(prompt).toContain(`горизонт ${AI_DEFAULTS[id].horizonHours} год`);
    }
  });
});

describe("перемикач бота", () => {
  // Перемикач `BotPower` на сторінці бота пише цей ключ через PUT /api/settings. Якщо в нового бота
  // ключа в схемі немає або він не приймає on/off, перемикач мовчки віддаватиме 400 — і бот стане
  // таким, що його не вимкнути з застосунку. Тому список ботів і схема звіряються тестом.
  it("кожен бот має ключ вимикача, і схема приймає on/off", () => {
    const keys = [...BOTS.map((b) => botEnabledKey(b.id)), ...AI_BOT_IDS.map((id) => aiKeys(id).enabled)];
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) {
      const spec = SETTINGS.find((x) => x.key === key);
      expect(spec, key).toBeTruthy();
      expect(spec?.hidden, key).toBeFalsy();
      for (const value of ["on", "off"]) {
        const { values, errors } = validateSettings({ [key]: value });
        expect(errors, key).toEqual({});
        expect(values[key], key).toBe(value);
      }
      expect(Object.keys(validateSettings({ [key]: "maybe" }).errors), key).toEqual([key]);
    }
  });
});

describe("де редагуються налаштування", () => {
  // Поля бота показуються на його сторінці (`spec.bot`), а не в спільному списку: там їх було 128
  // на шістнадцять ботів, і потрібне поле відрізнялось від сусідського лише префіксом назви.
  // Якщо новий бот забули позначити, його поля мовчки зникнуть з обох екранів — звідси тест.
  it("кожен бот має свої поля, і всі вони позначені його ідентифікатором", () => {
    const pairs: [string, string][] = [
      ...BOTS.map((b) => [b.id, botEnabledKey(b.id)] as [string, string]),
      ...AI_BOT_IDS.map((id) => [id, aiKeys(id).enabled] as [string, string]),
    ];
    for (const [id, key] of pairs) {
      expect(SETTINGS.filter((s) => s.bot === id).length, id).toBeGreaterThan(0);
      expect(SETTINGS.find((s) => s.key === key)?.bot, id).toBe(id);
    }
  });

  it("поля реальної торгівлі лишаються в «Трейдінгу», а не на сторінці бота", () => {
    // `hidden` ховає поле від форми налаштувань: у нього власний екран. Позначити таке поле ще й
    // ботом означало б показати його двічі й двома різними наборами правил перевірки.
    expect(SETTINGS.filter((s) => s.hidden && s.bot).map((s) => s.key)).toEqual([]);
  });
});

describe("розмір спільного списку монет", () => {
  // Крок `bot:data` ріже список по 5 монет і пише частини `bot-part:N`, а кроки `bot:<id>:run`
  // читають рівно `BOT_PARTS` частин. Поки це число було літералом 50, підняття `ctr_top_n` до 80
  // мовчки відрізало монети 51–80: вони рахувались щогодини й нікуди не йшли, а сито
  // `features.length < topN / 2` цього не ловило, бо перші 50 монет його проходять. Те, що рушій бере
  // межу саме зі стель налаштувань, перевіряє test/migrations.test.ts (там є типи node, щоб читати файл).
  it("межа покриває найбільший список, який бот зі свічками 1h може попросити", () => {
    const ceiling = Math.max(DUAL_LIMITS.topN.max, COUNTER_LIMITS.topN.max, PROFILE_LIMITS.topN.max, TUBE_LIMITS.topN.max);
    const asked = [
      ...COUNTER_BOT_IDS.map((id) => counterCfg(id, {}).topN),
      ...TUBE_BOT_IDS.map((id) => tubeConfig({}, id).topN),
      profileConfig({}).topN,
    ];
    for (const n of asked) expect(n).toBeLessThanOrEqual(ceiling);
    // 80 монет — це 16 частин по 5; якби межа лишилась 50, їх читалось би 10.
    expect(Math.ceil(ceiling / 5)).toBe(16);
  });
});
