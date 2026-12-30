import { roundTick, type LiveInstrument, type MarginMode } from "../../shared/live";
import {
  ExchangeError,
  errorBody,
  hmacHex,
  type AccountFunds,
  type ClosedPnl,
  type ExchangeAccount,
  type ExchangeOrder,
  type ExchangePosition,
  type FetchLike,
  type PlaceOrder,
} from "./types";

/**
 * Торговий рахунок Bybit: лінійні безстрокові USDT-контракти (v5, `category: "linear"`).
 *
 * Чому саме Bybit стартовий: Binance відповідає рушію в ЄС 451, і публічні дані проєкт бере саме
 * з Bybit (див. `market/failover.ts`). Приватні запити йдуть з того самого Durable Object, тож
 * для Binance реальна торгівля з цього рушія швидше за все не запрацює взагалі — це перевіряється
 * на проді, а не тут.
 *
 * Режим позиції очікується односторонній (`positionIdx: 0`): боти тримають по одній позиції на
 * монету в один бік. Символ, який на рахунку стоїть у хеджі, теж торгується — ордер іде з індексом
 * свого боку (`withPositionIdx`), — але двох протилежних позицій на одній монеті шар не веде.
 *
 * Підпис v5: HMAC-SHA256 від `timestamp + apiKey + recvWindow + (query | тіло)`, hex, у заголовку
 * `X-BAPI-SIGN`. Ключ і підпис живуть лише всередині цього класу.
 */

const RECV_WINDOW = "5000";

/** Коди, які не є поломкою: ордера вже немає, плече вже таке саме. */
const ALREADY_OK = new Set([
  110043, // leverage not modified
  34036, // margin mode not modified
  110025, // position mode not modified
  10001, // «не змінилось» у частині відповідей set-leverage
  34040, // trading-stop: стоп і тейк уже такі самі
]);
const GONE = new Set([
  110001, // order does not exist
  170213,
]);
/**
 * «unified account is forbidden»: на єдиному рахунку (UTA) режиму маржі на окремий символ немає —
 * він заданий на весь рахунок, тож `/v5/position/switch-isolated` відповідає цим кодом завжди.
 */
const UNIFIED_FORBIDDEN = 100028;

interface Envelope<T> {
  retCode: number;
  retMsg: string;
  result: T;
}

const SIDE: Record<"long" | "short", "Buy" | "Sell"> = { long: "Buy", short: "Sell" };
const num = (v: unknown): number => Number(v ?? 0) || 0;

export class BybitAccount implements ExchangeAccount {
  readonly name = "bybit";
  private cache = new Map<string, LiveInstrument>();
  /** Рахунок єдиний (UTA): режим маржі — на весь рахунок, запиту на окремий символ не існує. */
  private accountWideMargin = false;
  /** Символи, у яких рахунок стоїть у режимі хеджу: там індекс позиції 1 (лонг) або 2 (шорт), а не 0. */
  private hedged = new Set<string>();
  /** Режим маржі рахунку, як його віддав `/v5/account/info`: питається раз на крок. */
  private accountMargin: string | null = null;

  constructor(
    private readonly apiKey: string,
    private readonly apiSecret: string,
    private readonly fetcher: FetchLike = (input, init) => fetch(input, init),
    private readonly base = "https://api.bybit.com",
    private readonly now: () => number = Date.now,
  ) {}

