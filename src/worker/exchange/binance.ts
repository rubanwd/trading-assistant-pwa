import { parseClientId, roundTick, type LiveInstrument, type MarginMode } from "../../shared/live";
import {
  ExchangeError,
  errorBody,
  hmacHex,
  type AccountFunds,
  type ExchangeAccount,
  type ExchangeOrder,
  type ExchangePosition,
  type FetchLike,
  type PlaceOrder,
} from "./types";

/**
 * Торговий рахунок Binance: USDⓈ-M ф'ючерси (`fapi`).
 *
 * ЗАСТЕРЕЖЕННЯ, яке стосується всього файлу: публічний Binance відповідає рушію в ЄС HTTP 451
 * (перевірено на проді, див. README). Приватні запити йдуть з того самого Durable Object у
 * юрисдикції `eu`, тож реальна торгівля на Binance звідси, найімовірніше, просто не запуститься.
 * Код написано, бо користувач попросив обидві біржі, і щоб вибір залишався в налаштуваннях;
 * робоча біржа — Bybit. Відмову 451 видно в журналі бота на сторінці «Трейдінг».
 *
 * Рахунок має бути в односторонньому режимі (One-way, `dualSidePosition: false`).
 *
 * Відмінність від Bybit: ордер входу не вміє нести TP/SL, тож захист ставиться двома окремими
 * ордерами `STOP_MARKET` і `TAKE_PROFIT_MARKET` з `closePosition: true`. Вони стоять поруч із
 * входом і спрацьовують на ту позицію, яка на той момент є; якщо вхід так і не налився, тригер
 * спрацює вхолосту й зникне.
 *
 * Підпис: HMAC-SHA256 від рядка запиту (з `timestamp` і `recvWindow`), hex, параметром `signature`;
 * ключ у заголовку `X-MBX-APIKEY`.
 */

const RECV_WINDOW = "5000";

/** Коди, які не є поломкою. */
const ALREADY_OK = new Set([-4046, -4047, -4059, -4028]); // плече/маржа вже такі самі
const GONE = new Set([-2011, -2013]); // ордера вже немає

const SIDE: Record<"long" | "short", "BUY" | "SELL"> = { long: "BUY", short: "SELL" };
const num = (v: unknown): number => Number(v ?? 0) || 0;

/** Крок із фільтра: Binance віддає його як "0.00100000". */
const stepOf = (filters: { filterType: string; tickSize?: string; stepSize?: string; notional?: string }[], type: string, field: "tickSize" | "stepSize" | "notional") =>
  num(filters.find((f) => f.filterType === type)?.[field]);

export class BinanceAccount implements ExchangeAccount {
  readonly name = "binance";
  private cache = new Map<string, LiveInstrument>();

  constructor(
    private readonly apiKey: string,
    private readonly apiSecret: string,
    private readonly fetcher: FetchLike = (input, init) => fetch(input, init),
    private readonly base = "https://fapi.binance.com",
    private readonly now: () => number = Date.now,
  ) {}

  async instruments(symbols: string[]): Promise<Map<string, LiveInstrument>> {
    if (symbols.some((s) => !this.cache.has(s))) {
      const res = await this.get<{
        symbols: { symbol: string; contractType: string; quoteAsset: string; filters: { filterType: string; tickSize?: string; stepSize?: string; notional?: string; minQty?: string }[] }[];
      }>("/fapi/v1/exchangeInfo", {}, false);
      for (const s of res.symbols) {
        if (s.contractType !== "PERPETUAL" || s.quoteAsset !== "USDT") continue;
        this.cache.set(s.symbol, {
          symbol: s.symbol,
          tick: stepOf(s.filters, "PRICE_FILTER", "tickSize"),
          step: stepOf(s.filters, "LOT_SIZE", "stepSize"),
          minQty: num(s.filters.find((f) => f.filterType === "LOT_SIZE")?.minQty),
          minNotional: stepOf(s.filters, "MIN_NOTIONAL", "notional"),
          // Біржа віддає плече лише окремим запитом на кожен символ; стеля 125 для USDT-перпів.
          maxLeverage: 125,
        });
      }
    }
    const out = new Map<string, LiveInstrument>();
    for (const s of symbols) {
      const i = this.cache.get(s);
      if (i) out.set(s, i);
    }
    return out;
  }

