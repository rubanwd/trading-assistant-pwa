import { describe, expect, it } from "vitest";
import { simulateProfile, profileHours, profileReport, CYCLE_DELAY_MS } from "../src/backtest/profile";
import type { SymbolCandles } from "../src/backtest/simulate";
import { PROFILE_DEFAULTS, profileConfig, PROFILE_KEYS } from "../src/shared/bots";
import { validateSettings } from "../src/shared/settings";
import { planProfileCycle, profileFeatures, profileFillMode, profileOrders, rankProfile, volumeProfile, type ProfileFeatures } from "../src/worker/bots/profile";
import type { Candle } from "../src/worker/market/types";

const HOUR = 3_600_000;
const M15 = 900_000;
const DAY = 24 * HOUR;
const T0 = Date.parse("2026-01-01T00:00:00Z");

/** Свічка з рівними high/low (вся на одному рівні ціни) або з указаним діапазоном. */
const at = (price: number, i: number, volume = 1): Candle => ({ openTime: T0 + i * HOUR, closeTime: T0 + (i + 1) * HOUR - 1, open: price, high: price, low: price, close: price, volume });
const span = (low: number, high: number, i: number, volume = 1): Candle => ({ openTime: T0 + i * HOUR, closeTime: T0 + (i + 1) * HOUR - 1, open: low, high, low, close: (low + high) / 2, volume });

describe("профіль обсягу", () => {
  it("обсяг свічки розкладається рівномірно по смугах її діапазону", () => {
    const p = volumeProfile([span(100, 110, 0), at(100, 1, 0.000001)], 10, 70)!;
    expect(p.low).toBe(100);
    expect(p.high).toBe(110);
    expect(p.step).toBeCloseTo(1, 10);
    // Одна свічка на весь діапазон: усі смуги майже рівні (друга свічка потрібна лише як дрібний «якір» низу).
    for (const v of p.bins.slice(1)) expect(v).toBeCloseTo(p.bins[1]!, 6);
  });

  it("POC — смуга з найбільшим обсягом, зона вартості росте в бік більшого сусіда", () => {
    const candles = [at(100, 0), at(100.5, 1), at(101.5, 2), at(101.5, 3), at(101.5, 4), at(101.5, 5), at(101.5, 6), at(102.5, 7), at(102.5, 8), at(102.5, 9), at(103.5, 10), at(104, 11)];
    const p = volumeProfile(candles, 4, 70)!;
    expect(p.pocIndex).toBe(1);
    expect(p.poc).toBeCloseTo(101.5, 6);
    // 70% набирається смугами 1–3: спершу додається верхній сусід (більший), потім ще один верхній.
    expect(p.val).toBeCloseTo(101, 6);
    expect(p.vah).toBeCloseTo(104, 6);
    expect(p.valueShare).toBeGreaterThanOrEqual(0.7);
  });

  it("без руху ціни або з однією свічкою профілю немає", () => {
    expect(volumeProfile([at(100, 0), at(100, 1)], 10, 70)).toBeNull();
    expect(volumeProfile([span(100, 110, 0)], 10, 70)).toBeNull();
  });

  it("частка обсягу в зоні не менша за задану, а ширша зона накриває більше", () => {
    const candles = Array.from({ length: 60 }, (_, i) => span(100 - (i % 7), 102 + (i % 5), i));
    const narrow = volumeProfile(candles, 40, 60)!;
    const wide = volumeProfile(candles, 40, 90)!;
    expect(narrow.valueShare).toBeGreaterThanOrEqual(0.6);
    expect(wide.valueShare).toBeGreaterThanOrEqual(0.9);
    expect(wide.vah - wide.val).toBeGreaterThanOrEqual(narrow.vah - narrow.val);
  });
});

