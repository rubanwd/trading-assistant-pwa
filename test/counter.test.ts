import { describe, expect, it } from "vitest";
import { COUNTER_DEFAULTS, COUNTER_KEYS, counterConfig, type CounterConfig } from "../src/shared/bots";
import { validateSettings } from "../src/shared/settings";
import {
  counterFeatures,
  counterLevel,
  counterLiq,
  counterPnlPct,
  counterRoiPct,
  counterSide,
  counterStop,
  counterTarget,
  needsAdd,
  planCounterCycle,
  sideAllowed,
  replayCounter,
  type CounterFeatures,
  type CounterOrder,
  type CounterPosition,
} from "../src/worker/bots/counter";
import type { Candle } from "../src/worker/market/types";

const HOUR = 3_600_000;
const M15 = 900_000;
const T0 = Date.parse("2026-01-01T00:00:00Z");
const cfg = COUNTER_DEFAULTS;
/** Перші правила: обидва боки. Стартово бот бере лише лонги, тож перевірки обох боків задають sides явно. */
const bothSides: CounterConfig = { ...COUNTER_DEFAULTS, sides: "both" };

/** Свічка 15m з указаним діапазоном. */
const m15 = (i: number, low: number, high: number, close = (low + high) / 2): Candle => ({
  openTime: T0 + i * M15,
  closeTime: T0 + (i + 1) * M15 - 1,
  open: (low + high) / 2,
  high,
  low,
  close,
  volume: 1,
});

/** Ознаки монети вручну: усе, що потрібно рівням і плану. */
const feat = (over: Partial<CounterFeatures> & Pick<CounterFeatures, "symbol" | "price" | "ema20">): CounterFeatures => ({
  atr: 1,
  atrPct: 1,
  rsi: 50,
  volRatio: 1,
  change24hPct: 0,
  trend4h: null,
  above200: null,
  score: 1,
  closedAt: T0,
  profile: null,
  highs: [],
  lows: [],
  ...over,
});

/** Монети для плану години: два шорти (вище EMA20) і три лонги, у порядку сили руху. */
const mixed = (): CounterFeatures[] => [
  feat({ symbol: "AUSDT", price: 104, ema20: 100, score: 5 }),
  feat({ symbol: "BUSDT", price: 96, ema20: 100, score: 4 }),
  feat({ symbol: "CUSDT", price: 102, ema20: 100, score: 3 }),
  feat({ symbol: "DUSDT", price: 98, ema20: 100, score: 2 }),
  feat({ symbol: "EUSDT", price: 99, ema20: 100, score: 1 }),
];

describe("налаштування Counter Trend", () => {
  it("стартові значення — правила користувача: 4 частини, плече 5, тейк 10%, добір на −20%", () => {
    expect(cfg).toMatchObject({ parts: 4, pickN: 4, leverage: 5, takePct: 10, addLossPct: 20, addTakePct: 1, maxAdds: 1, topN: 50 });
    // Стоп додано пізніше: він стоїть за порогом добору, щоб добір устигав спрацювати.
    expect(cfg.stopPct).toBe(25);
    expect(cfg.stopPct).toBeGreaterThan(cfg.addLossPct);
    // Два значення змінено за бектестом: лише лонги й горизонт 24 год замість 4 (COUNTER_DEFAULTS пояснює, чому).
    expect(cfg.sides).toBe("long");
    expect(cfg.maxHoldHours).toBe(24);
  });

  it("sides бере лише відоме значення", () => {
    expect(counterConfig({ [COUNTER_KEYS.sides]: "both" }).sides).toBe("both");
    expect(counterConfig({ [COUNTER_KEYS.sides]: "short" }).sides).toBe("short");
    expect(counterConfig({ [COUNTER_KEYS.sides]: "усі" }).sides).toBe(cfg.sides);
    expect(counterConfig({}).sides).toBe(cfg.sides);
  });

  it("ліміток не більше, ніж частин капіталу, а доборів — ніж вільних частин", () => {
    const c = counterConfig({ [COUNTER_KEYS.parts]: 2, [COUNTER_KEYS.pickN]: 8, [COUNTER_KEYS.maxAdds]: 7 });
    expect(c.pickN).toBe(2);
    expect(c.maxAdds).toBe(1);
  });

  it("непридатне значення замінюється стартовим", () => {
    expect(counterConfig({ [COUNTER_KEYS.leverage]: 999, [COUNTER_KEYS.takePct]: "багато" })).toEqual(cfg);
  });

  it("усі ключі бота є у схемі налаштувань", () => {
    const bad = validateSettings(Object.fromEntries(Object.entries(COUNTER_KEYS).map(([f, k]) => [k, cfg[f as keyof CounterConfig]])));
    expect(bad.errors).toEqual({});
  });
});

