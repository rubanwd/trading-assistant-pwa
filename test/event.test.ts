import { describe, expect, it } from "vitest";
import { EVENT_DEFAULTS, EVENT_KEYS, EVENT_TESTED, eventConfig, type EventConfig } from "../src/shared/bots";
import { validateSettings } from "../src/shared/settings";
import {
  atr1hAt,
  baseline,
  confirms,
  detectSpikes,
  eventFeeR,
  findSpike,
  eventOrder,
  resolveEvent,
  tradeSide,
  windowMove,
  type EventRules,
} from "../src/worker/bots/event";
import { ANNOUNCE_SIDE, announcementCandidates, fetchAnnouncements, matchSymbols, symbolIndex } from "../src/worker/events/sources";
import { EVENT_WIN_BASE_RATE, eventReviewInput, sanitizeEventVerdict } from "../src/worker/events/review";
import type { Candle } from "../src/worker/market/types";

const M5 = 5 * 60_000;
const HOUR = 3_600_000;
const T0 = Date.parse("2026-01-01T00:00:00Z");
// Пороги перевіряються на тих значеннях, на яких бот міряли бектестом: бойові (EVENT_DEFAULTS)
// підтвердження вже не роблять, бо користувач обрав частоту 3–4 угоди на добу.
const rules: EventRules = { ...EVENT_DEFAULTS, ...EVENT_TESTED };
const fees = { makerPct: 0.02, takerPct: 0.055 };

/** Свічка 5m: за замовчуванням спокійна, з рухом ±0.5% і однаковим обсягом. */
const m5 = (i: number, over: Partial<Candle> = {}): Candle => {
  const ret = i % 2 === 0 ? 0.005 : -0.005;
  const close = 100 * (1 + ret);
  return { openTime: T0 + i * M5, closeTime: T0 + (i + 1) * M5 - 1, open: 100, high: Math.max(100, close), low: Math.min(100, close), close, volume: 10, ...over };
};

/** Доба спокійних свічок 5m (288 штук) плюс те, що передали далі. */
const history = (...tail: Candle[]): Candle[] => [...Array.from({ length: 288 }, (_, i) => m5(i)), ...tail];

/** Години для ATR: 30 свічок 1h з розмахом 2, тобто ATR(14) = 2. */
const hours = (): Candle[] =>
  Array.from({ length: 30 }, (_, i) => ({ openTime: T0 + i * HOUR, closeTime: T0 + (i + 1) * HOUR - 1, open: 100, high: 101, low: 99, close: 100, volume: 100 }));

