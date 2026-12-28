import { describe, expect, it } from "vitest";
import { RETEST_DEFAULTS, RETEST_KEYS, RETEST_LIMITS, botEnabledKey, botInfo, retestConfig } from "../src/shared/bots";
import { validateSettings } from "../src/shared/settings";
import { cooldownEnd, latestBreakout, planRetest, retestOrder, turnoverM, type RetestFind, type RetestRules } from "../src/worker/bots/retest";
import { resolveTube } from "../src/worker/bots/tube";
import { hotUniverse } from "../src/worker/bots/universe";
import type { Candle } from "../src/worker/market/types";

const M15 = 15 * 60_000;
const HOUR = 3_600_000;
const T0 = Date.parse("2026-01-01T00:00:00Z");

const rules: RetestRules = RETEST_DEFAULTS;

/** Спокійна свічка 15m навколо 100 з розмахом ±0.5 (ATR ≈ 1) і обсягом 1000 (обіг 0.1 млн). */
const m15 = (i: number, over: Partial<Candle> = {}): Candle => ({
  openTime: T0 + i * M15,
  closeTime: T0 + (i + 1) * M15 - 1,
  open: 100,
  high: 100.5,
  low: 99.5,
  close: 100,
  volume: 1000,
  ...over,
});

/** Фон: 40 спокійних свічок, максимум у яких дорівнює 100.5. */
const history = (...tail: Candle[]): Candle[] => [...Array.from({ length: 40 }, (_, i) => m15(i)), ...tail];

/** Свічка пробою: закриття вище 100.5 з максимумом `high`. */
const breakout = (i: number, close = 102, high = 102.5) => m15(i, { open: 100.4, close, high, low: 100.2 });

const after = (i: number) => T0 + (i + 1) * M15;

describe("пошук пробою", () => {
  it("знаходить пробій попереднього максимуму й рівні з нього", () => {
    const candles = history(breakout(40));
    const find = latestBreakout("BTCUSDT", candles, rules, after(40))!;
    expect(find.symbol).toBe("BTCUSDT");
    expect(find.side).toBe("long");
    // Рівень, який пробили, — максимум 20 свічок перед пробоєм.
    expect(find.prevHigh).toBeCloseTo(100.5, 6);
    // Новий максимум — максимум свічки пробою.
    expect(find.peak).toBeCloseTo(102.5, 6);
    expect(find.range).toBeCloseTo(2, 6);
    expect(find.ageBars).toBe(0);
  });

  it("прокол тінню пробоєм не вважається: потрібне закриття за рівнем", () => {
    const wick = history(m15(40, { high: 103, close: 100.2 }));
    expect(latestBreakout("BTCUSDT", wick, rules, after(40))).toBeNull();
  });

  it("тейк стає на новому максимумі, якщо після пробою ціна пішла ще вище", () => {
    const candles = history(breakout(40), m15(41, { open: 102, high: 104, low: 101.5, close: 103 }));
    const find = latestBreakout("BTCUSDT", candles, rules, after(41))!;
    expect(find.peak).toBeCloseTo(104, 6);
  });

  it("старіший за вікно пробій не береться", () => {
    const candles = history(breakout(40), ...Array.from({ length: 6 }, (_, k) => m15(41 + k, { open: 101, high: 101.2, low: 100.6, close: 101 })));
    // maxAgeBars = 4: пробій на свічці 40 уже за вікном, коли минуло 6 свічок.
    expect(latestBreakout("BTCUSDT", candles, rules, after(46))).toBeNull();
    expect(latestBreakout("BTCUSDT", candles, { ...rules, maxAgeBars: 8 }, after(46))).not.toBeNull();
  });

  it("крихітний пробій відкидається порогом висоти в ATR", () => {
    // Висота пробою 0.2 при ATR ≈ 1 — це 0.2 ATR, поріг 0.5 її не пропускає.
    const tiny = history(m15(40, { open: 100.4, close: 100.7, high: 100.7, low: 100.3 }));
    expect(latestBreakout("BTCUSDT", tiny, rules, after(40))).toBeNull();
    expect(latestBreakout("BTCUSDT", tiny, { ...rules, minRangeAtr: 0 }, after(40))).not.toBeNull();
  });

  it("незакрита свічка в рішення не йде", () => {
    const candles = history(breakout(40));
    // «Зараз» усередині свічки пробою: її максимум ще зміниться.
    expect(latestBreakout("BTCUSDT", candles, rules, T0 + 40 * M15 + 60_000)).toBeNull();
  });

  it("шорт — дзеркальний: пробій мінімуму вниз", () => {
    const down = history(m15(40, { open: 99.6, close: 98, low: 97.5, high: 99.6 }));
    expect(latestBreakout("BTCUSDT", down, rules, after(40))).toBeNull();
    const find = latestBreakout("BTCUSDT", down, { ...rules, sides: "short" }, after(40))!;
    expect(find.side).toBe("short");
    expect(find.prevHigh).toBeCloseTo(99.5, 6);
    expect(find.peak).toBeCloseTo(97.5, 6);
  });

  it("поріг обігу відсікає тонку монету", () => {
    const candles = history(breakout(40));
    // 41 свічка × обсяг 1000 × ціна ≈ 100 ≈ 4.1 млн (вікно 96 свічок довше за саму історію).
    expect(turnoverM(candles, 40)).toBeGreaterThan(4);
    expect(latestBreakout("BTCUSDT", candles, { ...rules, minTurnoverM: 50 }, after(40))).toBeNull();
  });
});

