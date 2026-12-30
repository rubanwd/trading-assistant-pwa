import { describe, expect, it } from "vitest";
import {
  clientId,
  liveActive,
  liveConfig,
  liveDefaults,
  liveKeys,
  liveSize,
  orderStamp,
  parseClientId,
  roundStep,
  roundTick,
  LIVE_BOT_IDS,
  type LiveConfig,
  type LiveInstrument,
  type LiveIntent,
} from "../src/shared/live";
import { checkKeyPair, exchangeHost, keyTail } from "../src/shared/live";
import { credentials, keyStates, type ExchangeKeyRow } from "../src/worker/live/keys";
import { liveCapital } from "../src/shared/live";
import { reconcile, SKIP_REASON, type LiveAction } from "../src/worker/live/reconcile";
import { BybitAccount } from "../src/worker/exchange/bybit";
import { BinanceAccount } from "../src/worker/exchange/binance";
import { ExchangeError, errorBody, hmacHex, type ExchangeOrder, type ExchangePosition } from "../src/worker/exchange/types";

/**
 * Шар реальної торгівлі. Перевіряється саме те, що коштує грошей: розмір позиції, безпечний бік
 * округлення, і — найважливіше — що звірка з біржею не вигадує угод, яких бот не просив.
 */

const CFG: LiveConfig = {
  status: "running",
  exchange: "bybit",
  leverage: 5,
  margin: "isolated",
  capitalMode: "fixed",
  capitalUsd: 1000,
  riskPct: 0.5,
  maxOrderUsd: 10_000,
  entryGraceMin: 5,
};

const INST: LiveInstrument = { symbol: "BTCUSDT", tick: 0.1, step: 0.001, minQty: 0.001, minNotional: 5, maxLeverage: 25 };
const INSTRUMENTS = new Map<string, LiveInstrument>([["BTCUSDT", INST]]);

/** Кошик іде без плеча (`liveDefaults("trend").leverage` = 1): частка капіталу і є обсяг. */
const TREND_CFG: LiveConfig = { ...CFG, leverage: 1 };

const NOW = Date.parse("2026-12-27T12:00:00Z");

function intent(over: Partial<LiveIntent> = {}): LiveIntent {
  return {
    key: "o1",
    symbol: "BTCUSDT",
    side: "long",
    kind: "limit",
    role: "entry",
    resize: false,
    at: NOW - 60_000,
    entry: 50_000,
    stop: 49_000,
    target: 52_000,
    share: null,
    ...over,
  };
}

function order(over: Partial<ExchangeOrder> = {}): ExchangeOrder {
  return { clientId: "hvt-o1", id: "x1", symbol: "BTCUSDT", side: "long", kind: "limit", role: "entry", price: 50_000, qty: 0.1, reduceOnly: false, ...over };
}

function position(over: Partial<ExchangePosition> = {}): ExchangePosition {
  return { symbol: "BTCUSDT", side: "long", qty: 0.1, entry: 50_000, pnlUsd: 0, liq: null, ...over };
}

const run = (over: Partial<Parameters<typeof reconcile>[0]> = {}) =>
  reconcile({ bot: "hvt", now: NOW, cfg: CFG, intents: [], orders: [], positions: [], instruments: INSTRUMENTS, ...over });

const types = (actions: LiveAction[]) => actions.map((a) => a.type);

describe("налаштування реальної торгівлі", () => {
  it("кожен бот має власні ключі, і вони не перетинаються", () => {
    const all = LIVE_BOT_IDS.flatMap((id) => Object.values(liveKeys(id)));
    expect(new Set(all).size).toBe(all.length);
  });

  it("Funding Carry у списку немає: його позицію ф'ючерсний рахунок не повторює", () => {
    expect(LIVE_BOT_IDS).not.toContain("carry");
  });

  it("стартує вимкненим, з дрібним капіталом і стелею ордера", () => {
    const d = liveDefaults("hvt");
    expect(d.status).toBe("off");
    expect(d.capitalUsd).toBe(100);
    expect(d.maxOrderUsd).toBe(50);
    expect(d.leverage).toBe(1);
    // Контртрендові рахують ліквідацію від плеча, тож там воно частина правил стратегії.
    expect(liveDefaults("ctr").leverage).toBe(5);
  });

  it("значення поза межами відкидаються до стартових", () => {
    const k = liveKeys("hvt");
    const cfg = liveConfig("hvt", { [k.leverage]: 500, [k.capitalUsd]: -1, [k.status]: "вмикай", [k.riskPct]: 0.5 });
    expect(cfg.leverage).toBe(1);
    expect(cfg.capitalUsd).toBe(100);
    expect(cfg.status).toBe("off");
    expect(cfg.riskPct).toBe(0.5);
  });

  it("головний вимикач зупиняє бота будь-якого стану", () => {
    expect(liveActive(false, { ...CFG, status: "running" })).toBe(false);
    expect(liveActive(true, { ...CFG, status: "off" })).toBe(false);
    expect(liveActive(true, { ...CFG, status: "paused" })).toBe(true);
  });
});