describe("тейк, ліквідація й облік", () => {
  it("тейк 10% від суми позиції при плечі 5 — це рух ціни на 2%", () => {
    expect(counterTarget(100, "long", 10, 5)).toBeCloseTo(102, 6);
    expect(counterTarget(100, "short", 10, 5)).toBeCloseTo(98, 6);
    expect(counterTarget(100, "long", 1, 5)).toBeCloseTo(100.2, 6);
  });

  it("ліквідація при плечі 5 — рух на 19.5% проти позиції (1/плече мінус підтримуюча маржа)", () => {
    expect(counterLiq(100, "long", 5)).toBeCloseTo(80.5, 6);
    expect(counterLiq(100, "short", 5)).toBeCloseTo(119.5, 6);
    expect(counterLiq(100, "long", 10)).toBeCloseTo(90.5, 6);
  });

  it("результат рахується і у % суми позиції, і у % капіталу бота", () => {
    const p = { side: "long" as const, entry: 100, leverage: 5, share: 0.25 };
    expect(counterRoiPct(p, 102)).toBeCloseTo(10, 6);
    expect(counterPnlPct(p, 102)).toBeCloseTo(2.5, 6);
    expect(counterRoiPct({ ...p, side: "short" }, 102)).toBeCloseTo(-10, 6);
  });
});