describe("геометрія ордера", () => {
  const find = (over: Partial<RetestFind> = {}): RetestFind => ({
    symbol: "BTCUSDT",
    side: "long",
    at: T0,
    index: 40,
    prevHigh: 100,
    peak: 102,
    range: 2,
    rangeAtr: 2,
    breakPct: 1,
    atr15: 1,
    lastPrice: 101.5,
    lastAt: T0,
    turnoverM: 100,
    ageBars: 0,
    ...over,
  });

  it("лімітка стає нижче максимуму на частку висоти, тейк — на максимумі", () => {
    const o = retestOrder(find(), { ...rules, stopAtr: 1, minStopPct: 0 })!;
    expect(o.entry).toBeCloseTo(101, 6); // 102 − 0.5 × 2
    expect(o.target).toBeCloseTo(102, 6); // сам максимум
    expect(o.stop).toBeCloseTo(100, 6); // 1 ATR = 1
    expect(o.targetR).toBeCloseTo(1, 3);
  });

  it("глибший відкат дає дальшу лімітку й більший тейк у R", () => {
    const o = retestOrder(find(), { ...rules, entryPullback: 1, stopAtr: 1, minStopPct: 0 })!;
    expect(o.entry).toBeCloseTo(100, 6); // рівень, який пробили
    expect(o.targetR).toBeCloseTo(2, 3);
  });

  it("ордера немає, якщо ціна вже нижче лімітки: відкат стався без нас", () => {
    expect(retestOrder(find({ lastPrice: 100.5 }), { ...rules, stopAtr: 1 })).toBeNull();
  });

  it("стоп не ближче за мінімальний відсоток", () => {
    const o = retestOrder(find(), { ...rules, stopAtr: 0.25, minStopPct: 2 })!;
    expect(o.stop).toBeCloseTo(101 * 0.98, 6);
  });
});

describe("розподіл по місцях", () => {
  const base: RetestFind = {
    symbol: "AAAUSDT", side: "long", at: T0, index: 40, prevHigh: 100, peak: 102, range: 2, rangeAtr: 2,
    breakPct: 1, atr15: 1, lastPrice: 101.5, lastAt: T0, turnoverM: 100, ageBars: 0,
  };
  const opts = (over: Partial<Parameters<typeof planRetest>[2]> = {}) => ({
    open: 0,
    maxPositions: 1,
    openSymbols: new Set<string>(),
    cooldownUntil: new Map<string, number>(),
    enabled: true,
    now: T0,
    rank: new Map([["AAAUSDT", 1], ["BBBUSDT", 2]]),
    ...over,
  });

  it("єдине місце дістається монеті, вищій за обігом", () => {
    const plan = planRetest([{ ...base, symbol: "BBBUSDT" }, base], rules, opts());
    expect(plan.map((p) => [p.find.symbol, p.decision])).toEqual([["AAAUSDT", "placed"], ["BBBUSDT", "no_slot"]]);
  });

  it("зайнята монета й пауза не отримують ордера", () => {
    const busy = planRetest([base], rules, opts({ openSymbols: new Set(["AAAUSDT"]) }));
    expect(busy[0]!.decision).toBe("cooldown");
    const paused = planRetest([base], rules, opts({ cooldownUntil: new Map([["AAAUSDT", T0 + HOUR]]) }));
    expect(paused[0]!.decision).toBe("cooldown");
    expect(cooldownEnd(T0, rules)).toBe(T0 + rules.cooldownHours * HOUR);
  });

  it("вимкнений бот нічого не ставить, але сетапи записує", () => {
    const plan = planRetest([base], rules, opts({ enabled: false }));
    expect(plan[0]!.decision).toBe("disabled");
    expect(plan[0]!.order).toBeNull();
  });
});