describe("округлення", () => {
  it("кількість — лише вниз: зайва кількість це зайвий ризик", () => {
    expect(roundStep(0.1239, 0.001)).toBe(0.123);
    expect(roundStep(1.9999, 1)).toBe(1);
    expect(roundStep(0.0009, 0.001)).toBe(0);
  });

  it("ціна — у бік, який не робить ордер агресивнішим", () => {
    expect(roundTick(50_000.07, 0.1, true)).toBe(50_000);
    expect(roundTick(50_000.07, 0.1, false)).toBe(50_000.1);
    // Крок 0.001 не має лишати хвоста подвійної точності.
    expect(roundTick(0.123456, 0.001, true)).toBe(0.123);
  });
});

describe("розмір позиції", () => {
  it("бот в R рахує розмір з відстані до стопа", () => {
    // Ризик $5 (0.5% від $1000), відстань $1000 → 0.005 BTC.
    expect(liveSize(intent(), CFG, INST)).toEqual({ qty: 0.005, notionalUsd: 250 });
  });

  it("бот у % капіталу бере частку й множить її на плече", () => {
    // Частка 0.25 від $1000 під плечем 5 → обсяг $1250 → 0.025 BTC.
    expect(liveSize(intent({ share: 0.25 }), CFG, INST).qty).toBe(0.025);
  });

  it("стеля обсягу ордера зрізає розмір", () => {
    const size = liveSize(intent({ share: 0.25 }), { ...CFG, maxOrderUsd: 100 }, INST);
    expect(size.notionalUsd).toBeLessThanOrEqual(100);
    expect(size.qty).toBe(0.002);
  });

  it("плече біржі обмежує навіть завищене налаштування", () => {
    const small: LiveInstrument = { ...INST, maxLeverage: 2 };
    expect(liveSize(intent({ share: 1 }), { ...CFG, leverage: 25 }, small).notionalUsd).toBe(2000);
  });

  it("менше за мінімум біржі — ордера немає взагалі, а не «хоч трохи»", () => {
    const size = liveSize(intent(), { ...CFG, capitalUsd: 10 }, INST);
    expect(size.qty).toBe(0);
    expect(size.reason).toBe("min_qty");
  });

  it("обсяг нижче мінімального теж зупиняє ордер", () => {
    const big: LiveInstrument = { ...INST, minNotional: 1000 };
    expect(liveSize(intent(), CFG, big).reason).toBe("min_notional");
  });

  it("без стопа розмір бота в R не рахується", () => {
    expect(liveSize(intent({ stop: null }), CFG, INST).reason).toBe("no_stop");
    expect(liveSize(intent({ stop: 50_000 }), CFG, INST).reason).toBe("no_stop");
  });
});

describe("ідентифікатор ордера", () => {
  it("розбирається назад і вміщується в межі бірж", () => {
    const id = clientId("cm10", "p123456", "sl", orderStamp(NOW));
    expect(id.length).toBeLessThanOrEqual(36);
    expect(parseClientId(id)).toEqual({ bot: "cm10", key: "p123456", role: "sl" });
    expect(parseClientId(clientId("hvt", "o7", "entry", orderStamp(NOW)))).toEqual({ bot: "hvt", key: "o7", role: "entry" });
  });

  it("ордери, поставлені до мітки, впізнаються так само", () => {
    expect(parseClientId("hvt-o7")).toEqual({ bot: "hvt", key: "o7", role: "entry" });
    expect(parseClientId("cm10-p123456-sl")).toEqual({ bot: "cm10", key: "p123456", role: "sl" });
  });

  it("та сама лімітка, поставлена заново, дістає інший ідентифікатор", () => {
    // Інакше Bybit відповідає `110072 OrderLinkedID is duplicate` і ордер не ставиться взагалі.
    const first = clientId("ctr", "o1", "entry", orderStamp(NOW));
    const again = clientId("ctr", "o1", "entry", orderStamp(NOW + 30 * 60_000));
    expect(again).not.toBe(first);
    expect(parseClientId(again)).toEqual(parseClientId(first));
  });

  it("чужий ордер не впізнається як наш", () => {
    expect(parseClientId("")).toBeNull();
    expect(parseClientId("my-manual-order-1")).toBeNull();
    expect(parseClientId("x-o1")).toBeNull();
  });
});