describe("бік і ціна лімітки", () => {
  it("бот входить проти руху монети: вище EMA20 — шорт, нижче — лонг", () => {
    expect(counterSide({ price: 101, ema20: 100 })).toBe("short");
    expect(counterSide({ price: 99, ema20: 100 })).toBe("long");
  });

  it("без профілю й рівнів лімітка стоїть на мінімальній відстані, відсунутій силою тренду", () => {
    // Ціна на 4 ATR вище EMA20: 4 × trendFactor 0.5 = 2 ATR, це більше за minEntryAtr 1.
    const f = feat({ symbol: "AAAUSDT", price: 104, ema20: 100, atr: 1 });
    const level = counterLevel(f, "short", cfg)!;
    expect(level.basis).toBe("trend");
    expect(level.entry).toBeCloseTo(106, 6);
    expect(level.offsetAtr).toBe(2);
  });

  it("лімітка стає на смугу профілю з найбільшим обсягом у смузі відстаней", () => {
    // Профіль 96…104 на 8 смуг: найбільший обсяг на 97.5, але він далі за maxEntryAtr? ні, 2.5 ATR — у смузі.
    const f = feat({
      symbol: "AAAUSDT",
      price: 100,
      ema20: 100,
      atr: 1,
      profile: { low: 96, high: 104, step: 1, bins: [1, 9, 2, 3, 1, 1, 1, 1], total: 19, pocIndex: 1, poc: 97.5, vah: 99, val: 97, valueShare: 0.7 },
    });
    const level = counterLevel(f, "long", cfg)!;
    expect(level.basis).toBe("profile");
    expect(level.entry).toBeCloseTo(97.5, 6);
    expect(level.volumeShare).toBeCloseTo(9 / 19, 3);
  });

  it("смуги профілю поза межами відстані не беруться — лишається підтримка з екстремумів", () => {
    const f = feat({
      symbol: "AAAUSDT",
      price: 100,
      ema20: 100,
      atr: 1,
      // Найбільший обсяг на 99.5 (ближче за minEntryAtr) і на 90.5 (далі за maxEntryAtr).
      profile: { low: 90, high: 100, step: 1, bins: [9, 1, 1, 1, 1, 1, 1, 1, 1, 9], total: 26, pocIndex: 0, poc: 90.5, vah: 100, val: 90, valueShare: 0.7 },
      lows: [98.5, 97],
    });
    const level = counterLevel(f, "long", cfg)!;
    expect(level.basis).toBe("level");
    // З двох підтримок у смузі береться глибша: ціна радше дійде до неї, перш ніж розвернутись.
    expect(level.entry).toBe(97);
  });

  it("план години: pickN найрухливіших монет, по одній лімітці проти тренду", () => {
    const plan = planCounterCycle(mixed(), bothSides);
    expect(plan.chosen).toEqual(["AUSDT", "BUSDT", "CUSDT", "DUSDT"]);
    expect(plan.orders.map((o) => o.side)).toEqual(["short", "long", "short", "long"]);
    expect(plan.orders[0]!.entry).toBeGreaterThan(104);
    expect(plan.orders[1]!.entry).toBeLessThan(96);
    expect(plan.orders[0]!.target).toBeCloseTo(plan.orders[0]!.entry * 0.98, 6);
  });

  it("sides = long: монети вище EMA20 пропускаються, порядок за балом руху лишається", () => {
    const plan = planCounterCycle(mixed(), cfg);
    expect(cfg.sides).toBe("long");
    expect(plan.orders.map((o) => o.side)).toEqual(["long", "long", "long"]);
    // Беруться лонги в порядку сили руху, а не перші чотири монети списку.
    expect(plan.chosen).toEqual(["BUSDT", "DUSDT", "EUSDT"]);
    expect(plan.skipped).toEqual([
      { symbol: "AUSDT", reason: "side" },
      { symbol: "CUSDT", reason: "side" },
    ]);
  });

  it("sides = short: лишаються лише монети вище EMA20", () => {
    const plan = planCounterCycle(mixed(), { ...cfg, sides: "short" });
    expect(plan.chosen).toEqual(["AUSDT", "CUSDT"]);
    expect(plan.orders.map((o) => o.side)).toEqual(["short", "short"]);
    expect(plan.skipped.map((x) => x.symbol)).toEqual(["BUSDT", "DUSDT", "EUSDT"]);
  });

  it("sideAllowed: both пускає обидва боки", () => {
    expect(sideAllowed("long", { sides: "both" })).toBe(true);
    expect(sideAllowed("short", { sides: "both" })).toBe(true);
    expect(sideAllowed("short", { sides: "long" })).toBe(false);
    expect(sideAllowed("long", { sides: "short" })).toBe(false);
  });
});

const order = (over: Partial<CounterOrder> & Pick<CounterOrder, "id" | "symbol" | "side" | "entry">): CounterOrder => ({
  kind: "entry",
  placedAt: T0,
  expiresAt: T0 + HOUR,
  rank: 1,
  ...over,
});