describe("вихід за часом лише в плюсі", () => {
  const trade = (over: Record<string, unknown> = {}) => ({
    side: "long" as const,
    entry: 101,
    stop: 100,
    target: 102,
    placedAt: T0,
    expiresAt: T0 + 30 * 60_000,
    maxHoldMs: 2 * HOUR,
    mode: "retest" as const,
    profitOnlyTimeout: true,
    ...over,
  });
  /** Свічки після постановки: перша наливає лімітку, далі ціна тримається на `close`. */
  const path = (closes: number[]): Candle[] =>
    [m15(0, { open: 101.5, high: 101.6, low: 100.9, close: 101 }), ...closes.map((cl, i) => m15(i + 1, { open: cl, high: cl + 0.1, low: cl - 0.1, close: cl }))];

  it("у плюсі позиція закривається першим закриттям після терміну", () => {
    const candles = path(Array.from({ length: 16 }, () => 101.5));
    const res = resolveTube(trade(), candles, after(20));
    expect(res.status).toBe("timeout");
    expect(res.exitPrice).toBeCloseTo(101.5, 6);
    // Закрилась саме після двох годин (8 свічок), а не раніше.
    expect(res.resolvedAt! - res.filledAt!).toBeGreaterThanOrEqual(2 * HOUR);
  });

  it("у мінусі позиція за часом не закривається — чекає на стоп", () => {
    const candles = path(Array.from({ length: 16 }, () => 100.5));
    expect(resolveTube(trade(), candles, after(20)).status).toBe("open");
    // Той самий шлях із звичайним виходом за часом позицію закрив би.
    expect(resolveTube(trade({ profitOnlyTimeout: false }), candles, after(20)).status).toBe("timeout");
  });

  it("жорсткий термін закриває й мінус", () => {
    const candles = path(Array.from({ length: 30 }, () => 100.5));
    const res = resolveTube(trade({ hardHoldMs: 4 * HOUR }), candles, after(40));
    expect(res.status).toBe("timeout");
    expect(res.resultR).toBeLessThan(0);
  });

  it("стоп і тейк працюють як раніше", () => {
    expect(resolveTube(trade(), path([101.5, 99.5]), after(10)).status).toBe("stop");
    expect(resolveTube(trade(), path([101.5, 102.5]), after(10)).status).toBe("target");
  });
});

describe("налаштування бота", () => {
  it("стартові значення проходять схему", () => {
    const values: Record<string, unknown> = { [botEnabledKey("rts")]: "on" };
    for (const [field, key] of Object.entries(RETEST_KEYS)) values[key] = RETEST_DEFAULTS[field as keyof typeof RETEST_DEFAULTS];
    const res = validateSettings(values);
    expect(res.errors).toEqual({});
    expect(retestConfig(values)).toEqual(RETEST_DEFAULTS);
  });

  it("непридатне значення замінюється стартовим", () => {
    const cfg = retestConfig({ [RETEST_KEYS.entryPullback]: 99, [RETEST_KEYS.sides]: "вгору", [RETEST_KEYS.stopAtr]: 2 });
    expect(cfg.entryPullback).toBe(RETEST_DEFAULTS.entryPullback);
    expect(cfg.sides).toBe(RETEST_DEFAULTS.sides);
    expect(cfg.stopAtr).toBe(2);
  });

  it("межі полів і бот у списку", () => {
    expect(RETEST_LIMITS.maxPositions.integer).toBe(true);
    expect(botInfo("rts").mode).toBe("retest");
  });
});

describe("список найгарячіших монет", () => {
  const inst = (symbol: string, baseCoin: string) => ({ symbol, baseCoin, quoteCoin: "USDT", symbolType: "crypto" as const });
  const tick = (symbol: string, turnover24h: number) => ({ symbol, turnover24h, change24hPct: null, lastPrice: 1 });

  it("бере топ за обігом за добу, а не за капіталізацією", () => {
    const instruments = [inst("BTCUSDT", "BTC"), inst("ETHUSDT", "ETH"), inst("PEPEUSDT", "PEPE")];
    const tickers = [tick("BTCUSDT", 500e6), tick("ETHUSDT", 300e6), tick("PEPEUSDT", 900e6)];
    expect(hotUniverse(tickers, instruments, 2)).toEqual(["PEPEUSDT", "BTCUSDT"]);
  });

  it("стейблкоїни, обгортки й золото не беруться, хоч би який був обіг", () => {
    // Пара USDC/USDT має величезний обіг і нульовий рух: пробою максимуму там не буває.
    const instruments = [inst("USDCUSDT", "USDC"), inst("WBTCUSDT", "WBTC"), inst("XAUTUSDT", "XAUT"), inst("SOLUSDT", "SOL")];
    const tickers = [tick("USDCUSDT", 9e9), tick("WBTCUSDT", 8e9), tick("XAUTUSDT", 7e9), tick("SOLUSDT", 10e6)];
    expect(hotUniverse(tickers, instruments, 5)).toEqual(["SOLUSDT"]);
  });

  it("монета без контракту в списку й монета без обігу відкидаються", () => {
    const instruments = [inst("SOLUSDT", "SOL")];
    const tickers = [tick("SOLUSDT", 0), tick("AAPLUSDT", 100e6)];
    expect(hotUniverse(tickers, instruments, 5)).toEqual([]);
  });

  it("префікс 1000 не ховає стейблкоїн", () => {
    const instruments = [inst("1000USDCUSDT", "1000USDC"), inst("1000PEPEUSDT", "1000PEPE")];
    const tickers = [tick("1000USDCUSDT", 9e9), tick("1000PEPEUSDT", 50e6)];
    expect(hotUniverse(tickers, instruments, 5)).toEqual(["1000PEPEUSDT"]);
  });
});