describe("звірка наміру з рахунком", () => {
  it("намір без ордера — ставимо ордер", () => {
    const actions = run({ intents: [intent()] });
    expect(types(actions)).toEqual(["place"]);
    const place = actions[0] as Extract<LiveAction, { type: "place" }>;
    expect(place.qty).toBe(0.005);
    const stamp = orderStamp(NOW);
    expect(place.ids).toEqual({ entry: `hvt-o1_${stamp}`, stop: `hvt-o1_${stamp}-sl`, target: `hvt-o1_${stamp}-tp` });
  });

  it("той самий ордер уже стоїть — не чіпаємо", () => {
    expect(run({ intents: [intent()], orders: [order({ qty: 0.005 })] })).toEqual([]);
  });

  it("стратегія переставила ордер — знімаємо старий і ставимо новий", () => {
    const actions = run({ intents: [intent({ entry: 48_000, stop: 47_000 })], orders: [order({ qty: 0.005 })] });
    expect(types(actions)).toEqual(["cancel", "place"]);
    expect((actions[0] as Extract<LiveAction, { type: "cancel" }>).reason).toBe("moved");
    // Новий ордер іде з новою міткою, інакше біржа відмовить дублем ідентифікатора.
    const place = actions[1] as Extract<LiveAction, { type: "place" }>;
    expect(place.ids.entry).not.toBe(order().clientId);
  });

  it("дрейф капіталу в режимі коштів рахунку ордер не переставляє", () => {
    // 0.005 → 0.0053 це 6%: у режимі `account` розмір пливе щокроку, і переставляти лімітку
    // через таку різницю означало б щопівгодини втрачати місце в черзі стакана.
    expect(run({ intents: [intent()], orders: [order({ qty: 0.0053 })] })).toEqual([]);
    // А різниця понад смугу — вже інший розмір, і ордер переставляється.
    expect(types(run({ intents: [intent()], orders: [order({ qty: 0.007 })] }))).toEqual(["cancel", "place"]);
  });

  it("два ордери під одним ключем — зайвий знімається", () => {
    // Слід невдалого зняття: лишити обидва означає торгувати подвійним розміром.
    const actions = run({
      intents: [intent()],
      orders: [order({ clientId: "hvt-o1_aaa", id: "x1", qty: 0.005 }), order({ clientId: "hvt-o1_bbb", id: "x2", qty: 0.005 })],
    });
    expect(types(actions)).toEqual(["cancel"]);
    const cancel = actions[0] as Extract<LiveAction, { type: "cancel" }>;
    expect(cancel.order.id).toBe("x2");
  });

  it("наш ордер, якого в намірі вже немає, знімається", () => {
    const actions = run({ orders: [order()] });
    expect(types(actions)).toEqual(["cancel"]);
    expect((actions[0] as Extract<LiveAction, { type: "cancel" }>).reason).toBe("no_intent");
  });

  it("чужий ордер на тому самому рахунку не чіпається", () => {
    expect(run({ orders: [order({ clientId: "руками-1" })] })).toEqual([]);
    // І ордер іншого бота — теж не наша справа.
    expect(run({ orders: [order({ clientId: "ctr-o1" })] })).toEqual([]);
  });

  it("відкрита паперова позиція тримає стоп і тейк у стані стратегії", () => {
    const actions = run({ intents: [intent({ key: "o1", role: "position", stop: 49_500 })], positions: [position()] });
    expect(types(actions)).toEqual(["protect"]);
    const protect = actions[0] as Extract<LiveAction, { type: "protect" }>;
    expect(protect.intent.stop).toBe(49_500);
  });

  it("захист, який уже стоїть на біржі, не перевиставляється", () => {
    // Bybit на повторі того самого стопа й тейка відповідає 34040 not modified, тож щоциклу
    // йшов зайвий запит і червонів крок. Округлення до кроку ціни збігом не вважається різницею.
    const held = intent({ role: "position", stop: 49_000, target: 52_000 });
    expect(run({ intents: [held], positions: [position({ guard: { stop: 49_000, target: 52_000 } })] })).toEqual([]);
    expect(run({ intents: [intent({ role: "position", stop: 49_000.07, target: 52_000 })], positions: [position({ guard: { stop: 49_000, target: 52_000 } })] })).toEqual([]);
    // Намір без рівнів і позиція без них — теж нічого робити (так тримає позиції кошик).
    expect(run({ intents: [intent({ role: "position", stop: null, target: null })], positions: [position({ guard: { stop: null, target: null } })] })).toEqual([]);
    // А рівень, який на біржі є, а в намірі його немає, знімається — це вже різниця.
    expect(types(run({ intents: [intent({ role: "position", stop: null, target: null })], positions: [position({ guard: { stop: null, target: 52_000 } })] }))).toEqual(["protect"]);
  });

  it("підтягнутий стоп доїжджає до біржі", () => {
    const held = intent({ role: "position", stop: 49_500, target: 52_000 });
    // Родина каналу щодня підтягує стоп — це єдине, заради чого дія `protect` взагалі потрібна.
    expect(types(run({ intents: [held], positions: [position({ guard: { stop: 49_000, target: 52_000 } })] }))).toEqual(["protect"]);
    // Позиція без стопа теж не лишається без нього.
    expect(types(run({ intents: [held], positions: [position({ guard: { stop: null, target: 52_000 } })] }))).toEqual(["protect"]);
    // Біржа, яка захист не віддає (Binance тримає його окремими ордерами), отримує його наосліп.
    expect(types(run({ intents: [held], positions: [position()] }))).toEqual(["protect"]);
  });

  it("пропущений вхід лімітки не наздоганяється", () => {
    const actions = run({ intents: [intent({ role: "position", at: NOW - 3_600_000 })] });
    expect(types(actions)).toEqual(["skip"]);
    expect((actions[0] as Extract<LiveAction, { type: "skip" }>).reason).toBe("missed");
  });

  it("ринковому боту дається вікно на запізнілий вхід, і лише воно", () => {
    const fresh = run({ intents: [intent({ role: "position", kind: "market", at: NOW - 60_000 })] });
    expect(types(fresh)).toEqual(["place"]);
    const stale = run({ intents: [intent({ role: "position", kind: "market", at: NOW - 10 * 60_000 })] });
    expect((stale[0] as Extract<LiveAction, { type: "skip" }>).reason).toBe("missed");
  });

  it("пауза зупиняє входи, але не захист і не виходи", () => {
    const cfg = { ...CFG, status: "paused" as const };
    const entry = run({ cfg, intents: [intent()] });
    expect(types(entry)).toEqual(["skip"]);
    expect((entry[0] as Extract<LiveAction, { type: "skip" }>).reason).toBe("paused");
    // Захист відкритої позиції працює й на паузі.
    expect(types(run({ cfg, intents: [intent({ role: "position" })], positions: [position()] }))).toEqual(["protect"]);
    // Як і закриття того, чого в намірі вже немає.
    expect(types(run({ cfg, positions: [position()] }))).toEqual(["close"]);
  });

  it("позиція, якої немає в намірі, закривається — це головний вихід", () => {
    const actions = run({ positions: [position()] });
    expect(types(actions)).toEqual(["close"]);
    expect((actions[0] as Extract<LiveAction, { type: "close" }>).reason).toBe("no_intent");
  });

  it("позицію монети, яку веде інший бот, не закриваємо", () => {
    expect(run({ positions: [position()], foreign: new Set(["BTCUSDT"]) })).toEqual([]);
  });

  it("добір іде до вже відкритої позиції, а звичайний вхід — ні", () => {
    expect(types(run({ intents: [intent({ role: "add", share: 0.25 })], positions: [position()] }))).toEqual(["place"]);
    expect(run({ intents: [intent({ role: "entry" })], positions: [position()] })).toEqual([]);
  });

  it("монета під наміром не закривається: біржа наливає раніше, ніж це бачить папір", () => {
    // Лімітка в намірі, а позиція вже є — це нормальне вікно між виконанням на біржі й паперовим
    // кроком. Закриття тут означало б вихід одразу після входу, щоциклу й за комісію.
    expect(types(run({ intents: [intent({ role: "entry" })], positions: [position()] }))).not.toContain("close");
    expect(types(run({ intents: [intent({ role: "add", share: 0.25 })], positions: [position()] }))).not.toContain("close");
    // А позиція в монеті, по якій наміру немає зовсім, закривається.
    expect(types(run({ intents: [intent({ symbol: "ETHUSDT" })], positions: [position()] }))).toContain("close");
  });

  it("розмір підганяється лише там, де цього хоче стратегія", () => {
    const held = intent({ role: "position", kind: "market", stop: null, target: null, share: 0.5, resize: true });
    // Намір 0.5 × $1000 = $500 за ціною 50 000 → 0.01, а стоїть 0.1: зменшуємо.
    const actions = run({ bot: "trend", cfg: TREND_CFG, intents: [held], positions: [position()] });
    expect(types(actions)).toEqual(["protect", "resize"]);
    const resize = actions[1] as Extract<LiveAction, { type: "resize" }>;
    expect(resize.reduce).toBe(true);
    expect(resize.qty).toBeCloseTo(0.09, 8);
    // Без resize той самий намір розміру не чіпає.
    expect(types(run({ bot: "trend", cfg: TREND_CFG, intents: [{ ...held, resize: false }], positions: [position()] }))).toEqual(["protect"]);
  });

  it("невелика різниця розміру в кошика лишається в межах смуги", () => {
    const held = intent({ role: "position", kind: "market", stop: null, target: null, share: 0.5, resize: true });
    expect(types(run({ bot: "trend", cfg: TREND_CFG, intents: [held], positions: [position({ qty: 0.0105 })] }))).toEqual(["protect"]);
  });

  it("капітал з коштів рахунку: розмір іде за рахунком у обидва боки", () => {
    // Прохання користувача дослівно: $130 на рахунку, частка 10% і плече 5 дають позицію на $65.
    const cfg: LiveConfig = { ...CFG, capitalMode: "account", leverage: 5, capitalUsd: 1_000_000 };
    const inst: LiveInstrument = { symbol: "DOTUSDT", tick: 0.001, step: 0.1, minQty: 0.1, minNotional: 5, maxLeverage: 25 };
    const held = intent({ symbol: "DOTUSDT", kind: "market", entry: 1, stop: null, target: null, share: 0.1 });
    const size = (equity: number | null) => liveSize(held, { ...cfg, capitalUsd: liveCapital(cfg, equity) }, inst).notionalUsd;
    expect(size(130)).toBeCloseTo(65, 6);
    // Заробив — наступна позиція більша; просів — менша. Число з налаштувань не бере участі зовсім.
    expect(size(260)).toBeCloseTo(130, 6);
    expect(size(65)).toBeCloseTo(32.5, 6);
    // Біржа грошей не віддала: входу немає, бо розмір рахувати нема від чого.
    expect(liveSize(held, { ...cfg, capitalUsd: liveCapital(cfg, null) }, inst).reason).toBe("no_capital");
    // У фіксованому режимі кошти рахунку не впливають ні на що.
    expect(liveCapital({ ...cfg, capitalMode: "fixed", capitalUsd: 100 }, 130)).toBe(100);
  });

  it("контракт, якого біржа не дає, пропускається з причиною", () => {
    const actions = run({ intents: [intent({ symbol: "FOOUSDT" })] });
    expect((actions[0] as Extract<LiveAction, { type: "skip" }>).reason).toBe("no_instrument");
  });

  it("кожна причина пропуску має підпис для застосунку", () => {
    const reasons = ["paused", "missed", "no_instrument", "min_qty", "min_notional", "no_stop", "no_capital"] as const;
    for (const r of reasons) expect(SKIP_REASON[r]).toBeTruthy();
  });
});