  async instruments(symbols: string[]): Promise<Map<string, LiveInstrument>> {
    const need = symbols.filter((s) => !this.cache.has(s));
    if (need.length) {
      // Один запит на весь список: фільтра «кілька символів» у Bybit немає, тож беремо сторінками.
      const res = await this.get<{
        list: {
          symbol: string;
          priceFilter: { tickSize: string };
          lotSizeFilter: { qtyStep: string; minOrderQty: string; minNotionalValue?: string };
          leverageFilter: { maxLeverage: string };
        }[];
      }>("/v5/market/instruments-info", { category: "linear", limit: "1000" }, false);
      for (const i of res.list) {
        this.cache.set(i.symbol, {
          symbol: i.symbol,
          tick: num(i.priceFilter.tickSize),
          step: num(i.lotSizeFilter.qtyStep),
          minQty: num(i.lotSizeFilter.minOrderQty),
          minNotional: num(i.lotSizeFilter.minNotionalValue),
          maxLeverage: num(i.leverageFilter.maxLeverage),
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
    const res = await this.get<{
      list: { totalAvailableBalance: string; totalEquity: string; coin: { coin: string; availableToWithdraw: string; walletBalance: string; equity: string }[] }[];
    }>("/v5/account/wallet-balance", { accountType: "UNIFIED" });
    const account = res.list[0];
    if (!account) return { free: 0, equity: 0 };
    // Єдиний рахунок рахує обидва числа сам; якщо він їх не дав (буває на порожньому рахунку),
    // лишається монета розрахунку.
    const usdt = account.coin?.find((c) => c.coin === "USDT");
    const free = num(account.totalAvailableBalance) || (usdt ? num(usdt.availableToWithdraw) || num(usdt.walletBalance) : 0);
    const equity = num(account.totalEquity) || (usdt ? num(usdt.equity) || num(usdt.walletBalance) : 0) || free;
    return { free, equity };
  }

  async positions(): Promise<ExchangePosition[]> {
    const res = await this.get<{
      list: { symbol: string; side: string; size: string; avgPrice: string; unrealisedPnl: string; liqPrice: string; stopLoss: string; takeProfit: string }[];
    }>(
      "/v5/position/list",
      { category: "linear", settleCoin: "USDT", limit: "200" },
    );
    return res.list
      .filter((p) => num(p.size) > 0)
      .map((p) => ({
        symbol: p.symbol,
        side: p.side === "Sell" ? ("short" as const) : ("long" as const),
        qty: num(p.size),
        entry: num(p.avgPrice),
        pnlUsd: num(p.unrealisedPnl),
        liq: num(p.liqPrice) || null,
        // Порожній рядок і "0" означають те саме: рівня немає.
        guard: { stop: num(p.stopLoss) || null, target: num(p.takeProfit) || null },
      }));
  }

  async openOrders(): Promise<ExchangeOrder[]> {
    const res = await this.get<{
      list: { orderId: string; orderLinkId: string; symbol: string; side: string; orderType: string; price: string; triggerPrice: string; qty: string; reduceOnly: boolean; stopOrderType: string }[];
    }>("/v5/order/realtime", { category: "linear", settleCoin: "USDT", limit: "50" });
    return res.list.map((o) => {
      const trigger = num(o.triggerPrice);
      const stopKind = o.stopOrderType && o.stopOrderType !== "UNKNOWN";
      return {
        clientId: o.orderLinkId ?? "",
        id: o.orderId,
        symbol: o.symbol,
        side: o.side === "Sell" ? ("short" as const) : ("long" as const),
        kind: trigger ? ("stop" as const) : o.orderType === "Market" ? ("market" as const) : ("limit" as const),
        role: o.reduceOnly ? (stopKind && o.stopOrderType.includes("Take") ? ("tp" as const) : ("sl" as const)) : ("entry" as const),
        price: num(o.price) || trigger,
        qty: num(o.qty),
        reduceOnly: !!o.reduceOnly,
      };
    });
  }

  async setLeverage(symbol: string, leverage: number, margin: MarginMode): Promise<void> {
    const value = String(leverage);
    // Режим маржі окремим запитом: у Bybit v5 він задається разом із плечем для ізольованої.
    // На єдиному рахунку (UTA) цього запиту немає взагалі — там режим один на весь рахунок, тож
    // замість нього перевіряємо, що рахунок стоїть у тому режимі, якого просить бот.
    if (this.accountWideMargin) await this.checkAccountMargin(margin);
    else
      await this.post("/v5/position/switch-isolated", {
        category: "linear",
        symbol,
        tradeMode: margin === "isolated" ? 1 : 0,
        buyLeverage: value,
        sellLeverage: value,
      }).catch(async (e) => {
        if (e instanceof ExchangeError && typeof e.code === "number" && ALREADY_OK.has(e.code)) return;
        if (e instanceof ExchangeError && e.code === UNIFIED_FORBIDDEN) {
          this.accountWideMargin = true;
          return this.checkAccountMargin(margin);
        }
        throw e;
      });
    await this.post("/v5/position/set-leverage", { category: "linear", symbol, buyLeverage: value, sellLeverage: value }).catch((e) => {
      if (e instanceof ExchangeError && typeof e.code === "number" && ALREADY_OK.has(e.code)) return;
      throw e;
    });
  }

  /**
   * Чи збігається режим маржі рахунку з тим, що стоїть у налаштуваннях бота.
   *
   * Небезпечний бік лише один: бот просить ізольовану, а рахунок стоїть у перехресній. Тоді збиток
   * позиції не обмежений її маржею й бот ризикує всім балансом, а не своїм капіталом, — такі входи
   * краще не ставити взагалі, ніж поставити не тим режимом. Зворотний випадок (бот просить
   * перехресну, рахунок ізольований) суворіший за задумане, тож ордер іде як є.
   */
  private async checkAccountMargin(want: MarginMode): Promise<void> {
    if (!this.accountMargin) {
      const info = await this.get<{ marginMode?: string }>("/v5/account/info", {});
      this.accountMargin = info.marginMode || "REGULAR_MARGIN";
    }
    if (want !== "isolated" || this.accountMargin === "ISOLATED_MARGIN") return;
    throw new ExchangeError(
      `bybit: рахунок єдиний (unified) і стоїть у режимі ${this.accountMargin === "PORTFOLIO_MARGIN" ? "portfolio" : "cross"}, а бот налаштований на isolated. ` +
        "Режим маржі на єдиному рахунку задається на весь рахунок у застосунку Bybit; або постав боту margin = cross у «Трейдінгу».",
      null,
      UNIFIED_FORBIDDEN,
    );
  }


  /** Індекс позиції: 0 в односторонньому режимі, 1 або 2 — у хеджі (там індекс за боком позиції). */
  private positionIdx(symbol: string, side: "long" | "short"): number {
    if (!this.hedged.has(symbol)) return 0;
    return side === "long" ? 1 : 2;
  }

  /**
   * Запит з індексом позиції, з однією повторною спробою.
   *
   * Режим позиції на Bybit задається на символ, тож на одному рахунку поруч можуть стояти і
   * односторонні символи, і хеджові (LTCUSDT 28.12 був саме таким, і лише на ньому вхід упав із
   * `10001 position idx not match position mode`). Запитувати режим наперед — зайвий запит на
   * кожну монету в кроці; дешевше впізнати хедж з відмови й запам'ятати символ до кінця кроку.
   */
  private async withPositionIdx(symbol: string, side: "long" | "short", send: (positionIdx: number) => Promise<unknown>): Promise<void> {
    try {
      await send(this.positionIdx(symbol, side));
    } catch (e) {
      if (this.hedged.has(symbol) || !(e instanceof ExchangeError) || e.code !== 10001 || !/position idx/i.test(e.message)) throw e;
      this.hedged.add(symbol);
      await send(this.positionIdx(symbol, side));
    }
  }
  /**
   * Вхід разом із захистом: Bybit дозволяє віддати `takeProfit` і `stopLoss` прямо в ордері входу,
   * тож позиція ніколи не лишається без стопа — навіть якщо воркер засне одразу після постановки.
   */
  async place(o: PlaceOrder): Promise<void> {
    const inst = (await this.instruments([o.symbol])).get(o.symbol);
    const tick = inst?.tick ?? 0;
    const long = o.side === "long";
    const body: Record<string, unknown> = {
      category: "linear",
      symbol: o.symbol,
      side: SIDE[o.side],
      orderType: o.kind === "market" ? "Market" : "Limit",
      qty: String(o.qty),
      timeInForce: o.kind === "limit" ? "GTC" : "IOC",
      orderLinkId: o.clientId,
      tpslMode: "Full",
    };
    if (o.kind === "limit") {
      body.price = String(roundTick(o.price, tick, long));
      body.timeInForce = "GTC";
    }
    if (o.kind === "stop") {
      // Стоп-ордер у бік руху: спрацьовує, коли ціна проходить рівень, і виконується за ринком.
      body.orderType = "Market";
      body.triggerPrice = String(roundTick(o.price, tick, !long));
      body.triggerDirection = long ? 1 : 2;
      body.triggerBy = "LastPrice";
    }
    if (o.stop !== null) body.stopLoss = String(roundTick(o.stop, tick, long));
    if (o.target !== null) body.takeProfit = String(roundTick(o.target, tick, long));
    await this.withPositionIdx(o.symbol, o.side, (positionIdx) => this.post("/v5/order/create", { ...body, positionIdx }));
  }

  async cancel(symbol: string, order: ExchangeOrder): Promise<void> {
    await this.post("/v5/order/cancel", { category: "linear", symbol, orderId: order.id }).catch((e) => {
      if (e instanceof ExchangeError && typeof e.code === "number" && GONE.has(e.code)) return;
      throw e;
    });
  }

  async protect(symbol: string, side: "long" | "short", _qty: number, stop: number | null, target: number | null): Promise<void> {
    const inst = (await this.instruments([symbol])).get(symbol);
    const tick = inst?.tick ?? 0;
    const long = side === "long";
    // 34040 «not modified» — відповідь на той самий стоп і тейк, що вже стоять. Звірка такого
    // запиту зазвичай не шле (див. `guard` у `reconcile`), але округлення до кроку ціни може
    // зійтись у ту саму ціну, і це не привід червонити крок.
    await this.withPositionIdx(symbol, side, (positionIdx) =>
      this.post("/v5/position/trading-stop", {
        category: "linear",
        symbol,
        positionIdx,
        tpslMode: "Full",
        // Порожній рядок знімає рівень; саме так Bybit розуміє «стопа немає».
        stopLoss: stop === null ? "0" : String(roundTick(stop, tick, long)),
        takeProfit: target === null ? "0" : String(roundTick(target, tick, long)),
      }),
    ).catch((e) => {
      if (e instanceof ExchangeError && typeof e.code === "number" && ALREADY_OK.has(e.code)) return;
      throw e;
    });
  }

  /**
   * Закриті позиції з результатом біржі. Без `startTime` Bybit віддає останні 7 діб.
   *
   * Напрямок позиції тут НЕ беремо з поля `side`: документація цього ендпоінта каже про нього лише
   * «Buy, Sell» і не уточнює, чия це сторона — позиції чи ордера, яким її закрито (а це протилежні
   * речі). Тому бік рахується з самих грошей: для лонга результат це «вийшли дорожче, ніж зайшли»
   * мінус комісії, для шорта — навпаки, і з двох варіантів береться той, що сходиться з `closedPnl`.
   * Це не здогад: обидві величини прислала сама біржа, і сходиться завжди рівно одна з них.
   */
  async closedPnl(limit: number): Promise<ClosedPnl[]> {
    const res = await this.get<{
      list: {
        symbol: string;
        orderId: string;
        qty: string;
        closedSize: string;
        cumEntryValue: string;
        avgEntryPrice: string;
        cumExitValue: string;
        avgExitPrice: string;
        closedPnl: string;
        openFee: string;
        closeFee: string;
        leverage: string;
        createdTime: string;
        updatedTime: string;
      }[];
    }>("/v5/position/closed-pnl", { category: "linear", limit: String(Math.min(Math.max(1, Math.trunc(limit)), 100)) });
    return res.list.map((r) => {
      const pnl = num(r.closedPnl);
      const fee = num(r.openFee) + num(r.closeFee);
      const gross = num(r.cumExitValue) - num(r.cumEntryValue);
      const long = Math.abs(gross - fee - pnl) <= Math.abs(-gross - fee - pnl);
      return {
        symbol: r.symbol,
        side: long ? ("long" as const) : ("short" as const),
        qty: num(r.closedSize) || num(r.qty),
        entry: num(r.avgEntryPrice),
        exit: num(r.avgExitPrice),
        pnlUsd: pnl,
        feeUsd: fee,
        leverage: num(r.leverage),
        openedAt: new Date(num(r.createdTime)).toISOString(),
        closedAt: new Date(num(r.updatedTime)).toISOString(),
        id: r.orderId,
      };
    });
  }

  async closePosition(symbol: string, side: "long" | "short", qty: number): Promise<void> {
    // Індекс — за боком позиції, яку закриваємо, а не за боком ордера.
    await this.withPositionIdx(symbol, side, (positionIdx) =>
      this.post("/v5/order/create", {
        category: "linear",
        symbol,
        side: SIDE[side === "long" ? "short" : "long"],
        orderType: "Market",
        qty: String(qty),
        reduceOnly: true,
        timeInForce: "IOC",
        positionIdx,
      }),
    );
  }

  // ── Транспорт ─────────────────────────────────────────────────────────────

  private async get<T>(path: string, params: Record<string, string>, signed = true): Promise<T> {
    const query = new URLSearchParams(params).toString();
    const headers: Record<string, string> = {};
    if (signed) Object.assign(headers, await this.headers(query));
    return this.send<T>(`${path}?${query}`, { method: "GET", headers }, path);
  }

  private async post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const text = JSON.stringify(body);
    return this.send<T>(path, { method: "POST", headers: { "Content-Type": "application/json", ...(await this.headers(text)) }, body: text }, path);
  }

  private async headers(payload: string): Promise<Record<string, string>> {
    const ts = String(this.now());
    return {
      "X-BAPI-API-KEY": this.apiKey,
      "X-BAPI-TIMESTAMP": ts,
      "X-BAPI-RECV-WINDOW": RECV_WINDOW,
      "X-BAPI-SIGN": await hmacHex(this.apiSecret, ts + this.apiKey + RECV_WINDOW + payload),
    };
  }

  private async send<T>(url: string, init: RequestInit, path: string): Promise<T> {
    let res: Response;
    try {
      res = await this.fetcher(`${this.base}${url}`, { ...init, signal: AbortSignal.timeout(10_000) });
    } catch (e) {
      throw new ExchangeError(`bybit ${path}: ${String(e)}`);
    }
    if (!res.ok) {
      // Як і в binance.ts: одне читання тіла, інакше друга помилка затирає першу. Текст відмови
      // тут потрібен — без нього «HTTP 400» нічого не каже про те, що саме біржа не прийняла.
      const raw = await res.text().catch(() => "");
      const { msg } = errorBody(raw, this.apiKey);
      const note = res.status === 403 || res.status === 451 ? " (заборонена локація)" : res.status === 401 ? " (ключі не приймаються)" : "";
      throw new ExchangeError(`bybit ${path}: HTTP ${res.status}${note} ${msg}`.trim(), res.status);
    }
    const body = (await res.json()) as Envelope<T>;
    if (body.retCode !== 0) throw new ExchangeError(`bybit ${path}: ${body.retCode} ${body.retMsg}`, res.status, body.retCode);
    return body.result;
  }
}
