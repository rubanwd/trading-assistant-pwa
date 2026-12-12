import { describe, expect, it } from "vitest";
import { SPIKE_DEFAULTS, SPIKE_KEYS, SPIKE_LIMITS, spikeConfig, botEnabledKey, botInfo } from "../src/shared/bots";
import { validateSettings } from "../src/shared/settings";
import { cooldownEnd, latestSpike, planSpikes, turnoverM, type SpikeFind, type SpikeRules } from "../src/worker/bots/spike";
import type { Candle } from "../src/worker/market/types";

const M5 = 5 * 60_000;
const HOUR = 3_600_000;
const T0 = Date.parse("2026-01-01T00:00:00Z");

const rules: SpikeRules = SPIKE_DEFAULTS;

/** Свічка 5m: за замовчуванням спокійна, з рухом ±0.5% і обсягом 10 (обіг 10 × 100 = 1000 USDT). */
const m5 = (i: number, over: Partial<Candle> = {}): Candle => {
  const ret = i % 2 === 0 ? 0.005 : -0.005;
  const close = 100 * (1 + ret);
  return { openTime: T0 + i * M5, closeTime: T0 + (i + 1) * M5 - 1, open: 100, high: Math.max(100, close), low: Math.min(100, close), close, volume: 10, ...over };
};

/** Доба спокійних свічок 5m (288 штук) плюс те, що передали далі. */
const history = (...tail: Candle[]): Candle[] => [...Array.from({ length: 288 }, (_, i) => m5(i)), ...tail];

/** Свічка-стрибок: обсяг 25× середнього, рух 2.5% (5σ при σ = 0.5%), обіг достатній. */
const spikeCandle = (i: number, over: Partial<Candle> = {}) => m5(i, { close: 102.5, high: 102.5, volume: 250, ...over });

/** Час «зараз» одразу після закриття свічки з індексом i. */
const after = (i: number) => T0 + (i + 1) * M5;

describe("пошук стрибка", () => {
  it("обіг рахується за вікном у грошах", () => {
    const candles = history();
    // 288 свічок × обсяг 10 × ціна ≈ 100 = ~288 тис. USDT = 0.288 млн.
    expect(turnoverM(candles, 287, 288)).toBeCloseTo(0.288, 2);
  });

  it("знаходить стрибок, що проходить пороги, і дає ціну входу з останнього закриття", () => {
    const candles = history(spikeCandle(288));
    const find = latestSpike("BTCUSDT", candles, { ...rules, minTurnoverM: 0 }, after(288))!;
    expect(find.symbol).toBe("BTCUSDT");
    expect(find.at).toBe(candles[288]!.closeTime);
    expect(find.moveSide).toBe("long");
    expect(find.volMult).toBeCloseTo(25, 2);
    expect(find.moveMult).toBeCloseTo(5, 2);
    // Ціна входу — останнє закриття, а не закриття свічки стрибка.
    expect(find.price).toBeCloseTo(102.5, 6);
    expect(find.lastPrice).toBeCloseTo(102.5, 6);
    const later = history(spikeCandle(288), m5(289, { close: 103, high: 103 }));
    expect(latestSpike("BTCUSDT", later, { ...rules, minTurnoverM: 0 }, after(289))!.lastPrice).toBeCloseTo(103, 6);
  });

  it("малий обіг стрибком не вважається", () => {
    const candles = history(spikeCandle(288));
    // Обіг доби тут ~0.3 млн: стартовий поріг 50 млн його не пропускає.
    expect(latestSpike("BTCUSDT", candles, rules, after(288))).toBeNull();
    expect(latestSpike("BTCUSDT", candles, { ...rules, minTurnoverM: 0.2 }, after(288))).not.toBeNull();
  });

  it("бере найсвіжіший стрибок вікна: у нього менша фактична затримка входу", () => {
    const candles = history(spikeCandle(288), m5(289), spikeCandle(290, { close: 97.5, low: 97.5, high: 100 }));
    const find = latestSpike("BTCUSDT", candles, { ...rules, minTurnoverM: 0 }, after(290))!;
    expect(find.at).toBe(candles[290]!.closeTime);
    expect(find.moveSide).toBe("short");
  });

  it("стрибок поза вікном свіжості не шукається", () => {
    const candles = history(spikeCandle(288), ...Array.from({ length: 12 }, (_, i) => m5(289 + i)));
    // Свічка стрибка закрилась годину тому, вікно свіжості 45 хв.
    expect(latestSpike("BTCUSDT", candles, { ...rules, minTurnoverM: 0 }, after(300))).toBeNull();
    expect(latestSpike("BTCUSDT", candles, { ...rules, minTurnoverM: 0, maxAgeMin: 120 }, after(300))).not.toBeNull();
  });

  it("свічка, яка ще не закрилась, у рішення не йде: її обсяг неповний", () => {
    const candles = history(spikeCandle(288));
    // «Зараз» — середина свічки стрибка.
    expect(latestSpike("BTCUSDT", candles, { ...rules, minTurnoverM: 0 }, T0 + 288 * M5 + M5 / 2)).toBeNull();
  });

  it("без вікна порівняння стрибків немає", () => {
    expect(latestSpike("BTCUSDT", [spikeCandle(0)], { ...rules, minTurnoverM: 0 }, after(0))).toBeNull();
  });
});