describe("ознаки монети", () => {
  /** 240 годин у діапазоні 95…105 з піком обсягу на 100, далі ціна виходить нагору. */
  const window = (lastClose: number): Candle[] => [
    ...Array.from({ length: 200 }, (_, i) => span(99, 101, i, 10)),
    ...Array.from({ length: 39 }, (_, i) => span(95, 105, 200 + i, 1)),
    span(Math.min(lastClose, 99), Math.max(lastClose, 101), 239, 1),
  ];

  it("рівні, зона й відстань до краю рахуються в ATR", () => {
    const f = profileFeatures("BTCUSDT", window(100), null, { profileHours: 240, bins: 50, valueAreaPct: 70 })!;
    expect(f.profile.poc).toBeGreaterThan(99);
    expect(f.profile.poc).toBeLessThan(101);
    expect(f.zone).toBe("inside");
    expect(f.balance).toBeGreaterThan(0);
    expect(f.balance).toBeLessThanOrEqual(1);
    expect(f.edgeAtr).toBeGreaterThanOrEqual(0);
  });

  it("свічок замало — ознак немає", () => {
    expect(profileFeatures("BTCUSDT", window(100).slice(0, 20), null, { profileHours: 240, bins: 50, valueAreaPct: 70 })).toBeNull();
  });

  it("монети впорядковуються за близькістю краю зони", () => {
    const mk = (symbol: string, edgeAtr: number, balance: number) => ({ ...feat(), symbol, edgeAtr, balance });
    const order = rankProfile([mk("A", 2, 0.5), mk("B", 0.3, 0.9), mk("C", 1, 0.2)]).map((f) => f.symbol);
    expect(order).toEqual(["B", "C", "A"]);
    expect(rankProfile([mk("A", 2, 0.5), mk("B", 0.3, 0.9), mk("C", 1, 0.2)], "balance").map((f) => f.symbol)).toEqual(["C", "A", "B"]);
  });
});

/** Монета з рівнями: ціна 100, ATR 2, зона 98…102, POC 100. */
const feat = (over: Partial<ProfileFeatures> = {}): ProfileFeatures => ({
  symbol: "BTCUSDT",
  price: 100,
  closedAt: T0,
  atr: 2,
  atrPct: 2,
  ema20: 100,
  rsi: 50,
  profile: { low: 90, high: 110, step: 0.4, bins: [], total: 1, pocIndex: 25, poc: 100, vah: 102, val: 98, valueShare: 0.7 },
  zone: "inside",
  vaWidthAtr: 2,
  balance: 0.4,
  edgeAtr: 1,
  pocAtr: 0,
  trend4h: null,
  above200: null,
  ...over,
});

describe("ордери на рівнях профілю", () => {
  const breakCfg = { ...PROFILE_DEFAULTS, entryMode: "break" as const, stopAtr: 2, targetR: 3 };
  const fadeCfg = { ...PROFILE_DEFAULTS, entryMode: "fade" as const, stopAtr: 1, minTargetR: 0.5 };

  it("break: стоп-ордер лонга на верхній межі зони, шорта — на нижній", () => {
    const { orders } = profileOrders(feat(), "neutral", breakCfg);
    const long = orders.find((o) => o.side === "long")!;
    const short = orders.find((o) => o.side === "short")!;
    expect(long.entry).toBe(102);
    expect(long.stop).toBe(98);
    expect(long.target).toBe(114);
    expect(long.targetR).toBe(3);
    expect(short.entry).toBe(98);
    expect(short.stop).toBe(102);
    expect(short.target).toBe(86);
  });

  it("fade: лімітка лонга на нижній межі, тейк — POC, а R залежить від профілю", () => {
    const { orders } = profileOrders(feat(), "neutral", fadeCfg);
    const long = orders.find((o) => o.side === "long")!;
    expect(long.entry).toBe(98);
    expect(long.stop).toBe(96);
    expect(long.target).toBe(100);
    expect(long.targetR).toBe(1);
    expect(orders.find((o) => o.side === "short")!.entry).toBe(102);
  });

  it("рівень не з того боку від ціни — ордера немає", () => {
    // Ціна вище зони: стоп-ордер лонга стояв би під ціною (VAH уже пройдено), а лімітка шорта — теж під нею.
    const above = feat({ price: 103, zone: "above" });
    const wideEdge = { maxEdgeAtr: 6 };
    expect(profileOrders(above, "neutral", { ...breakCfg, ...wideEdge }).orders.map((o) => o.side)).toEqual(["short"]);
    expect(profileOrders(above, "neutral", { ...fadeCfg, ...wideEdge }).orders.map((o) => o.side)).toEqual(["long"]);
    expect(profileOrders(above, "neutral", { ...breakCfg, ...wideEdge }).skipped).toEqual([{ side: "long", reason: "side" }]);
  });

  it("край задалеко — ордера немає", () => {
    const far = feat({ profile: { ...feat().profile, vah: 110, val: 90 } });
    expect(profileOrders(far, "neutral", { ...breakCfg, maxEdgeAtr: 1.5 }).orders).toHaveLength(0);
    expect(profileOrders(far, "neutral", { ...breakCfg, maxEdgeAtr: 1.5 }).skipped.every((s) => s.reason === "far")).toBe(true);
    expect(profileOrders(far, "neutral", { ...breakCfg, maxEdgeAtr: 6 }).orders).toHaveLength(2);
  });

  it("fade: тейк на POC, що дає менше minTargetR, пропускається", () => {
    const flatPoc = feat({ profile: { ...feat().profile, poc: 98.5 } });
    const { orders, skipped } = profileOrders(flatPoc, "neutral", { ...fadeCfg, minTargetR: 0.5 });
    expect(orders.map((o) => o.side)).toEqual(["short"]);
    expect(skipped).toEqual([{ side: "long", reason: "target" }]);
  });

  it("стоп не ближче minStopPct від входу", () => {
    const tight = feat({ atr: 0.01 });
    const long = profileOrders(tight, "neutral", { ...breakCfg, minStopPct: 1, maxEdgeAtr: 300 }).orders.find((o) => o.side === "long")!;
    expect(Math.abs(long.entry - long.stop)).toBeCloseTo(long.entry * 0.01, 6);
  });
});