describe("основа порівняння й цінове підтвердження", () => {
  it("середній обсяг і типовий рух рахуються за вікном перед свічкою", () => {
    const base = baseline(history(), 288);
    expect(Number.isNaN(base.volMean[287]!)).toBe(true);
    // Вікна ще немає: перші 288 свічок без основи порівняння.
    const b2 = baseline(history(m5(288)), 288);
    expect(b2.volMean[288]).toBeCloseTo(10, 6);
    expect(b2.sigma[288]).toBeCloseTo(0.005, 6);
  });

  it("рух відрізка міряється в типових рухах свічки з поправкою на його довжину", () => {
    const candles = history(m5(288, { close: 102.5, high: 102.5, volume: 250 }));
    const base = baseline(candles, 288);
    const move = windowMove(candles, 288, 288, base)!;
    expect(move.ret).toBeCloseTo(0.025, 6);
    expect(move.volMult).toBeCloseTo(25, 6);
    expect(move.moveMult).toBeCloseTo(5, 6);
    // Два відрізки з однаковим рухом: довший має менший moveMult (√n у знаменнику).
    const two = history(m5(288, { close: 101.25, high: 101.25, volume: 250 }), m5(289, { open: 101.25, close: 102.5, high: 102.5, volume: 250 }));
    const long = windowMove(two, 288, 289, baseline(two, 288))!;
    expect(long.ret).toBeCloseTo(0.025, 6);
    expect(long.moveMult).toBeCloseTo(5 / Math.SQRT2, 6);
  });

  it("підтвердження вимагає і обсягу, і сили руху, і абсолютних відсотків", () => {
    const ok = { ret: 0.025, volMult: 25, moveMult: 5, price: 102.5 };
    expect(confirms(ok, rules)).toBe(true);
    // Рівно на порозі — проходить.
    expect(confirms({ ...ok, volMult: rules.minVolMult, moveMult: rules.minMoveMult }, rules)).toBe(true);
    expect(confirms({ ...ok, volMult: 19 }, rules)).toBe(false);
    expect(confirms({ ...ok, moveMult: 2.9 }, rules)).toBe(false);
    // Занадто сильний рух бот пропускає: у бектесті такі частіше відкочувались.
    expect(confirms({ ...ok, moveMult: rules.maxMoveMult + 0.1 }, rules)).toBe(false);
    expect(confirms({ ...ok, maxMoveMult: 0 } as never, { ...rules, maxMoveMult: 0 })).toBe(true);
    // Сильний рух у сигмах, але мізерний у відсотках: спокійна монета.
    expect(confirms({ ret: 0.002, volMult: 25, moveMult: 20, price: 100 }, { ...rules, maxMoveMult: 0 })).toBe(false);
  });

  it("ATR 1h вирівнюється до моменту події: береться остання закрита година", () => {
    const h1 = hours();
    const series = h1.map((_, i) => (i < 13 ? NaN : 2));
    expect(atr1hAt(h1, series, T0 - 1)).toBe(null);
    expect(atr1hAt(h1, series, T0 + HOUR)).toBe(null);
    expect(atr1hAt(h1, series, T0 + 20 * HOUR)).toBe(2);
  });

  it("події знаходяться лише там, де обсяг і рух разом проходять пороги", () => {
    const candles = history(
      m5(288, { close: 102.5, high: 102.5, volume: 250 }),
      m5(289, { open: 102.5, close: 103, high: 103, volume: 11 }),
      m5(290, { open: 103, close: 100.5, high: 103, low: 100.5, volume: 260 }),
    );
    const spikes = detectSpikes(candles, hours(), rules);
    expect(spikes.map((s) => s.index)).toEqual([288, 290]);
    expect(spikes[0]!.moveSide).toBe("long");
    expect(spikes[0]!.volMult).toBeCloseTo(25, 2);
    expect(spikes[1]!.moveSide).toBe("short");
    expect(spikes[0]!.atr1h).toBeCloseTo(2, 6);
  });

  it("сплеск шукається на окремій свічці, а не в середньому по відрізку «подія → зараз»", () => {
    // Сплеск на 288-й свічці, далі ще шість звичайних: ринок смикнувся й завмер.
    const tail = [m5(288, { close: 102.5, high: 102.5, volume: 250 })];
    for (let i = 289; i < 295; i++) tail.push(m5(i, { open: 102.5, close: 102.5, high: 102.6, low: 102.4, volume: 10 }));
    const candles = history(...tail);
    const base = baseline(candles, 288);

    // Відрізок цілком порогів уже не проходить: обсяг поділено на сім свічок.
    const whole = windowMove(candles, 288, candles.length - 1, base)!;
    expect(whole.volMult).toBeLessThan(rules.minVolMult);
    expect(confirms(whole, rules)).toBe(false);

    // Свічка сплеску проходить, і саме її знаходить findSpike.
    const spike = findSpike(candles, 288, base, rules, "long")!;
    expect(spike.index).toBe(288);
    expect(spike.move.volMult).toBeCloseTo(25, 2);
  });

  it("сплеск у протилежний до події бік підтвердженням не є", () => {
    const candles = history(m5(288, { open: 100, close: 97.5, high: 100, low: 97.5, volume: 250 }));
    const base = baseline(candles, 288);
    expect(findSpike(candles, 288, base, rules, "short")!.index).toBe(288);
    expect(findSpike(candles, 288, base, rules, "long")).toBe(null);
    // Без заданого боку береться будь-який.
    expect(findSpike(candles, 288, base, rules, null)!.index).toBe(288);
  });

  it("findSpike бере першу придатну свічку й не дивиться перед подією", () => {
    const candles = history(
      m5(288, { close: 102.5, high: 102.5, volume: 250 }),
      m5(289, { open: 102.5, close: 105, high: 105, volume: 260 }),
    );
    const base = baseline(candles, 288);
    expect(findSpike(candles, 288, base, rules, "long")!.index).toBe(288);
    expect(findSpike(candles, 289, base, rules, "long")!.index).toBe(289);
    expect(findSpike(candles, 290, base, rules, "long")).toBe(null);
  });
});