// ── Підпис запитів ──────────────────────────────────────────────────────────

/** Перехоплювач запитів: віддає заготовлену відповідь і запам'ятовує, що пішло на біржу. */
function recorder(body: unknown, status = 200) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    calls.push({ url, init: init ?? {} });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  return { calls, fetcher };
}

const header = (init: RequestInit, name: string) => (init.headers as Record<string, string>)[name];

describe("підпис запитів Bybit", () => {
  it("підписує timestamp + ключ + вікно + тіло", async () => {
    const { calls, fetcher } = recorder({ retCode: 0, retMsg: "OK", result: { list: [] } });
    const acc = new BybitAccount("KEY", "SECRET", fetcher, "https://api.bybit.test", () => 1_700_000_000_000);
    await acc.positions();
    const [{ url, init }] = calls;
    const query = url.split("?")[1]!;
    expect(header(init, "X-BAPI-API-KEY")).toBe("KEY");
    expect(header(init, "X-BAPI-TIMESTAMP")).toBe("1700000000000");
    expect(header(init, "X-BAPI-SIGN")).toBe(await hmacHex("SECRET", `1700000000000KEY5000${query}`));
  });

  it("ордер входу несе стоп і тейк, щоб позиція не лишилась без захисту", async () => {
    const instruments = { retCode: 0, retMsg: "OK", result: { list: [{ symbol: "BTCUSDT", priceFilter: { tickSize: "0.1" }, lotSizeFilter: { qtyStep: "0.001", minOrderQty: "0.001" }, leverageFilter: { maxLeverage: "25" } }] } };
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const fetcher = async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
      return new Response(JSON.stringify(url.includes("instruments-info") ? instruments : { retCode: 0, retMsg: "OK", result: {} }), { status: 200 });
    };
    const acc = new BybitAccount("KEY", "SECRET", fetcher, "https://api.bybit.test", () => 1);
    await acc.place({
      symbol: "BTCUSDT",
      side: "long",
      kind: "limit",
      price: 50_000.07,
      qty: 0.005,
      stop: 49_000.07,
      target: 52_000.07,
      clientId: "hvt-o1",
      stopClientId: "hvt-o1-sl",
      targetClientId: "hvt-o1-tp",
    });
    const create = calls.find((c) => c.url.includes("/v5/order/create"))!;
    expect(create.body).toMatchObject({
      category: "linear",
      symbol: "BTCUSDT",
      side: "Buy",
      orderType: "Limit",
      qty: "0.005",
      orderLinkId: "hvt-o1",
      positionIdx: 0,
      // Лонг округлюється вниз: купити не дорожче за намір, стоп не ближче до ціни.
      price: "50000",
      stopLoss: "49000",
      takeProfit: "52000",
    });
  });

  // Єдиний рахунок (UTA): запиту «режим маржі на символ» там немає — Bybit відповідає 100028.
  const unified = (marginMode: string) => {
    const calls: string[] = [];
    const fetcher = async (url: string) => {
      calls.push(url);
      if (url.includes("/v5/position/switch-isolated")) return new Response(JSON.stringify({ retCode: 100028, retMsg: "unified account is forbidden", result: {} }), { status: 200 });
      if (url.includes("/v5/account/info")) return new Response(JSON.stringify({ retCode: 0, retMsg: "OK", result: { marginMode } }), { status: 200 });
      return new Response(JSON.stringify({ retCode: 0, retMsg: "OK", result: {} }), { status: 200 });
    };
    return { calls, acc: new BybitAccount("KEY", "SECRET", fetcher, "https://api.bybit.test", () => 1) };
  };

  it("на єдиному рахунку ізольована маржа при перехресному рахунку зупиняє вхід", async () => {
    const { acc } = unified("REGULAR_MARGIN");
    await expect(acc.setLeverage("BTCUSDT", 5, "isolated")).rejects.toThrow(/isolated/);
  });

  it("на єдиному рахунку збіг режимів пропускає плече далі, а другий символ уже не питає switch-isolated", async () => {
    const { acc, calls } = unified("ISOLATED_MARGIN");
    await acc.setLeverage("BTCUSDT", 5, "isolated");
    await acc.setLeverage("ETHUSDT", 5, "isolated");
    expect(calls.filter((u) => u.includes("switch-isolated"))).toHaveLength(1);
    expect(calls.filter((u) => u.includes("/v5/account/info"))).toHaveLength(1);
    expect(calls.filter((u) => u.includes("set-leverage"))).toHaveLength(2);
  });

  it("перехресна маржа бота на ізольованому рахунку входу не блокує: це суворіше за задумане", async () => {
    const { acc } = unified("ISOLATED_MARGIN");
    await expect(acc.setLeverage("BTCUSDT", 5, "cross")).resolves.toBeUndefined();
  });

  // Напрямок закритої позиції Bybit прямо не каже: у звіті є лише `side` з «Buy, Sell», і
  // документація не уточнює, чия це сторона. Тому бік рахується з грошей, які прислала сама біржа.
  const closed = (over: Record<string, string>) => ({
    symbol: "TAOUSDT",
    orderId: "o-1",
    qty: "0.384",
    closedSize: "0.384",
    cumEntryValue: "63.88",
    avgEntryPrice: "166.37",
    cumExitValue: "65.17",
    avgExitPrice: "169.72",
    closedPnl: "1.1982",
    openFee: "0.02299899",
    closeFee: "0.06517248",
    leverage: "5",
    createdTime: "1798617826000",
    updatedTime: "1798618079000",
    ...over,
  });

  it("закриті позиції: бік рахується з грошей, а не з поля side", async () => {
    const { calls, fetcher } = recorder({
      retCode: 0,
      retMsg: "OK",
      result: {
        list: [
          // Лонг: вийшли дорожче, ніж зайшли, і це сходиться з результатом біржі.
          closed({}),
          // Шорт: ціна впала, а позиція в плюсі — зворотний бік тієї самої арифметики.
          closed({ orderId: "o-2", avgEntryPrice: "100", avgExitPrice: "98", cumEntryValue: "100", cumExitValue: "98", closedPnl: "1.9", openFee: "0.05", closeFee: "0.05" }),
          // Лонг, який комісії завели в мінус: знак результату тут уже не збігається з рухом ціни,
          // і саме на таких рядках наївне «плюс означає лонг» помилялось би.
          closed({ orderId: "o-3", avgEntryPrice: "100", avgExitPrice: "100.02", cumEntryValue: "100", cumExitValue: "100.02", closedPnl: "-0.08", openFee: "0.05", closeFee: "0.05" }),
        ],
      },
    });
    const acc = new BybitAccount("KEY", "SECRET", fetcher, "https://api.bybit.test", () => 1);
    const rows = await acc.closedPnl!(50);
    expect(calls[0].url).toContain("/v5/position/closed-pnl?category=linear&limit=50");
    expect(rows.map((r) => r.side)).toEqual(["long", "short", "long"]);
    expect(rows[0]).toMatchObject({ symbol: "TAOUSDT", qty: 0.384, entry: 166.37, exit: 169.72, pnlUsd: 1.1982, leverage: 5 });
    // Комісії відкриття й закриття разом: скільки з результату з'їв сам обіг.
    expect(rows[0].feeUsd).toBeCloseTo(0.08817147, 8);
    expect(rows[0].closedAt).toBe(new Date(1798618079000).toISOString());
  });

  it("закриті позиції: межі сторінки біржі не перевищуються", async () => {
    const { calls, fetcher } = recorder({ retCode: 0, retMsg: "OK", result: { list: [] } });
    const acc = new BybitAccount("KEY", "SECRET", fetcher, "https://api.bybit.test", () => 1);
    await acc.closedPnl!(500);
    expect(calls[0].url).toContain("limit=100");
  });

  // Режим позиції на Bybit задається на символ: хеджовий відповідає 10001 на positionIdx 0.
  const hedged = () => {
    const sent: Record<string, unknown>[] = [];
    let first = true;
    const fetcher = async (url: string, init?: RequestInit) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (url.includes("instruments-info")) return new Response(JSON.stringify({ retCode: 0, retMsg: "OK", result: { list: [{ symbol: "LTCUSDT", priceFilter: { tickSize: "0.01" }, lotSizeFilter: { qtyStep: "0.1", minOrderQty: "0.1" }, leverageFilter: { maxLeverage: "12.5" } }] } }), { status: 200 });
      sent.push(body);
      if (url.includes("/v5/order/create") && first) {
        first = false;
        return new Response(JSON.stringify({ retCode: 10001, retMsg: "position idx not match position mode", result: {} }), { status: 200 });
      }
      return new Response(JSON.stringify({ retCode: 0, retMsg: "OK", result: {} }), { status: 200 });
    };
    return { sent, acc: new BybitAccount("KEY", "SECRET", fetcher, "https://api.bybit.test", () => 1) };
  };

  it("хеджовий символ: вхід повторюється з індексом свого боку, далі індекс уже відомий", async () => {
    const { acc, sent } = hedged();
    const order = { symbol: "LTCUSDT", side: "long", kind: "limit", price: 100, qty: 1, stop: 90, target: 120, clientId: "ctr-o1", stopClientId: "ctr-o1-sl", targetClientId: "ctr-o1-tp" } as const;
    await acc.place(order);
    expect(sent.map((b) => b.positionIdx)).toEqual([0, 1]);
    // Закриття лонга: ордер на продаж, але індекс — позиції, яку закриваємо.
    await acc.closePosition("LTCUSDT", "long", 1);
    expect(sent.at(-1)).toMatchObject({ side: "Sell", reduceOnly: true, positionIdx: 1 });
    await acc.protect("LTCUSDT", "short", 1, 110, 80);
    expect(sent.at(-1)).toMatchObject({ positionIdx: 2 });
  });

  it("позиція несе свій стоп і тейк: їх видно в тому ж запиті, без зайвого", async () => {
    const { calls, fetcher } = recorder({
      retCode: 0,
      retMsg: "OK",
      result: { list: [{ symbol: "BTCUSDT", side: "Buy", size: "0.1", avgPrice: "50000", unrealisedPnl: "1", liqPrice: "", stopLoss: "49000", takeProfit: "" }] },
    });
    const acc = new BybitAccount("KEY", "SECRET", fetcher, "https://api.bybit.test", () => 1);
    const [pos] = await acc.positions();
    expect(pos).toMatchObject({ symbol: "BTCUSDT", side: "long", liq: null, guard: { stop: 49_000, target: null } });
    expect(calls).toHaveLength(1);
  });

  it("«стоп і тейк уже такі самі» не вважається помилкою", async () => {
    const fetcher = async (url: string) =>
      new Response(
        JSON.stringify(
          url.includes("instruments-info")
            ? { retCode: 0, retMsg: "OK", result: { list: [{ symbol: "BTCUSDT", priceFilter: { tickSize: "0.1" }, lotSizeFilter: { qtyStep: "0.001", minOrderQty: "0.001" }, leverageFilter: { maxLeverage: "25" } }] } }
            : { retCode: 34040, retMsg: "not modified", result: {} },
        ),
        { status: 200 },
      );
    const acc = new BybitAccount("KEY", "SECRET", fetcher, "https://api.bybit.test", () => 1);
    await expect(acc.protect("BTCUSDT", "long", 0.1, 49_000, 52_000)).resolves.toBeUndefined();
  });

  it("«ордера вже немає» не вважається помилкою", async () => {
    const { fetcher } = recorder({ retCode: 110001, retMsg: "order does not exist", result: {} });
    const acc = new BybitAccount("KEY", "SECRET", fetcher, "https://api.bybit.test", () => 1);
    await expect(acc.cancel("BTCUSDT", order())).resolves.toBeUndefined();
  });

  it("заборонена локація видно в тексті помилки", async () => {
    const { fetcher } = recorder({}, 451);
    const acc = new BybitAccount("KEY", "SECRET", fetcher, "https://api.bybit.test", () => 1);
    await expect(acc.positions()).rejects.toThrow(/заборонена локація/);
  });

  it("у тексті помилки немає ні ключа, ні підпису", async () => {
    const { fetcher } = recorder({ retCode: 10003, retMsg: "invalid api key", result: {} });
    const acc = new BybitAccount("SUPER-KEY", "SUPER-SECRET", fetcher, "https://api.bybit.test", () => 1);
    const err = await acc.positions().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ExchangeError);
    expect(String(err)).not.toContain("SUPER-KEY");
    expect(String(err)).not.toContain("SUPER-SECRET");
  });
});