describe("план години", () => {
  const cfg = { ...PROFILE_DEFAULTS, entryMode: "break" as const, pickN: 2, maxPositions: 3, stopAtr: 2 };
  const coins = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT"].map((symbol, i) => feat({ symbol, edgeAtr: 0.2 * (i + 1) }));

  it("беруться pickN монет із найближчим краєм", () => {
    const plan = planProfileCycle(coins, [], cfg);
    expect(plan.chosen).toEqual(["BTCUSDT", "ETHUSDT"]);
    expect(plan.orders).toHaveLength(3);
    expect(plan.skipped.filter((s) => s.reason === "slots")).toHaveLength(1);
  });

  it("по монеті з позицією в той самий бік нового ордера немає", () => {
    const plan = planProfileCycle(coins, [{ symbol: "BTCUSDT", side: "long" }], cfg);
    expect(plan.orders.some((o) => o.symbol === "BTCUSDT" && o.side === "long")).toBe(false);
    expect(plan.skipped).toContainEqual({ symbol: "BTCUSDT", side: "long", reason: "position" });
  });

  it("монета з надто широкою зоною вартості пропускається", () => {
    const wide = coins.map((f, i) => (i === 0 ? { ...f, balance: 0.95 } : f));
    const plan = planProfileCycle(wide, [], { ...cfg, balanceMax: 0.7 });
    expect(plan.chosen).not.toContain("BTCUSDT");
    expect(plan.skipped).toContainEqual({ symbol: "BTCUSDT", side: "long", reason: "imbalance" });
    expect(planProfileCycle(wide, [], { ...cfg, balanceMax: 0 }).chosen).toContain("BTCUSDT");
  });

  it("фільтр «лише в бік руху»: нижче EMA20 лише шорт", () => {
    const below = coins.map((f) => ({ ...f, ema20: 101 }));
    const plan = planProfileCycle(below, [], { ...cfg, trendOnly: true });
    expect(plan.orders.every((o) => o.side === "short")).toBe(true);
  });

  it("ринок без напрямку з фільтром — ордерів немає", () => {
    const plan = planProfileCycle(coins, [], { ...cfg, skipNeutral: true });
    expect(plan.bias).toBe("neutral");
    expect(plan.idle).toBe("neutral");
    expect(plan.orders).toHaveLength(0);
  });

  it("режим виконання: fade — лімітка, break — стоп-ордер", () => {
    expect(profileFillMode("fade")).toBe("fade");
    expect(profileFillMode("break")).toBe("breakout");
  });
});

describe("налаштування бота", () => {
  it("непридатні значення замінюються стартовими", () => {
    expect(profileConfig({})).toEqual(PROFILE_DEFAULTS);
    expect(profileConfig({ [PROFILE_KEYS.bins]: 1000, [PROFILE_KEYS.entryMode]: "nope" })).toEqual(PROFILE_DEFAULTS);
    const cfg = profileConfig({ [PROFILE_KEYS.entryMode]: "fade", [PROFILE_KEYS.stopAtr]: 1.5, [PROFILE_KEYS.trendOnly]: "on" });
    expect(cfg).toMatchObject({ entryMode: "fade", stopAtr: 1.5, trendOnly: true });
  });

  it("схема налаштувань приймає ключі бота й відкидає чужі значення", () => {
    const good = validateSettings({ [PROFILE_KEYS.valueAreaPct]: 80, [PROFILE_KEYS.entryMode]: "break" });
    expect(good.errors).toEqual({});
    const bad = validateSettings({ [PROFILE_KEYS.valueAreaPct]: 5, [PROFILE_KEYS.entryMode]: "rotate" });
    expect(Object.keys(bad.errors)).toHaveLength(2);
  });
});