  async available(): Promise<AccountFunds> {
    const res = await this.get<{ asset: string; balance: string; crossUnPnl: string; availableBalance: string }[]>("/fapi/v2/balance", {});
    const usdt = res.find((b) => b.asset === "USDT");
    if (!usdt) return { free: 0, equity: 0 };
    // Капітал рахунку = баланс плюс відкритий результат; вільне Binance рахує сам.
    return { free: num(usdt.availableBalance), equity: num(usdt.balance) + num(usdt.crossUnPnl) };
  }

  async positions(): Promise<ExchangePosition[]> {
    const res = await this.get<{ symbol: string; positionAmt: string; entryPrice: string; unRealizedProfit: string; liquidationPrice: string }[]>("/fapi/v2/positionRisk", {});
    return res
      .filter((p) => Math.abs(num(p.positionAmt)) > 0)
      .map((p) => {
        const amt = num(p.positionAmt);
        return {
          symbol: p.symbol,
          side: amt < 0 ? ("short" as const) : ("long" as const),
          qty: Math.abs(amt),
          entry: num(p.entryPrice),
          pnlUsd: num(p.unRealizedProfit),
          liq: num(p.liquidationPrice) || null,
        };
      });
  }

  async openOrders(): Promise<ExchangeOrder[]> {
    const res = await this.get<
      { orderId: number; clientOrderId: string; symbol: string; side: string; type: string; price: string; stopPrice: string; origQty: string; reduceOnly: boolean; closePosition: boolean }[]
    >("/fapi/v1/openOrders", {});
    return res.map((o) => {
      const protective = o.reduceOnly || o.closePosition;
      return {
        clientId: o.clientOrderId ?? "",
        id: String(o.orderId),
        symbol: o.symbol,
        side: o.side === "SELL" ? ("short" as const) : ("long" as const),
        kind: o.type.startsWith("STOP") || o.type.startsWith("TAKE_PROFIT") ? ("stop" as const) : o.type === "MARKET" ? ("market" as const) : ("limit" as const),
        role: protective ? (o.type.startsWith("TAKE_PROFIT") ? ("tp" as const) : ("sl" as const)) : ("entry" as const),
        price: num(o.price) || num(o.stopPrice),
        qty: num(o.origQty),
        reduceOnly: protective,
      };
    });
  }

  async setLeverage(symbol: string, leverage: number, margin: MarginMode): Promise<void> {
    await this.post("/fapi/v1/marginType", { symbol, marginType: margin === "isolated" ? "ISOLATED" : "CROSSED" }).catch((e) => {
      if (e instanceof ExchangeError && typeof e.code === "number" && ALREADY_OK.has(e.code)) return;
      throw e;
    });
    await this.post("/fapi/v1/leverage", { symbol, leverage: String(Math.round(leverage)) }).catch((e) => {
      if (e instanceof ExchangeError && typeof e.code === "number" && ALREADY_OK.has(e.code)) return;
      throw e;
    });
  }

  async place(o: PlaceOrder): Promise<void> {
    const inst = (await this.instruments([o.symbol])).get(o.symbol);
    const tick = inst?.tick ?? 0;
    const long = o.side === "long";
    const entry: Record<string, string> = {
      symbol: o.symbol,
      side: SIDE[o.side],
      quantity: String(o.qty),
      newClientOrderId: o.clientId,
    };
    if (o.kind === "limit") {
      entry.type = "LIMIT";
      entry.timeInForce = "GTC";
      entry.price = String(roundTick(o.price, tick, long));
    } else if (o.kind === "stop") {
      entry.type = "STOP_MARKET";
      entry.stopPrice = String(roundTick(o.price, tick, !long));
      entry.workingType = "CONTRACT_PRICE";
    } else {
      entry.type = "MARKET";
    }
    await this.post("/fapi/v1/order", entry);
    // Захист окремими ордерами: вхід у Binance TP/SL не несе.
    await this.guard(o.symbol, o.side, o.stop, o.target, { stop: o.stopClientId, target: o.targetClientId }, tick);
  }

  async cancel(symbol: string, order: ExchangeOrder): Promise<void> {
    await this.request("DELETE", "/fapi/v1/order", { symbol, orderId: order.id }).catch((e) => {
      if (e instanceof ExchangeError && typeof e.code === "number" && GONE.has(e.code)) return;
      throw e;
    });
  }