describe("паперове виконання", () => {
  const orders = [
    order({ id: 1, symbol: "AUSDT", side: "long", entry: 98, rank: 1 }),
    order({ id: 2, symbol: "BUSDT", side: "short", entry: 102, rank: 2 }),
  ];

  it("перша виконана лімітка відкриває позицію і скасовує решту", () => {
    const candles = new Map<string, Candle[]>([
      ["AUSDT", [m15(0, 99, 100), m15(1, 97.5, 99)]],
      ["BUSDT", [m15(0, 100, 101), m15(1, 101, 103)]],
    ]);
    const r = replayCounter({ orders, position: null, candles, now: T0 + HOUR, cfg });
    expect(r.events.map((e) => e.type)).toEqual(["fill", "cancel"]);
    expect(r.position).toMatchObject({ symbol: "AUSDT", side: "long", entry: 98, share: 0.25, adds: 0 });
    expect(r.position!.target).toBeCloseTo(99.96, 6);
    // Стоп ставиться одразу: 45% від суми позиції — це 9% ціни при плечі 5.
    expect(r.position!.stop).toBeCloseTo(98 * 0.95, 6);
    expect(r.pending).toEqual([]);
  });

  it("лімітка не виконується, поки ціна її не пройшла, і знімається після свого часу", () => {
    const candles = new Map<string, Candle[]>([["AUSDT", [m15(0, 98, 100)]], ["BUSDT", []]]);
    const r = replayCounter({ orders, position: null, candles, now: T0 + M15, cfg });
    expect(r.events).toEqual([]);
    expect(r.pending).toHaveLength(2);
  });

  it("тейк закриває позицію, а у свічці входу він ще не зараховується", () => {
    // Свічка входу одразу сягає тейка: за правилом вона рахує лише ліквідацію.
    const candles = new Map<string, Candle[]>([["AUSDT", [m15(0, 97, 100.5), m15(1, 99, 100.5)]]]);
    const r = replayCounter({ orders: [orders[0]!], position: null, candles, now: T0 + HOUR, cfg });
    const close = r.events.find((e) => e.type === "close");
    expect(close).toMatchObject({ reason: "target", price: 99.96 });
    expect(close!.at).toBe(T0 + 2 * M15 - 1);
    expect(r.position).toBeNull();
  });

  it("ліквідація закриває позицію, коли стопа немає (stopPct = 0)", () => {
    const pos: CounterPosition = { symbol: "AUSDT", side: "long", share: 0.25, leverage: 5, entry: 100, target: 102, stop: null, liq: counterLiq(100, "long", 5), adds: 0, filledAt: T0 };
    const candles = new Map<string, Candle[]>([["AUSDT", [m15(1, 80, 95)]]]);
    const r = replayCounter({ orders: [], position: pos, candles, now: T0 + HOUR, cfg });
    expect(r.events[0]).toMatchObject({ type: "close", reason: "liquidation", price: 80.5 });
    expect(counterPnlPct({ ...pos, entry: 100 }, 80.5)).toBeCloseTo(-24.375, 3);
  });

  it("добір усереднює вхід і переставляє тейк на 1% від суми позиції", () => {
    const pos: CounterPosition = { symbol: "AUSDT", side: "long", share: 0.25, leverage: 5, entry: 100, target: 102, stop: 95, liq: 80.5, adds: 0, filledAt: T0 };
    const add = order({ id: 9, symbol: "AUSDT", side: "long", entry: 96, kind: "add", placedAt: T0 + HOUR, expiresAt: null });
    const candles = new Map<string, Candle[]>([["AUSDT", [m15(4, 95.5, 97), m15(5, 97.5, 98.2)]]]);
    const r = replayCounter({ orders: [add], position: pos, candles, now: T0 + 2 * HOUR, cfg });
    // Середній вхід (100 + 96) / 2 = 98, новий тейк — 1% від суми позиції, тобто 0.2% ціни.
    expect(r.events[0]).toMatchObject({ type: "add", entry: 98, share: 0.5 });
    expect((r.events[0] as { target: number }).target).toBeCloseTo(98.196, 3);
    // Друга свічка проходить новий тейк: позиція виходить майже в нуль замість −20%.
    expect(r.events[1]).toMatchObject({ type: "close", reason: "target", price: 98.196 });
    expect(counterPnlPct({ side: "long", entry: 98, leverage: 5, share: 0.5 }, 98.196)).toBeCloseTo(0.5, 3);
    expect(r.position).toBeNull();
  });

  it("позиція в плюсі закривається за ринком через maxHoldHours, у мінусі — лишається", () => {
    const pos: CounterPosition = { symbol: "AUSDT", side: "long", share: 0.25, leverage: 5, entry: 100, target: 102, stop: 95, liq: 80.5, adds: 0, filledAt: T0 };
    // Горизонт задано явно: стартові 24 год перевіряються в налаштуваннях, а тут — сам механізм виходу.
    const short4: CounterConfig = { ...cfg, maxHoldHours: 4 };
    // Остання свічка п'ятої години (позиція живе 4 год), закриття вище входу.
    const win = new Map<string, Candle[]>([["AUSDT", [m15(19, 100, 101, 100.5)]]]);
    const r = replayCounter({ orders: [], position: pos, candles: win, now: T0 + 5 * HOUR, cfg: short4 });
    expect(r.events[0]).toMatchObject({ type: "close", reason: "timeout", price: 100.5 });
    const lose = new Map<string, Candle[]>([["AUSDT", [m15(19, 98, 99, 98.5)]]]);
    expect(replayCounter({ orders: [], position: pos, candles: lose, now: T0 + 5 * HOUR, cfg: short4 }).position).not.toBeNull();
    // З горизонтом 24 год та сама позиція у плюсі ще живе.
    expect(replayCounter({ orders: [], position: pos, candles: win, now: T0 + 5 * HOUR, cfg }).position).not.toBeNull();
  });

  it("пораховані свічки другий раз не рахуються", () => {
    const pos: CounterPosition = { symbol: "AUSDT", side: "long", share: 0.5, leverage: 5, entry: 98, target: 98.196, stop: 93.1, liq: 78.89, adds: 1, filledAt: T0 };
    // Стара свічка сягала 99 — це вище нового тейка, але вона вже пройдена.
    const candles = new Map<string, Candle[]>([["AUSDT", [m15(1, 97, 99), m15(2, 97, 98)]]]);
    const r = replayCounter({ orders: [], position: pos, candles, now: T0 + HOUR, cfg, trackedTo: T0 + 2 * M15 - 1 });
    expect(r.events).toEqual([]);
    expect(r.trackedTo).toBe(T0 + 3 * M15 - 1);
  });

  it("стоп закриває позицію на −25% суми позиції, а у свічці входу ще ні", () => {
    // Свічка входу одразу падає нижче стопа: за правилом вона рахує лише ліквідацію.
    const candles = new Map<string, Candle[]>([["AUSDT", [m15(0, 85, 100), m15(1, 85, 99)]]]);
    const r = replayCounter({ orders: [orders[0]!], position: null, candles, now: T0 + HOUR, cfg });
    const close = r.events.find((e) => e.type === "close");
    expect(close).toMatchObject({ reason: "stop", price: 93.1 });
    expect(close!.at).toBe(T0 + 2 * M15 - 1);
    // Збиток обмежений: чверть маржі однієї частини замість усієї (97.5%) на ліквідації.
    expect(counterPnlPct({ side: "long", entry: 98, leverage: 5, share: 0.25 }, 93.1)).toBeCloseTo(-6.25, 2);
    expect(r.position).toBeNull();
  });

  it("добір спрацьовує раніше за стоп, бо він ближче до входу, і переносить стоп", () => {
    const pos: CounterPosition = { symbol: "AUSDT", side: "long", share: 0.25, leverage: 5, entry: 100, target: 102, stop: 95, liq: 80.5, adds: 0, filledAt: T0 };
    const add = order({ id: 9, symbol: "AUSDT", side: "long", entry: 96, kind: "add", placedAt: T0 + HOUR, expiresAt: null });
    // Свічка проходить і добір (96), і старий стоп (95): першим має бути добір, бо він ближче до входу.
    const candles = new Map<string, Candle[]>([["AUSDT", [m15(4, 94.5, 97)]]]);
    const r = replayCounter({ orders: [add], position: pos, candles, now: T0 + 2 * HOUR, cfg });
    expect(r.events.map((e) => e.type)).toEqual(["add"]);
    // Новий стоп — від середнього входу 98, а не від старого.
    expect(r.position!.stop).toBeCloseTo(98 * 0.95, 6);
    expect(r.position!.entry).toBe(98);
  });

  it("стоп, тісніший за поріг добору, спрацьовує першим", () => {
    const tight: CounterConfig = { ...cfg, stopPct: 10 };
    const pos: CounterPosition = { symbol: "AUSDT", side: "long", share: 0.25, leverage: 5, entry: 100, target: 102, stop: counterStop(100, "long", 10, 5), liq: 80.5, adds: 0, filledAt: T0 };
    const add = order({ id: 9, symbol: "AUSDT", side: "long", entry: 96, kind: "add", placedAt: T0 + HOUR, expiresAt: null });
    const candles = new Map<string, Candle[]>([["AUSDT", [m15(4, 95, 99)]]]);
    const r = replayCounter({ orders: [add], position: pos, candles, now: T0 + 2 * HOUR, cfg: tight });
    expect(r.events[0]).toMatchObject({ type: "close", reason: "stop", price: 98 });
    // Добір знімається разом із позицією.
    expect(r.events[1]).toMatchObject({ type: "cancel", orderId: 9 });
  });

  it("ліквідація має перевагу над стопом", () => {
    const pos: CounterPosition = { symbol: "AUSDT", side: "long", share: 0.25, leverage: 5, entry: 100, target: 102, stop: 95, liq: 80.5, adds: 0, filledAt: T0 };
    const candles = new Map<string, Candle[]>([["AUSDT", [m15(1, 80, 95)]]]);
    const r = replayCounter({ orders: [], position: pos, candles, now: T0 + HOUR, cfg });
    expect(r.events[0]).toMatchObject({ type: "close", reason: "liquidation" });
  });
});