describe("підпис запитів Binance", () => {
  it("підписує рядок запиту разом із часом і вікном", async () => {
    const { calls, fetcher } = recorder([]);
    const acc = new BinanceAccount("KEY", "SECRET", fetcher, "https://fapi.binance.test", () => 1_700_000_000_000);
    await acc.positions();
    const query = calls[0]!.url.split("?")[1]!;
    const [payload, signature] = query.split("&signature=");
    expect(payload).toBe("recvWindow=5000&timestamp=1700000000000");
    expect(signature).toBe(await hmacHex("SECRET", payload!));
    expect(header(calls[0]!.init, "X-MBX-APIKEY")).toBe("KEY");
  });

  it("захист ставиться окремими ордерами, бо інакше Binance не вміє", async () => {
    const info = {
      symbols: [
        {
          symbol: "BTCUSDT",
          contractType: "PERPETUAL",
          quoteAsset: "USDT",
          filters: [
            { filterType: "PRICE_FILTER", tickSize: "0.10" },
            { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001" },
            { filterType: "MIN_NOTIONAL", notional: "5" },
          ],
        },
      ],
    };
    const calls: string[] = [];
    const fetcher = async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify(url.includes("exchangeInfo") ? info : url.includes("openOrders") ? [] : {}), { status: 200 });
    };
    const acc = new BinanceAccount("KEY", "SECRET", fetcher, "https://fapi.binance.test", () => 1);
    await acc.place({
      symbol: "BTCUSDT",
      side: "long",
      kind: "market",
      price: 50_000,
      qty: 0.005,
      stop: 49_000,
      target: 52_000,
      clientId: "evt-p1",
      stopClientId: "evt-p1-sl",
      targetClientId: "evt-p1-tp",
    });
    const orders = calls.filter((u) => u.includes("/fapi/v1/order"));
    expect(orders).toHaveLength(3);
    expect(orders[1]).toContain("type=STOP_MARKET");
    expect(orders[1]).toContain("closePosition=true");
    expect(orders[2]).toContain("type=TAKE_PROFIT_MARKET");
  });
});