describe("бік і геометрія угоди", () => {
  it("momentum входить у бік руху, fade — проти, а заборонений бік дає null", () => {
    expect(tradeSide({ moveSide: "long" }, rules)).toBe("long");
    expect(tradeSide({ moveSide: "short" }, rules)).toBe("short");
    expect(tradeSide({ moveSide: "long" }, { ...rules, direction: "fade" })).toBe("short");
    expect(tradeSide({ moveSide: "short" }, { ...rules, sides: "long" })).toBe(null);
    expect(tradeSide({ moveSide: "short" }, { ...rules, direction: "fade", sides: "long" })).toBe("long");
  });

  it("стоп від ATR 1h, але не ближче за межу у відсотках; тейк — у R від стопа", () => {
    const long = eventOrder("long", 100, 2, rules)!;
    expect(long.stop).toBeCloseTo(94, 6);
    expect(long.target).toBeCloseTo(112, 6);
    const short = eventOrder("short", 100, 2, rules)!;
    expect(short.stop).toBeCloseTo(106, 6);
    expect(short.target).toBeCloseTo(88, 6);
    // ATR мізерний: працює межа minStopPct (1% від входу).
    const tiny = eventOrder("long", 100, 0.001, rules)!;
    expect(tiny.stop).toBeCloseTo(99, 6);
    expect(eventOrder("long", 0, 2, rules)).toBe(null);
    expect(eventOrder("long", 100, 0, rules)).toBe(null);
    // Стоп не може опуститись нижче нуля.
    expect(eventOrder("long", 100, 50, rules)).toBe(null);
  });
});

describe("паперове виконання", () => {
  const order = { side: "long" as const, entry: 100, stop: 98, target: 104, entryAt: T0, maxHoldMs: 12 * HOUR };
  const bar = (i: number, low: number, high: number, close: number): Candle => ({ openTime: T0 + i * M5, closeTime: T0 + (i + 1) * M5 - 1, open: 100, high, low, close, volume: 1 });

  it("тейк дає +targetR, стоп — −1R", () => {
    expect(resolveEvent(order, [bar(0, 99.5, 100.5, 100), bar(1, 100, 104.5, 104)], T0 + HOUR)).toMatchObject({ status: "target", exitPrice: 104, resultR: 2 });
    expect(resolveEvent(order, [bar(0, 97.5, 100, 98)], T0 + HOUR)).toMatchObject({ status: "stop", exitPrice: 98, resultR: -1 });
  });

  it("свічка, що зачепила і стоп, і тейк, зараховується як стоп", () => {
    expect(resolveEvent(order, [bar(0, 97, 105, 104)], T0 + HOUR).status).toBe("stop");
  });

  it("за часом — за останнім закриттям, але лише коли термін справді вийшов", () => {
    const flat = [bar(0, 99.5, 100.5, 100), bar(1, 99.5, 100.5, 101)];
    expect(resolveEvent(order, flat, T0 + HOUR).status).toBe("open");
    expect(resolveEvent(order, flat, T0 + 13 * HOUR)).toMatchObject({ status: "timeout", exitPrice: 101, resultR: 0.5 });
  });

  it("свічки до входу й після кінця терміну не враховуються", () => {
    const before: Candle = { openTime: T0 - M5, closeTime: T0 - 1, open: 100, high: 110, low: 90, close: 100, volume: 1 };
    const after = bar(200, 90, 110, 100);
    expect(resolveEvent(order, [before, bar(0, 99.5, 100.5, 100), after], T0 + 13 * HOUR).status).toBe("timeout");
  });

  it("fromIndex лише пропускає початок масиву й не змінює результату", () => {
    const candles = [bar(-2, 90, 110, 100), bar(-1, 90, 110, 100), bar(0, 99.5, 100.5, 100), bar(1, 100, 104.5, 104)];
    expect(resolveEvent(order, candles, T0 + HOUR, 2)).toEqual(resolveEvent(order, candles, T0 + HOUR, 0));
  });

  it("комісії: тейк лімітний, тож дешевший за стоп і вихід за часом", () => {
    const o = { side: "long" as const, entry: 100, stop: 98, target: 104 };
    const target = eventFeeR(o, "target", 104, fees);
    const stop = eventFeeR(o, "stop", 98, fees);
    expect(target).toBeGreaterThan(0);
    expect(stop).toBeGreaterThan(target);
    expect(eventFeeR(o, "open", null, fees)).toBe(0);
  });
});