describe("ціна стопа", () => {
  it("стоп — це рух ціни на stopPct / плече", () => {
    expect(counterStop(100, "long", 25, 5)).toBe(95);
    expect(counterStop(100, "short", 25, 5)).toBe(105);
    expect(counterStop(100, "long", 45, 5)).toBe(91);
    expect(counterStop(200, "long", 20, 10)).toBe(196);
  });

  it("без стопа й за ціною ліквідації стопа немає", () => {
    expect(counterStop(100, "long", 0, 5)).toBeNull();
    // 95% маржі при плечі 20 — це вже за ліквідацією (90%), тож стоп не спрацює ніколи.
    expect(counterStop(100, "long", 95, 20)).toBeNull();
  });
});

describe("рішення про добір", () => {
  const pos: CounterPosition = { symbol: "AUSDT", side: "long", share: 0.25, leverage: 5, entry: 100, target: 102, stop: 95, liq: 80.5, adds: 0, filledAt: T0 };

  it("добір лише після addAfterHours і від −20% суми позиції", () => {
    expect(needsAdd(pos, 96, T0 + 30 * 60_000, cfg)).toBe(false);
    expect(needsAdd(pos, 97, T0 + HOUR, cfg)).toBe(false);
    expect(needsAdd(pos, 96, T0 + HOUR, cfg)).toBe(true);
  });

  it("більше доборів, ніж дозволено, бот не робить", () => {
    expect(needsAdd({ ...pos, adds: 1, share: 0.5, entry: 98 }, 94, T0 + 2 * HOUR, cfg)).toBe(false);
    expect(needsAdd({ ...pos, adds: 1, share: 0.5, entry: 98 }, 94, T0 + 2 * HOUR, { ...cfg, maxAdds: 2 })).toBe(true);
  });
});

describe("ознаки монети", () => {
  it("рівні підтримки й опору беруться з екстремумів вікна", () => {
    const wave = [100, 101, 102, 103, 102, 101, 100, 99, 98, 97, 98, 99, 100, 101, 102, 103, 104, 103, 102, 101, 100, 99, 98, 99, 100, 101, 102, 103, 104, 105];
    const closes = [...wave, ...wave];
    const h1: Candle[] = closes.map((v, i) => ({ openTime: T0 + i * HOUR, closeTime: T0 + (i + 1) * HOUR - 1, open: v, high: v + 0.3, low: v - 0.3, close: v, volume: 10 }));
    const f = counterFeatures("AUSDT", h1, null, { profileHours: 240, bins: 20 })!;
    expect(f.symbol).toBe("AUSDT");
    expect(f.highs.length).toBeGreaterThan(0);
    expect(f.lows.length).toBeGreaterThan(0);
    // Локальний мінімум ряду — 97 (з low 96.7), локальний максимум — 104.3.
    expect(f.lows).toContain(96.7);
    expect(f.highs).toContain(104.3);
    expect(f.profile).not.toBeNull();
  });
});