// ── Ключі бірж ──────────────────────────────────────────────────────────────

/** Найменша підробка D1: тільки те, що потрібно `keys.ts` — один рядок за біржею та всі рядки. */
function fakeDb(rows: Partial<Record<"bybit" | "binance", Omit<ExchangeKeyRow, "exchange">>>): D1Database {
  const list = Object.entries(rows).map(([exchange, r]) => ({ exchange, ...r }));
  const prepare = () => {
    let args: unknown[] = [];
    const stmt = {
      bind: (...a: unknown[]) => {
        args = a;
        return stmt;
      },
      first: async () => list.find((r) => r.exchange === args[0]) ?? null,
      all: async () => ({ results: list }),
      run: async () => ({}),
    };
    return stmt;
  };
  return { prepare } as unknown as D1Database;
}

const ROW: Omit<ExchangeKeyRow, "exchange"> = { api_key: "pageKEY1234abcd", api_secret: "pageSECRET9876wxyz", demo: "off", updated_at: "2026-12-27T22:00:00.000Z" };

describe("ключі бірж", () => {
  it("перевіряє форму ключа, а не його правильність", () => {
    expect(checkKeyPair("", "secret12345")).toBe("Ключ порожній");
    expect(checkKeyPair("short", "secret12345")).toContain("закороткий");
    expect(checkKeyPair("x".repeat(129), "secret12345")).toContain("задовгий");
    expect(checkKeyPair("key with space", "secret12345")).toContain("пробіл");
    expect(checkKeyPair("key\"quoted\"x", "secret12345")).toContain("символи");
    expect(checkKeyPair("abcDEF1234567890", "AbCdEf-_1234/5678+=")).toBeNull();
  });

  it("показує лише хвіст ключа", () => {
    expect(keyTail("pageKEY1234abcd")).toBe("abcd");
  });

  it("знає демо-адреси обох бірж", () => {
    expect(exchangeHost("bybit", false)).toBe("https://api.bybit.com");
    expect(exchangeHost("bybit", true)).toBe("https://api-demo.bybit.com");
    expect(exchangeHost("binance", false)).toBe("https://fapi.binance.com");
    expect(exchangeHost("binance", true)).toBe("https://testnet.binancefuture.com");
  });

  it("ключ зі сторінки має перевагу над секретом", async () => {
    const got = await credentials(fakeDb({ bybit: ROW }), "bybit", { key: "secretKEY123456", secret: "secretSECRET123" });
    expect(got).toEqual({ key: ROW.api_key, secret: ROW.api_secret, demo: false });
  });

  it("без рядка в базі бере секрет, а без секрету — нічого", async () => {
    const db = fakeDb({});
    expect(await credentials(db, "bybit", { key: "secretKEY123456", secret: "secretSECRET123" })).toEqual({
      key: "secretKEY123456",
      secret: "secretSECRET123",
      demo: false,
    });
    expect(await credentials(db, "bybit", {})).toBeNull();
    expect(await credentials(db, "bybit", { key: "secretKEY123456" })).toBeNull();
  });

  it("демо-режим задається лише ключем зі сторінки", async () => {
    const got = await credentials(fakeDb({ binance: { ...ROW, demo: "on" } }), "binance", {});
    expect(got?.demo).toBe(true);
  });

  it("стан ключів не містить самих значень", async () => {
    const states = await keyStates(fakeDb({ bybit: ROW }), { bybit: true, binance: true });
    const asText = JSON.stringify(states);
    expect(asText).not.toContain(ROW.api_key);
    expect(asText).not.toContain(ROW.api_secret);
    expect(states.bybit).toEqual({ set: true, source: "page", tail: "abcd", demo: false, updatedAt: ROW.updated_at, secretToo: true });
    expect(states.binance).toEqual({ set: true, source: "secret", tail: null, demo: false, updatedAt: null, secretToo: true });
  });

  it("без ключів стан порожній", async () => {
    const states = await keyStates(fakeDb({}), { bybit: false, binance: false });
    expect(states.bybit).toEqual({ set: false, source: null, tail: null, demo: false, updatedAt: null, secretToo: false });
  });
});