  /**
   * Оновлення стопа: Binance не змінює тригер на місці, тож старі захисні ордери знімаються й
   * ставляться наново. Поки їх немає (частки секунди між запитами), позиція без стопа — це ціна
   * підтягування стопа на цій біржі, і саме тому робоча біржа тут Bybit.
   */
  async protect(symbol: string, side: "long" | "short", _qty: number, stop: number | null, target: number | null, ids: { stop: string; target: string }): Promise<void> {
    const inst = (await this.instruments([symbol])).get(symbol);
    const open = await this.openOrders();
    // Звірка видає ордерам мітку спроби, тож захист, поставлений раніше, має інший рядок
    // ідентифікатора при тому самому намірі: шукаємо за ботом, ключем і роллю, а не за рядком.
    const want = [parseClientId(ids.stop), parseClientId(ids.target)].filter((p) => p !== null);
    const mine = (id: string): boolean => {
      const got = parseClientId(id);
      return !!got && want.some((w) => w.bot === got.bot && w.key === got.key && w.role === got.role);
    };
    for (const o of open) {
      if (o.symbol === symbol && mine(o.clientId)) await this.cancel(symbol, o);
    }
    await this.guard(symbol, side, stop, target, ids, inst?.tick ?? 0);
  }

  async closePosition(symbol: string, side: "long" | "short", qty: number): Promise<void> {
    await this.post("/fapi/v1/order", {
      symbol,
      side: SIDE[side === "long" ? "short" : "long"],
      type: "MARKET",
      quantity: String(qty),
      reduceOnly: "true",
    });
  }

  private async guard(symbol: string, side: "long" | "short", stop: number | null, target: number | null, ids: { stop: string; target: string }, tick: number): Promise<void> {
    const long = side === "long";
    const exit = SIDE[long ? "short" : "long"];
    if (stop !== null) {
      await this.post("/fapi/v1/order", {
        symbol,
        side: exit,
        type: "STOP_MARKET",
        stopPrice: String(roundTick(stop, tick, long)),
        closePosition: "true",
        workingType: "MARK_PRICE",
        newClientOrderId: ids.stop,
      });
    }
    if (target !== null) {
      await this.post("/fapi/v1/order", {
        symbol,
        side: exit,
        type: "TAKE_PROFIT_MARKET",
        stopPrice: String(roundTick(target, tick, long)),
        closePosition: "true",
        workingType: "MARK_PRICE",
        newClientOrderId: ids.target,
      });
    }
  }

  // ── Транспорт ─────────────────────────────────────────────────────────────

  private get<T>(path: string, params: Record<string, string>, signed = true): Promise<T> {
    return signed ? this.request<T>("GET", path, params) : this.request<T>("GET", path, params, false);
  }

  private post<T>(path: string, params: Record<string, string>): Promise<T> {
    return this.request<T>("POST", path, params);
  }

  private async request<T>(method: string, path: string, params: Record<string, string>, signed = true): Promise<T> {
    let query = new URLSearchParams(params).toString();
    const headers: Record<string, string> = {};
    if (signed) {
      const withTime = new URLSearchParams({ ...params, recvWindow: RECV_WINDOW, timestamp: String(this.now()) }).toString();
      query = `${withTime}&signature=${await hmacHex(this.apiSecret, withTime)}`;
      headers["X-MBX-APIKEY"] = this.apiKey;
    }
    let res: Response;
    try {
      res = await this.fetcher(`${this.base}${path}${query ? `?${query}` : ""}`, { method, headers, signal: AbortSignal.timeout(10_000) });
    } catch (e) {
      throw new ExchangeError(`binance ${path}: ${String(e)}`);
    }
    if (!res.ok) {
      // Тіло читається РІВНО один раз. `res.json()` на нежсоні замикає потік на читача й падає, а
      // будь-яке повторне звернення до нього (навіть cancel) кидає «ReadableStream is currently
      // locked to a reader» — і ця друга помилка затирає першу. Саме так відмова 451 (сторінка
      // блокування приходить як HTML) виглядала як незрозуміла поломка замість «заборонена локація».
      const raw = await res.text().catch(() => "");
      const { code, msg } = errorBody(raw, this.apiKey);
      const note = res.status === 403 || res.status === 451 ? " (заборонена локація)" : res.status === 401 ? " (ключі не приймаються)" : "";
      throw new ExchangeError(`binance ${path}: HTTP ${res.status}${note} ${code ?? ""} ${msg}`.trim(), res.status, code);
    }
    return (await res.json()) as T;
  }
}