describe("джерела подій", () => {
  const symbols = ["BTCUSDT", "NEARUSDT", "AIUSDT", "SUSDT", "DOGEUSDT"];

  it("тикер береться лише великими літерами й лише зі списку бота", () => {
    expect(matchSymbols("Bybit Will List NEAR Protocol", symbols)).toEqual(["NEARUSDT"]);
    // «near» у звичайному тексті монетою не стає.
    expect(matchSymbols("Price moved near the top", symbols)).toEqual([]);
    expect(matchSymbols("Delisting of DOGEUSDT and BTC perpetuals", symbols).sort()).toEqual(["BTCUSDT", "DOGEUSDT"]);
    // Великі слова, що виглядають як тикери: AI і S не беруться.
    expect(matchSymbols("AI tokens rally, SEC comments", symbols)).toEqual([]);
    expect(matchSymbols("", symbols)).toEqual([]);
  });

  it("покажчик символів будується один раз і дає той самий збіг", () => {
    const index = symbolIndex(symbols);
    expect(matchSymbols("Bybit Will List NEAR Protocol", index)).toEqual(["NEARUSDT"]);
    expect(matchSymbols("Bybit Will List NEAR Protocol", symbols)).toEqual(matchSymbols("Bybit Will List NEAR Protocol", index));
    // Повний список контрактів біржі, а не топ-30: дрібна монета теж має збігтися.
    expect(matchSymbols("Delisting of TINYUSDT Perpetual", symbolIndex([...symbols, "TINYUSDT"]))).toEqual(["TINYUSDT"]);
  });

  it("напрям задає тип оголошення, а не текст", () => {
    expect(ANNOUNCE_SIDE.new_crypto).toBe("long");
    expect(ANNOUNCE_SIDE.delistings).toBe("short");
    const items = [{ type: "delistings" as const, title: "Delisting of DOGE", url: "https://x/1", at: T0 }];
    expect(announcementCandidates(items, symbols)).toEqual([
      { kind: "announce", source: "bybit:delistings", announceType: "delistings", symbol: "DOGEUSDT", at: T0, title: "Delisting of DOGE", url: "https://x/1", side: "short" },
    ]);
  });

  it("оголошення Bybit: тип беруться з відповіді, а неповні рядки пропускаються", async () => {
    const body = {
      retCode: 0,
      result: {
        list: [
          { title: "New listing: NEAR", url: "https://x/1", dateTimestamp: T0, type: { key: "new_crypto", title: "New Listings" } },
          { title: "Latest news", url: "https://x/2", dateTimestamp: T0 + 1000, type: { key: "latest_activities", title: "Activities" } },
          { title: "No url", dateTimestamp: T0, type: { key: "new_crypto" } },
          { title: "Delisting: DOGE", url: "https://x/3", dateTimestamp: T0 + 2000, type: { key: "delistings" } },
        ],
      },
    };
    const http = async () => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    const got = await fetchAnnouncements(http, "new_crypto");
    expect(got.map((x) => x.type)).toEqual(["delistings", "new_crypto"]);
    expect(got[0]!.at).toBe(T0 + 2000);
  });

  it("помилка біржі не стає подією", async () => {
    const bad = async () => new Response(JSON.stringify({ retCode: 10001, retMsg: "params error" }), { headers: { "content-type": "application/json" } });
    await expect(fetchAnnouncements(bad, "new_crypto")).rejects.toThrow(/params error/);
    const http500 = async () => new Response("oops", { status: 500 });
    await expect(fetchAnnouncements(http500, "delistings")).rejects.toThrow(/HTTP 500/);
  });
});