// ── Відмови біржі ───────────────────────────────────────────────────────────

describe("тіло відмови біржі", () => {
  /**
   * Регресія 28.12: кнопка «Перевірити» показувала «Біржа відмовила: This ReadableStream is
   * currently locked to a reader» замість справжньої причини. `res.json()` на HTML-сторінці
   * блокування падав, замкнувши потік, а `res.body.cancel()` у catch кидав другу помилку, і вона
   * затирала першу. Тому тут скрізь справжній `Response`: підробка цього не відтворила б.
   */
  const page = '<html><head><title>451</title></head><body>Service unavailable from a restricted location</body></html>';

  it("binance: 451 сторінкою HTML читається як заборонена локація", async () => {
    const acc = new BinanceAccount("KEY12345", "SECRET", async () => new Response(page, { status: 451 }), "https://fapi.test", () => 1);
    await expect(acc.available()).rejects.toThrow(/HTTP 451 \(заборонена локація\)/);
    await expect(acc.available()).rejects.not.toThrow(/ReadableStream/);
  });

  it("binance: JSON-відмова віддає код і текст біржі", async () => {
    const body = JSON.stringify({ code: -2015, msg: "Invalid API-key, IP, or permissions for action." });
    const acc = new BinanceAccount("KEY12345", "SECRET", async () => new Response(body, { status: 401 }), "https://fapi.test", () => 1);
    await expect(acc.available()).rejects.toThrow(/-2015 Invalid API-key/);
  });

  it("bybit: текст відмови доходить до журналу", async () => {
    const body = JSON.stringify({ retCode: 10003, retMsg: "API key is invalid" });
    const acc = new BybitAccount("KEY12345", "SECRET", async () => new Response(body, { status: 400 }), "https://api.bybit.test", () => 1);
    await expect(acc.available()).rejects.toThrow(/HTTP 400 API key is invalid/);
  });

  it("ключ не потрапляє в текст помилки навіть із тіла біржі", async () => {
    // Тіло пишуть біржі; покладатись на те, що вони ніколи не повторять ключ, не варто.
    expect(errorBody("rejected key SUPERSECRETKEY1 here", "SUPERSECRETKEY1").msg).not.toContain("SUPERSECRETKEY1");
    expect(errorBody(JSON.stringify({ msg: "bad key SUPERSECRETKEY1" }), "SUPERSECRETKEY1").msg).toBe("bad key (ключ)");
  });

  it("порожнє тіло не ламає повідомлення", async () => {
    const acc = new BinanceAccount("KEY12345", "SECRET", async () => new Response("", { status: 500 }), "https://fapi.test", () => 1);
    await expect(acc.available()).rejects.toThrow(/HTTP 500/);
  });
});