describe("розподіл стрибків по місцях", () => {
  const find = (symbol: string, over: Partial<SpikeFind> = {}): SpikeFind => ({
    symbol,
    at: T0,
    moveSide: "long",
    ret: 0.025,
    volMult: 25,
    moveMult: 5,
    price: 102.5,
    turnoverM: 100,
    lastPrice: 102.5,
    lastAt: T0,
    ...over,
  });
  const opts = { open: 0, maxPositions: 2, openSymbols: new Set<string>(), cooldownUntil: new Map<string, number>(), enabled: true, now: T0 + M5 };

  it("сильніші за обсягом ідуть першими, решта лишається без місця", () => {
    const plan = planSpikes([find("AUSDT", { volMult: 20 }), find("BUSDT", { volMult: 50 }), find("CUSDT", { volMult: 30 })], rules, opts);
    expect(plan.map((x) => [x.find.symbol, x.decision])).toEqual([
      ["BUSDT", "traded"],
      ["CUSDT", "traded"],
      ["AUSDT", "no_slot"],
    ]);
  });

  it("уже відкриті позиції займають місця, а монета з позицією не отримує другої", () => {
    const plan = planSpikes([find("AUSDT")], rules, { ...opts, open: 1, openSymbols: new Set(["AUSDT"]) });
    expect(plan[0]!.decision).toBe("cooldown");
    const other = planSpikes([find("BUSDT")], rules, { ...opts, open: 2, openSymbols: new Set(["AUSDT"]) });
    expect(other[0]!.decision).toBe("no_slot");
  });

  it("пауза по монеті вважається від узятої угоди", () => {
    const until = cooldownEnd(T0, rules);
    expect(until).toBe(T0 + rules.cooldownHours * HOUR);
    const plan = planSpikes([find("AUSDT")], rules, { ...opts, cooldownUntil: new Map([["AUSDT", until]]) });
    expect(plan[0]!.decision).toBe("cooldown");
    // Коли пауза минула, стрибок уже має бути свіжим сам собою: інакше його відсіє вікно свіжості.
    const later = planSpikes([find("AUSDT", { at: until })], rules, { ...opts, cooldownUntil: new Map([["AUSDT", until]]), now: until + M5 });
    expect(later[0]!.decision).toBe("traded");
  });

  it("бік угоди залежить від напряму й дозволених боків", () => {
    expect(planSpikes([find("AUSDT")], rules, opts)[0]!.side).toBe("long");
    expect(planSpikes([find("AUSDT")], { ...rules, direction: "fade" }, opts)[0]!.side).toBe("short");
    const onlyShort = planSpikes([find("AUSDT")], { ...rules, sides: "short" }, opts)[0]!;
    expect(onlyShort.decision).toBe("no_side");
    expect(onlyShort.side).toBeNull();
  });

  it("застарілий стрибок і вимкнений бот угодою не стають", () => {
    expect(planSpikes([find("AUSDT")], rules, { ...opts, now: T0 + 60 * 60_000 })[0]!.decision).toBe("stale");
    expect(planSpikes([find("AUSDT")], rules, { ...opts, enabled: false })[0]!.decision).toBe("disabled");
  });
});

describe("налаштування бота стрибків", () => {
  it("непридатні значення замінюються стартовими", () => {
    expect(spikeConfig({})).toEqual(SPIKE_DEFAULTS);
    expect(spikeConfig({ [SPIKE_KEYS.minTurnoverM]: -1, [SPIKE_KEYS.chunk]: 2.5, [SPIKE_KEYS.sides]: "both-ish" })).toEqual(SPIKE_DEFAULTS);
    expect(spikeConfig({ [SPIKE_KEYS.minTurnoverM]: 250, [SPIKE_KEYS.sides]: "long" })).toEqual({ ...SPIKE_DEFAULTS, minTurnoverM: 250, sides: "long" });
  });

  it("схема налаштувань приймає всі ключі бота", () => {
    const values: Record<string, unknown> = { [botEnabledKey("spk")]: "on" };
    for (const [field, key] of Object.entries(SPIKE_KEYS)) {
      if (field === "direction") values[key] = "momentum";
      else if (field === "sides") values[key] = "both";
      else values[key] = SPIKE_DEFAULTS[field as keyof typeof SPIKE_DEFAULTS];
    }
    expect(validateSettings(values).errors).toEqual({});
  });

  it("стартові значення лишаються перевіреними порогами бота подій", () => {
    // Якщо хтось захоче «просто підняти частоту», це має зламати тест, а не тихо з'їсти перевагу:
    // без порога обігу бектест дає +0.001R на угоду замість +0.034R.
    expect(SPIKE_DEFAULTS.minVolMult).toBe(20);
    expect(SPIKE_DEFAULTS.minMoveMult).toBe(3);
    expect(SPIKE_DEFAULTS.maxMoveMult).toBe(10);
    expect(SPIKE_DEFAULTS.minMovePct).toBe(1);
    expect(SPIKE_DEFAULTS.minTurnoverM).toBe(50);
    expect(SPIKE_DEFAULTS.maxAgeMin).toBeGreaterThan(30);
    expect(SPIKE_LIMITS.minTurnoverM.min).toBe(0);
    expect(botInfo("spk").mode).toBe("spike");
  });
});
