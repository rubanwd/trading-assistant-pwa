import { describe, expect, it } from "vitest";
import { COUNTER_BOT_IDS, COUNTER_DEFAULTS, COUNTER_KEYS, counterCfg, counterConfig, DUAL_DEFAULTS, DUAL_KEYS, dualConfig, type CounterConfig, type DualConfig } from "../src/shared/bots";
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
  needsTimeoutExit,
  planCounterCycle,
  regimeAllows,
  sideAllowed,
  replayCounter,
  counterSlipPct,
  turnoverAllowed,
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
  turnoverM: 1000,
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
  it("стартові значення — правила користувача: плече 5, тейк 10%, добір на −20%", () => {
    // Частин і квитків по 8, а не по 4, як було в першому правилі: на прохання «треба частіше» кількість
    // квитків подвоєно, і parts піднято разом із нею, бо pickN зрізається до parts.
    expect(cfg).toMatchObject({ parts: 8, pickN: 8, leverage: 5, takePct: 10, addLossPct: 20, addTakePct: 1, maxAdds: 1, topN: 50 });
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

  it("частин може бути до 20: 10 частин — це 10% капіталу на позицію", () => {
    // Стеля піднята на прохання користувача саме заради 10%. Перевіряється не лише те, що
    // значення приймається, а й що з нього виходить частка: мовчазне зрізання до стартових 4
    // означало б удвічі з половиною більший розмір, ніж людина поставила.
    expect(counterConfig({ [COUNTER_KEYS.parts]: 10 }).parts).toBe(10);
    expect(counterConfig({ [COUNTER_KEYS.parts]: 20 }).parts).toBe(20);
    expect(counterConfig({ [COUNTER_KEYS.parts]: 21 }).parts).toBe(cfg.parts);
    expect(1 / counterConfig({ [COUNTER_KEYS.parts]: 10 }).parts).toBeCloseTo(0.1, 9);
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
    // Ціна на 4 ATR вище EMA20: 4 × trendFactor 1 = 4 ATR, це більше за minEntryAtr 3.
    const f = feat({ symbol: "AAAUSDT", price: 104, ema20: 100, atr: 1 });
    const level = counterLevel(f, "short", cfg)!;
    expect(level.basis).toBe("trend");
    expect(level.entry).toBeCloseTo(108, 6);
    expect(level.offsetAtr).toBe(4);
  });

  it("слабкий тренд не відсуває лімітку ближче за minEntryAtr", () => {
    // Ціна лише на 1 ATR вище EMA20: 1 × trendFactor 1 менше за minEntryAtr 3, тож діє мінімум.
    const f = feat({ symbol: "AAAUSDT", price: 101, ema20: 100, atr: 1 });
    const level = counterLevel(f, "short", cfg)!;
    expect(level.offsetAtr).toBe(cfg.minEntryAtr);
    expect(level.entry).toBeCloseTo(101 + cfg.minEntryAtr, 6);
  });

  it("тренд, сильніший за стелю, лімітки не дає зовсім", () => {
    // Ціна на 9 ATR вище EMA20: 9 × trendFactor 1 за maxEntryAtr 8, смуга пошуку порожня.
    expect(counterLevel(feat({ symbol: "AAAUSDT", price: 109, ema20: 100, atr: 1 }), "short", cfg)).toBeNull();
  });

  it("лімітка стає на смугу профілю з найбільшим обсягом у смузі відстаней", () => {
    // Профіль 90…98 на 8 смуг: найбільший обсяг на 95.5, тобто за 4.5 ATR від ціни — усередині смуги 3…8 ATR.
    const f = feat({
      symbol: "AAAUSDT",
      price: 100,
      ema20: 100,
      atr: 1,
      profile: { low: 90, high: 98, step: 1, bins: [1, 1, 2, 3, 1, 9, 1, 1], total: 19, pocIndex: 5, poc: 95.5, vah: 97, val: 93, valueShare: 0.7 },
    });
    const level = counterLevel(f, "long", cfg)!;
    expect(level.basis).toBe("profile");
    expect(level.entry).toBeCloseTo(95.5, 6);
    expect(level.volumeShare).toBeCloseTo(9 / 19, 3);
  });

  it("смуги профілю поза межами відстані не беруться — лишається підтримка з екстремумів", () => {
    const f = feat({
      symbol: "AAAUSDT",
      price: 100,
      ema20: 100,
      atr: 1,
      // Найбільший обсяг на 99.5 (ближче за minEntryAtr 3) і на 89.5 (далі за maxEntryAtr 8).
      profile: { low: 89, high: 100, step: 1, bins: [9, 1, 1, 1, 1, 1, 1, 1, 1, 1, 9], total: 27, pocIndex: 0, poc: 89.5, vah: 100, val: 89, valueShare: 0.7 },
      lows: [98.5, 96, 95],
    });
    const level = counterLevel(f, "long", cfg)!;
    expect(level.basis).toBe("level");
    // 98.5 ближче за minEntryAtr і не береться; з двох підтримок у смузі береться глибша:
    // ціна радше дійде до неї, перш ніж розвернутись.
    expect(level.entry).toBe(95);
  });

  it("план години: pickN найрухливіших монет, по одній лімітці проти тренду", () => {
    // pickN тут пришпилено до 4: тест про правило «один квиток на монету в порядку балу», а не про
    // стартове число квитків (воно 8 і перевіряється окремо).
    const plan = planCounterCycle(mixed(), { ...bothSides, pickN: 4 });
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
    const r = replayCounter({ orders, position: null, candles, now: T0 + HOUR, cfg: { ...cfg, parts: 4 } });
    expect(r.events.map((e) => e.type)).toEqual(["fill", "cancel"]);
    // parts 4 у цьому тесті: частка позиції — рівно 1/parts, і на 4 частинах її видно найпростіше.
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
    // Свічка входу одразу сягає тейка: за правилом тейк у ній не зараховується.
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
    const r = replayCounter({ orders: [add], position: pos, candles, now: T0 + 2 * HOUR, cfg: { ...cfg, parts: 4 } });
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
    // Свічка входу одразу падає нижче стопа, але не до ліквідації: за правилом стоп у ній не зараховується.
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
    const r = replayCounter({ orders: [add], position: pos, candles, now: T0 + 2 * HOUR, cfg: { ...cfg, parts: 4 } });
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

  it("стоп випереджає ліквідацію: вона завжди далі за нього", () => {
    // Свічка накриває обидва рівні, але до 80.5 ціна дійшла через 95, тож позицію закриває стоп.
    const pos: CounterPosition = { symbol: "AUSDT", side: "long", share: 0.25, leverage: 5, entry: 100, target: 102, stop: 95, liq: 80.5, adds: 0, filledAt: T0 };
    const candles = new Map<string, Candle[]>([["AUSDT", [m15(1, 80, 95)]]]);
    const r = replayCounter({ orders: [], position: pos, candles, now: T0 + HOUR, cfg });
    expect(r.events[0]).toMatchObject({ type: "close", reason: "stop", price: 95 });
    expect(counterPnlPct(pos, 95)).toBeCloseTo(-6.25, 3);
  });

  it("свічка входу, що дійшла до ліквідації, закривається стопом, а не нею", () => {
    // Вхід 98, стоп 93.1, ліквідація 78.89: свічка входу падає до 78 — на біржі позицію закрив би стоп.
    const candles = new Map<string, Candle[]>([["AUSDT", [m15(0, 78, 100)]]]);
    const r = replayCounter({ orders: [orders[0]!], position: null, candles, now: T0 + HOUR, cfg });
    expect(r.events.map((e) => e.type)).toEqual(["fill", "close"]);
    expect(r.events[1]).toMatchObject({ reason: "stop", price: 93.1 });
    expect(r.position).toBeNull();
  });

  it("без стопа ту саму свічку входу закриває ліквідація", () => {
    const noStop: CounterConfig = { ...cfg, stopPct: 0 };
    const candles = new Map<string, Candle[]>([["AUSDT", [m15(0, 78, 100)]]]);
    const r = replayCounter({ orders: [orders[0]!], position: null, candles, now: T0 + HOUR, cfg: noStop });
    expect(r.events[1]).toMatchObject({ reason: "liquidation", price: 78.89 });
  });

  it("добір не закриває свічку: стоп від нової середньої ціни діє вже в ній", () => {
    const pos: CounterPosition = { symbol: "AUSDT", side: "long", share: 0.25, leverage: 5, entry: 100, target: 102, stop: 95, liq: 80.5, adds: 0, filledAt: T0 };
    const add = order({ id: 9, symbol: "AUSDT", side: "long", entry: 96, kind: "add", placedAt: T0 + HOUR, expiresAt: null });
    // Свічка проходить добір (96), а далі новий стоп (98 × 0.95 = 93.1): і те, і те в одній свічці.
    const candles = new Map<string, Candle[]>([["AUSDT", [m15(4, 92, 97)]]]);
    const r = replayCounter({ orders: [add], position: pos, candles, now: T0 + 2 * HOUR, cfg: { ...cfg, parts: 4 } });
    expect(r.events.map((e) => e.type)).toEqual(["add", "close"]);
    expect(r.events[1]).toMatchObject({ reason: "stop", price: 93.1 });
    expect(r.position).toBeNull();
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

// ── Два молодші боти: Counter Trend Short і Counter Trend Dual ──────────────

/**
 * Монети для сита режиму: BTC задає настрій ринку (тренд 4h і частка монет вище EMA200 4h),
 * решта — два шорти й два лонги за балом руху.
 */
const withMarket = (btcTrend: "up" | "down" | "range", above: boolean): CounterFeatures[] => [
  feat({ symbol: "BTCUSDT", price: 100, ema20: 100, score: 0, trend4h: btcTrend, above200: above }),
  feat({ symbol: "AUSDT", price: 104, ema20: 100, score: 5, above200: above }),
  feat({ symbol: "BUSDT", price: 96, ema20: 100, score: 4, above200: above }),
  feat({ symbol: "CUSDT", price: 102, ema20: 100, score: 3, above200: above }),
  feat({ symbol: "DUSDT", price: 98, ema20: 100, score: 2, above200: above }),
];

describe("налаштування молодших контртрендових ботів", () => {
  it("стартові значення: ті самі правила, що в материнського бота, плюс сито режиму", () => {
    expect(DUAL_DEFAULTS.ctb).toMatchObject({ sides: "long", regime: "market", neutral: "long", maxHoldHours: 24, hardHoldHours: 0 });
    expect(DUAL_DEFAULTS.cts).toMatchObject({ sides: "short", regime: "market", neutral: "both", maxHoldHours: 48, hardHoldHours: 0 });
    expect(DUAL_DEFAULTS.ctd).toMatchObject({ sides: "both", regime: "market", neutral: "long", maxHoldHours: 24, hardHoldHours: 0 });
    // Геометрія виходу лишилась материнською: тейк 25 / стоп 62 на сітці кращі, але це вершина, а не плато.
    for (const id of ["ctb", "cts", "ctd"] as const) {
      expect(DUAL_DEFAULTS[id].takePct).toBe(COUNTER_DEFAULTS.takePct);
      expect(DUAL_DEFAULTS[id].stopPct).toBe(COUNTER_DEFAULTS.stopPct);
      expect(DUAL_DEFAULTS[id].parts).toBe(COUNTER_DEFAULTS.parts);
      expect(DUAL_DEFAULTS[id].leverage).toBe(COUNTER_DEFAULTS.leverage);
    }
  });

  it("«сирі» боти відрізняються від своїх пар рівно одним полем — ситом", () => {
    // У цьому й весь сенс пари: якщо розійдеться щось іще, порівняння на живому ринку нічого не означає.
    expect({ ...counterCfg("csr", {}), regime: "market" }).toEqual(counterCfg("cts", {}));
    expect({ ...counterCfg("cdr", {}), regime: "market" }).toEqual(counterCfg("ctd", {}));
    expect(counterCfg("csr", {}).regime).toBe("off");
    expect(counterCfg("cdr", {}).regime).toBe("off");
    // Парою для Counter Trend Bull є сам Counter Trend, тож третього «сирого» бота немає. Два поля в ctr
    // власні (ширший список і сито обігу — він єдиний торгує реальними грошима), тож їх зводимо до
    // материнських; усе інше має збігатися.
    expect({ ...counterCfg("ctr", {}), regime: "market", topN: COUNTER_DEFAULTS.topN, minTurnoverM: 0 }).toEqual(counterCfg("ctb", {}));
  });

  it("без сита бік відсіює лише положення ціни відносно EMA20", () => {
    const raw = planCounterCycle(withMarket("up", true), { ...counterCfg("cdr", {}), pickN: 4 });
    expect(raw.bias).toBeNull();
    expect(raw.skipped).toEqual([]);
    // Жодна монета не відсіяна настроєм: у бичачому ринку бот так само продає ривки.
    expect(raw.orders.map((o) => o.side)).toEqual(["short", "long", "short", "long"]);
  });

  it("ключі налаштувань у кожного бота свої, схема полів спільна", () => {
    expect(DUAL_KEYS.cts.regime).toBe("cts_regime");
    expect(DUAL_KEYS.ctd.sides).toBe("ctd_sides");
    expect(DUAL_KEYS.ctr.regime).toBe("ctr_regime");
    expect(DUAL_KEYS.ctb.takePct).toBe("ctb_take_pct");
    // Старі ключі Counter Trend лишились тими самими; понад них у схемі родини три сита й три поля виконання.
    for (const [field, key] of Object.entries(COUNTER_KEYS)) expect(DUAL_KEYS.ctr[field as keyof typeof COUNTER_KEYS]).toBe(key);
    expect(DUAL_KEYS.cte.minTurnoverM).toBe("cte_min_turnover_m");
    expect(DUAL_KEYS.ctr.maxEntryPct).toBe("ctr_max_entry_pct");
    expect(counterCfg("ctr", {})).toEqual({ ...COUNTER_DEFAULTS, topN: 80, regime: "off", neutral: "long", hardHoldHours: 0, minTurnoverM: 25, slippagePct: 0, fillDepthPct: 0, maxEntryPct: 10 });
  });

  it("Counter Trend Bull — це Counter Trend плюс сито: у ведмежому ринку лонгів немає", () => {
    const bull = counterCfg("ctb", {});
    expect(planCounterCycle(withMarket("down", false), bull).orders).toEqual([]);
    expect(planCounterCycle(withMarket("up", true), bull).orders.map((o) => o.side)).toEqual(["long", "long"]);
    // Нейтральний ринок лишається за лонгами — інакше бот мовчав би більшість часу.
    expect(planCounterCycle(withMarket("range", true), bull).orders.map((o) => o.side)).toEqual(["long", "long"]);
    // Усе інше в них однакове: різниця рівно в одному полі плюс два власні поля ctr (список і сито обігу).
    expect({ ...bull, regime: "off", topN: 80, minTurnoverM: 25 }).toEqual(counterCfg("ctr", {}));
  });

  it("Counter Trend лишився без сита: у ведмежому ринку він торгує, як торгував", () => {
    const plan = planCounterCycle(withMarket("down", false), counterCfg("ctr", {}));
    expect(plan.bias).toBeNull();
    expect(plan.orders.map((o) => o.side)).toEqual(["long", "long"]);
    expect(plan.skipped.every((x) => x.reason === "side")).toBe(true);
  });

  it("непридатне значення замінюється стартовим, придатне береться", () => {
    const c = dualConfig("ctd", { ctd_regime: "coin", ctd_neutral: "хибне", ctd_hard_hold_hours: 36, ctd_take_pct: 999 });
    expect(c.regime).toBe("coin");
    expect(c.neutral).toBe(DUAL_DEFAULTS.ctd.neutral);
    expect(c.hardHoldHours).toBe(36);
    expect(c.takePct).toBe(DUAL_DEFAULTS.ctd.takePct);
  });

  it("схема налаштувань приймає сита обох ботів і відкидає хибні значення", () => {
    const { values, errors } = validateSettings({ cts_regime: "market", ctd_neutral: "long", ctd_regime: "ніяке", cts_hard_hold_hours: 999 });
    expect(values).toEqual({ cts_regime: "market", ctd_neutral: "long" });
    expect(Object.keys(errors).sort()).toEqual(["ctd_regime", "cts_hard_hold_hours"]);
  });
});

describe("сито режиму", () => {
  const f = (above200: boolean | null) => ({ above200 });

  it("off пускає будь-який бік", () => {
    expect(regimeAllows("short", f(true), "bull", { regime: "off" })).toBe(true);
    expect(regimeAllows("short", f(null), "bull", {})).toBe(true);
  });

  it("market: у бичачому ринку лише лонги, у ведмежому лише шорти", () => {
    expect(regimeAllows("long", f(null), "bull", { regime: "market" })).toBe(true);
    expect(regimeAllows("short", f(null), "bull", { regime: "market" })).toBe(false);
    expect(regimeAllows("short", f(null), "bear", { regime: "market" })).toBe(true);
    expect(regimeAllows("long", f(null), "bear", { regime: "market" })).toBe(false);
  });

  it("нейтральний ринок віддається налаштуванню neutral", () => {
    const at = (neutral: "both" | "long" | "short" | "none", side: "long" | "short") => regimeAllows(side, f(null), "neutral", { regime: "market", neutral });
    expect([at("both", "long"), at("both", "short")]).toEqual([true, true]);
    expect([at("long", "long"), at("long", "short")]).toEqual([true, false]);
    expect([at("short", "long"), at("short", "short")]).toEqual([false, true]);
    expect([at("none", "long"), at("none", "short")]).toEqual([false, false]);
  });

  it("coin: бік має збігатися з трендом монети, а без ознак 4h монета не проходить", () => {
    expect(regimeAllows("long", f(true), "bear", { regime: "coin" })).toBe(true);
    expect(regimeAllows("short", f(true), "bear", { regime: "coin" })).toBe(false);
    expect(regimeAllows("short", f(false), "bull", { regime: "coin" })).toBe(true);
    expect(regimeAllows("long", f(null), "bull", { regime: "coin" })).toBe(false);
  });

  it("both: обидві умови разом", () => {
    expect(regimeAllows("long", f(true), "bull", { regime: "both", neutral: "both" })).toBe(true);
    expect(regimeAllows("long", f(false), "bull", { regime: "both", neutral: "both" })).toBe(false);
    expect(regimeAllows("short", f(false), "bull", { regime: "both", neutral: "both" })).toBe(false);
  });

  it("план години з ситом: у бичачому ринку лишаються самі лонги, решта пропускається як regime", () => {
    const plan = planCounterCycle(withMarket("up", true), { ...DUAL_DEFAULTS.ctd, pickN: 4 });
    expect(plan.bias).toBe("bull");
    expect(plan.orders.map((o) => o.side)).toEqual(["long", "long"]);
    expect(plan.chosen).toEqual(["BUSDT", "DUSDT"]);
    // BTC у фікстурі стоїть рівно на EMA20, тож він теж шортовий кандидат і теж відсіюється ситом.
    expect(plan.skipped.filter((x) => x.reason === "regime").map((x) => x.symbol)).toEqual(["AUSDT", "CUSDT", "BTCUSDT"]);
  });

  it("план години у ведмежому ринку: лишаються самі шорти", () => {
    const plan = planCounterCycle(withMarket("down", false), { ...DUAL_DEFAULTS.ctd, pickN: 4 });
    expect(plan.bias).toBe("bear");
    expect(plan.orders.map((o) => o.side)).toEqual(["short", "short", "short"]);
    expect(plan.chosen).toEqual(["AUSDT", "CUSDT", "BTCUSDT"]);
  });

  it("Counter Trend сита не має: bias лишається null, а боки відсіює лише sides", () => {
    const plan = planCounterCycle(withMarket("up", true), COUNTER_DEFAULTS);
    expect(plan.bias).toBeNull();
    expect(plan.skipped.every((x) => x.reason === "side")).toBe(true);
  });
});

describe("жорсткий горизонт", () => {
  const position = (over: Partial<CounterPosition> = {}): CounterPosition => ({
    symbol: "AUSDT",
    side: "long",
    share: 0.25,
    leverage: 5,
    entry: 100,
    target: 102,
    stop: 95,
    liq: counterLiq(100, "long", 5),
    adds: 0,
    filledAt: T0,
    ...over,
  });

  it("0 — позиція в мінусі за часом не закривається, її тримає лише стоп", () => {
    const p = position();
    expect(needsTimeoutExit(p, 97, T0 + 40 * HOUR, { ...COUNTER_DEFAULTS, maxHoldHours: 24 })).toBe(false);
    expect(needsTimeoutExit(p, 101, T0 + 40 * HOUR, { ...COUNTER_DEFAULTS, maxHoldHours: 24 })).toBe(true);
  });

  it("ненульовий — позиція закривається й у мінусі", () => {
    const p = position();
    const cfgHard = { ...DUAL_DEFAULTS.ctd, hardHoldHours: 24 };
    expect(needsTimeoutExit(p, 97, T0 + 23 * HOUR, cfgHard)).toBe(false);
    expect(needsTimeoutExit(p, 97, T0 + 24 * HOUR, cfgHard)).toBe(true);
  });

  it("паперове виконання закриває позицію в мінусі на останній свічці години", () => {
    // Ціна тримається між стопом і тейком, тож закрити позицію може лише час.
    const candles = new Map([["AUSDT", Array.from({ length: 8 }, (_, i) => m15(i, 96, 99, 97))]]);
    const open = position({ filledAt: T0 - HOUR });
    const soft = replayCounter({ orders: [], position: open, candles, now: T0 + 8 * M15, cfg: { ...DUAL_DEFAULTS.ctd, hardHoldHours: 0 } });
    expect(soft.events).toEqual([]);
    const hard = replayCounter({ orders: [], position: open, candles, now: T0 + 8 * M15, cfg: { ...DUAL_DEFAULTS.ctd, hardHoldHours: 1 } });
    expect(hard.events.map((e) => e.type)).toEqual(["close"]);
    expect(hard.events[0]).toMatchObject({ type: "close", reason: "timeout" });
    expect(hard.position).toBeNull();
  });
});

describe("Counter Trend Real: реальне виконання", () => {
  const real = DUAL_DEFAULTS.cte;

  it("стартово відрізняється від Counter Trend лише полями виконання", () => {
    // Сито обігу тепер стоїть і в ctr (воно прийшло туди разом із топ-80), тож відмінностей лишилось дві.
    const diff = (Object.keys(real) as (keyof DualConfig)[]).filter((k) => real[k] !== DUAL_DEFAULTS.ctr[k]);
    expect(diff.sort()).toEqual(["fillDepthPct", "slippagePct"]);
    expect(real).toMatchObject({ topN: DUAL_DEFAULTS.ctr.topN, minTurnoverM: 25, slippagePct: 0.05, fillDepthPct: 0.05 });
  });

  it("решта ботів родини нічого з цього не книжить", () => {
    for (const id of COUNTER_BOT_IDS) {
      // cte книжить усе три; ctr має сито обігу, бо він єдиний торгує реальними грошима на списку з 80 монет,
      // але проковзування й прохід лімітки не книжить і він — у цьому й сенс пари ctr ↔ cte.
      if (id === "cte") continue;
      expect(DUAL_DEFAULTS[id]).toMatchObject({ minTurnoverM: id === "ctr" ? 25 : 0, slippagePct: 0, fillDepthPct: 0 });
    }
  });

  it("сито обігу в ctr — наслідок топ-80: список ширший, хвіст менш ліквідний", () => {
    expect(DUAL_DEFAULTS.ctr.topN).toBe(80);
    expect(DUAL_DEFAULTS.ctr.minTurnoverM).toBe(25);
    // Решта родини лишається на топ-50 без сита: прохання стосувалось саме Counter Trend.
    for (const id of COUNTER_BOT_IDS) {
      if (id === "ctr" || id === "cte") continue;
      expect(DUAL_DEFAULTS[id].topN).toBe(50);
      expect(DUAL_DEFAULTS[id].minTurnoverM).toBe(0);
    }
  });

  it("усі ключі всіх ботів родини є у схемі налаштувань", () => {
    for (const id of COUNTER_BOT_IDS) {
      const values = Object.fromEntries(Object.entries(DUAL_KEYS[id]).map(([f, k]) => [k, DUAL_DEFAULTS[id][f as keyof DualConfig]]));
      expect(validateSettings(values).errors).toEqual({});
    }
  });

  it("сито обігу: монета нижче порога лімітки не отримує, а невідомий обіг сито не проходить", () => {
    expect(turnoverAllowed({ turnoverM: 10 }, { minTurnoverM: 0 })).toBe(true);
    expect(turnoverAllowed({ turnoverM: 10 }, { minTurnoverM: 50 })).toBe(false);
    expect(turnoverAllowed({ turnoverM: 50 }, { minTurnoverM: 50 })).toBe(true);
    expect(turnoverAllowed({ turnoverM: null }, { minTurnoverM: 50 })).toBe(false);
    expect(turnoverAllowed({ turnoverM: null }, {})).toBe(true);
  });

  it("план години пропускає неліквідні монети з причиною turnover, порядок решти не міняється", () => {
    const features = [
      feat({ symbol: "AUSDT", price: 96, ema20: 100, score: 5, turnoverM: 10 }),
      feat({ symbol: "BUSDT", price: 97, ema20: 100, score: 4, turnoverM: 400 }),
      feat({ symbol: "CUSDT", price: 98, ema20: 100, score: 3, turnoverM: 60 }),
    ];
    const plan = planCounterCycle(features, { ...COUNTER_DEFAULTS, minTurnoverM: 50 });
    expect(plan.chosen).toEqual(["BUSDT", "CUSDT"]);
    expect(plan.skipped).toEqual([{ symbol: "AUSDT", reason: "turnover" }]);
    // Без сита береться й перша монета.
    expect(planCounterCycle(features, COUNTER_DEFAULTS).chosen).toEqual(["AUSDT", "BUSDT", "CUSDT"]);
  });

  it("стеля відстані: надто рухлива монета пропускається з причиною far, а квиток іде наступній", () => {
    // Глибина задана в ATR, тож у монети з ATR 10% ціни 3 ATR — це 30% від неї: такий ордер не наливається.
    const features = [
      feat({ symbol: "AUSDT", price: 100, ema20: 140, atr: 10, score: 5 }),
      feat({ symbol: "BUSDT", price: 100, ema20: 104, atr: 1, score: 4 }),
      feat({ symbol: "CUSDT", price: 100, ema20: 103, atr: 1, score: 3 }),
    ];
    const cfg = { ...COUNTER_DEFAULTS, maxEntryPct: 10, pickN: 2 };
    const plan = planCounterCycle(features, cfg);
    expect(plan.chosen).toEqual(["BUSDT", "CUSDT"]);
    expect(plan.skipped).toEqual([{ symbol: "AUSDT", reason: "far" }]);
    // Квиток дістався наступній монеті, а не пропав: квитків так само два.
    expect(plan.orders).toHaveLength(2);
    // Без стелі перша монета забирає квиток, і лімітка стоїть за 40% від ціни (сила тренду 4 ATR × 10% ціни).
    const off = planCounterCycle(features, { ...COUNTER_DEFAULTS, maxEntryPct: 0, pickN: 2 });
    expect(off.chosen).toEqual(["AUSDT", "BUSDT"]);
    expect(off.orders[0]!.entry).toBeCloseTo(60, 6);
  });

  it("стеля відстані не робить лімітку ближчою: глибина лишається не меншою за minEntryAtr", () => {
    // Монета проходить стелю — рівень той самий, що й без неї.
    const f = [feat({ symbol: "BUSDT", price: 100, ema20: 104, atr: 1, score: 4 })];
    const with10 = planCounterCycle(f, { ...COUNTER_DEFAULTS, maxEntryPct: 10 }).orders[0]!;
    const without = planCounterCycle(f, { ...COUNTER_DEFAULTS, maxEntryPct: 0 }).orders[0]!;
    expect(with10.entry).toBe(without.entry);
    expect(with10.offsetAtr).toBeGreaterThanOrEqual(COUNTER_DEFAULTS.minEntryAtr);
  });

  it("стеля відстані стоїть в усіх семи ботів родини", () => {
    for (const id of COUNTER_BOT_IDS) expect(counterCfg(id, {}).maxEntryPct).toBe(10);
  });

  it("лімітка з вимогою проходу не виконується від дотику, а від проходу — виконується", () => {
    const deep: CounterConfig & { fillDepthPct: number } = { ...COUNTER_DEFAULTS, fillDepthPct: 0.5 };
    const o = [order({ id: 1, symbol: "AUSDT", side: "long", entry: 98 })];
    // Ціна зайшла за лімітку на 0.1% — для 0.5% замало.
    const touch = new Map<string, Candle[]>([["AUSDT", [m15(0, 97.9, 100)]]]);
    expect(replayCounter({ orders: o, position: null, candles: touch, now: T0 + M15, cfg: deep }).events).toEqual([]);
    // Та сама свічка без вимоги проходу лімітку наливає.
    expect(replayCounter({ orders: o, position: null, candles: touch, now: T0 + M15, cfg: COUNTER_DEFAULTS }).events.map((e) => e.type)).toEqual(["fill"]);
    // Прохід на 1% — більше за вимогу: вхід за ціною лімітки, не за ціною свічки.
    const through = new Map<string, Candle[]>([["AUSDT", [m15(0, 97, 100)]]]);
    const r = replayCounter({ orders: o, position: null, candles: through, now: T0 + M15, cfg: deep });
    expect(r.events.map((e) => e.type)).toEqual(["fill"]);
    expect(r.position).toMatchObject({ entry: 98 });
  });

  it("вимога проходу стосується й тейка: дотик його не зараховує", () => {
    const deep: CounterConfig & { fillDepthPct: number } = { ...COUNTER_DEFAULTS, fillDepthPct: 0.5 };
    const o = [order({ id: 1, symbol: "AUSDT", side: "long", entry: 98 })];
    // Вхід на першій свічці, далі ціна сягає тейка 99.96 рівно, але не проходить його на 0.5%.
    const candles = new Map<string, Candle[]>([["AUSDT", [m15(0, 97, 98.5), m15(1, 99, 100.2), m15(2, 99, 100.3)]]]);
    const r = replayCounter({ orders: o, position: null, candles, now: T0 + 3 * M15, cfg: deep });
    expect(r.events.filter((e) => e.type === "close")).toEqual([]);
    expect(r.position).not.toBeNull();
    // Без вимоги проходу та сама друга свічка тейк забирає.
    const plain = replayCounter({ orders: o, position: null, candles, now: T0 + 3 * M15, cfg: COUNTER_DEFAULTS });
    expect(plain.events.find((e) => e.type === "close")).toMatchObject({ reason: "target" });
  });

  it("проковзування рахується як комісія — від обсягу позиції, і лише коли воно задане", () => {
    // Чверть капіталу з плечем 5 — це 1.25 капіталу обсягу; 0.05% від нього це 0.0625% капіталу.
    expect(counterSlipPct(0.25, 5, 0.05)).toBeCloseTo(0.0625, 10);
    expect(counterSlipPct(0.25, 5, 0)).toBe(0);
    expect(counterSlipPct(0.25, 5, undefined)).toBe(0);
  });
});