describe("агент підтвердження події", () => {
  const args = {
    symbol: "NEARUSDT",
    kind: "news" as const,
    announceType: null,
    news: { category: "regulation", impact: "high", sentiment: "positive", relevance: 0.9 },
    ageMin: 12,
    reaction: { movePct: 2.531, moveSigma: 5.44, volMult: 24.77, sinceEventPct: 3.129 },
    trade: { side: "long" as const, stopPct: 3.14159, targetR: 2, maxHoldHours: 12 },
    market: { atrRank: 0.4, coinTrend1h: "up" as const },
  };

  it("до моделі йдуть лише числа й переліки: заголовка й посилання немає", () => {
    const input = eventReviewInput({ ...args, title: "НЕДОВІРЕНИЙ ЗАГОЛОВОК" } as never);
    const text = JSON.stringify(input);
    expect(text).not.toContain("ЗАГОЛОВОК");
    expect(text).not.toContain("http");
    expect(input.price_reaction).toEqual({ move_pct: 2.53, move_in_typical_candles: 5.4, volume_vs_normal: 24.8, move_since_event_pct: 3.13 });
    expect(input.trade.stop_distance_pct).toBe(3.14);
    expect(input.win_base_rate_pct).toBe(EVENT_WIN_BASE_RATE);
  });

  it("відповідь моделі перевіряється кодом: вердикт, межі ймовірності, причина з переліку", () => {
    expect(sanitizeEventVerdict({ verdict: "trade", probability_pct: 61, reason: "strong_confirmation", note: " ок \n ок " })).toEqual({
      verdict: "trade",
      probabilityPct: 61,
      reason: "strong_confirmation",
      note: "ок ок",
    });
    expect(sanitizeEventVerdict({ verdict: "trade", probability_pct: 150, reason: "nonsense" })).toMatchObject({ probabilityPct: 90, reason: "other", note: "" });
    expect(sanitizeEventVerdict({ verdict: "skip", probability_pct: -5, reason: "other" })!.probabilityPct).toBe(10);
    expect(sanitizeEventVerdict({ verdict: "maybe", probability_pct: 50 })).toBe(null);
    expect(sanitizeEventVerdict({ verdict: "trade", probability_pct: "висока" })).toBe(null);
    expect(sanitizeEventVerdict(null)).toBe(null);
  });
});

describe("налаштування бота", () => {
  it("непридатне значення замінюється стартовим", () => {
    expect(eventConfig({ [EVENT_KEYS.minVolMult]: 0, [EVENT_KEYS.direction]: "вбік", [EVENT_KEYS.targetR]: "два" })).toEqual(EVENT_DEFAULTS);
  });

  it("придатні значення застосовуються", () => {
    const got = eventConfig({ [EVENT_KEYS.minVolMult]: 30, [EVENT_KEYS.direction]: "fade", [EVENT_KEYS.sides]: "long", [EVENT_KEYS.requireAi]: "off" });
    expect(got.minVolMult).toBe(30);
    expect(got.direction).toBe("fade");
    expect(got.sides).toBe("long");
    expect(got.requireAi).toBe(false);
  });

  it("бойові пороги свідомо не підтверджують подію: вибрано частоту, а не перевагу", () => {
    // Якщо ці значення колись повернуть до перевірених бектестом, зміна має бути свідомою.
    expect(EVENT_DEFAULTS.minVolMult).toBe(1);
    expect(EVENT_DEFAULTS.minMoveMult).toBe(1);
    expect(EVENT_DEFAULTS.maxMoveMult).toBe(0);
    expect(EVENT_DEFAULTS.minMovePct).toBe(0);
    expect(EVENT_TESTED.minVolMult).toBe(20);
  });

  it("усі ключі бота є у схемі налаштувань", () => {
    const values = Object.fromEntries(
      Object.entries(EVENT_KEYS).map(([field, key]) => {
        const v = EVENT_DEFAULTS[field as keyof EventConfig];
        return [key, typeof v === "boolean" ? (v ? "on" : "off") : v];
      }),
    );
    expect(validateSettings({ ...values, evt_enabled: "off", evt_fast_pulse: "on" }).errors).toEqual({});
  });
});