// ── Бектест ────────────────────────────────────────────────────────────────

/** Детермінований ряд 15m: випадкове блукання з різкими рухами. */
function walk(seed: number, days: number, start = 100): Candle[] {
  let s = seed;
  const rand = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const out: Candle[] = [];
  let price = start;
  for (let i = 0; i < (days * DAY) / M15; i++) {
    const shock = rand() < 0.01 ? (rand() - 0.5) * 0.06 : 0;
    const open = price;
    const close = open * (1 + (rand() - 0.5) * 0.008 + shock);
    out.push({
      openTime: T0 + i * M15,
      closeTime: T0 + (i + 1) * M15 - 1,
      open,
      high: Math.max(open, close) * (1 + rand() * 0.004),
      low: Math.min(open, close) * (1 - rand() * 0.004),
      close,
      volume: 1 + rand(),
    });
    price = close;
  }
  return out;
}

function aggregate(m15: Candle[], step: number): Candle[] {
  const out: Candle[] = [];
  for (const c of m15) {
    const openTime = Math.floor(c.openTime / step) * step;
    const cur = out[out.length - 1];
    if (cur && cur.openTime === openTime) {
      cur.high = Math.max(cur.high, c.high);
      cur.low = Math.min(cur.low, c.low);
      cur.close = c.close;
      cur.volume += c.volume;
    } else out.push({ ...c, openTime, closeTime: openTime + step - 1 });
  }
  return out;
}

describe("бектест Volume Profile", () => {
  const symbols: SymbolCandles[] = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "DOGEUSDT"].map((symbol, i) => {
    const m15 = walk(i + 11, 60, 100 * (i + 1));
    return { symbol, "15m": m15, "1h": aggregate(m15, HOUR), "4h": aggregate(m15, 4 * HOUR), "1d": [] };
  });
  const from = T0 + 20 * DAY;
  const to = T0 + 59 * DAY;
  const cfg = { ...PROFILE_DEFAULTS, topN: 5, profileHours: 120, maxPositions: 4, maxEdgeAtr: 3 };
  const hours = profileHours(symbols, from, to, cfg);
  const m15 = new Map(symbols.map((s) => [s.symbol, s["15m"]]));
  const orders = simulateProfile(hours, m15, { cfg, fees: { makerPct: 0.02, takerPct: 0.05 }, slippagePct: 0 });

  it("цикл щогодини о :04 і лише по закритих свічках 1h", () => {
    expect(hours[0]!.t % HOUR).toBe(CYCLE_DELAY_MS);
    for (const h of hours.slice(0, 50)) for (const f of h.features) expect(f.closedAt).toBeLessThan(h.t);
  });

  it("ордер виконується лише в свою годину, ліміт позицій не перевищується", () => {
    const filled = orders.filter((o) => o.filledAt !== null);
    expect(filled.length).toBeGreaterThan(10);
    for (const o of filled) {
      expect(o.filledAt!).toBeGreaterThanOrEqual(o.createdAt);
      expect(o.filledAt!).toBeLessThan(o.createdAt + HOUR);
    }
    for (const h of hours) {
      const open = filled.filter((o) => o.filledAt! < h.t && (o.resolvedAt === null || o.resolvedAt >= h.t));
      const placed = orders.filter((o) => o.createdAt === h.t);
      expect(open.length + placed.length).toBeLessThanOrEqual(cfg.maxPositions);
    }
  });

  it("вхід стоп-ордером — у бік виходу з зони вартості, стоп і тейк від нього", () => {
    for (const o of orders) {
      expect(o.side === "long" ? o.entry >= o.vah : o.entry <= o.val).toBe(true);
      expect(o.side === "long" ? o.stop < o.entry && o.target > o.entry : o.stop > o.entry && o.target < o.entry).toBe(true);
    }
  });

  it("звіт: R після комісій і проковзування", () => {
    const rep = profileReport(orders, from, to);
    expect(rep.overall.orders).toBe(orders.length);
    expect(rep.overall.trades).toBe(orders.filter((o) => o.netR !== null).length);
    for (const o of orders.filter((x) => x.netR !== null)) expect(o.netR!).toBeCloseTo(o.resultR! - o.feeR! - o.slipR, 3);
    const slipped = simulateProfile(hours, m15, { cfg, fees: { makerPct: 0.02, takerPct: 0.05 }, slippagePct: 0.05 });
    const sum = (xs: typeof orders) => xs.filter((o) => o.netR !== null).reduce((s, o) => s + o.netR!, 0);
    expect(sum(slipped)).toBeLessThan(sum(orders));
  });
});
