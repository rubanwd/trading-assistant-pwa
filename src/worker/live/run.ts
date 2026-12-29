import { EXCHANGE_NAME, liveCapital, type LiveBotId, type LiveConfig, type LiveInstrument } from "../../shared/live";
import { ExchangeError, type ExchangeAccount } from "../exchange/types";
import { reconcile, type LiveAction, type LiveSkip } from "./reconcile";
import { botIntents } from "./intents";

/**
 * Виконання одного кроку реальної торгівлі: прочитати намір бота, звірити його з рахунком і
 * надіслати різницю. Рішення тут не ухвалюються — їх ухвалив бот, а різницю порахувала чиста
 * `reconcile`; цей файл лише ходить у біржу й пише, що сталось.
 *
 * Крок має вкластися в ліміти безкоштовного плану: 50 зовнішніх запитів і 10 мс процесора на
 * запуск будильника. Фіксована частина — 4 запити (інструменти, вільні кошти, позиції, ордери),
 * далі 1–2 запити на дію, тож більш ніж `MAX_ACTIONS` дій за крок не робиться: решта чекає на
 * наступний цикл. Для реальної торгівлі це безпечно, бо найперші в черзі — скасування й виходи.
 */

/** Скільки дій за один крок. Решта лишається наступному циклу. */
const MAX_ACTIONS = 16;

/** Порядок дій: спершу звільнити маржу й вийти, потім захистити, і лише потім входити. */
const ORDER: LiveAction["type"][] = ["cancel", "close", "resize", "protect", "place"];

export interface LiveCycleDetail {
  bot: LiveBotId;
  exchange: string;
  status: LiveConfig["status"];
  /** Скільки намірів у бота зараз. */
  intents: number;
  placed: number;
  cancelled: number;
  protectedCount: number;
  resized: number;
  closed: number;
  /** Пропуски за причинами: головне, на що дивитись на сторінці «Трейдінг». */
  skipped: Partial<Record<LiveSkip, number>>;
  /** Відкритих позицій на рахунку зараз (усіх, не лише цього бота). */
  positions: number;
  /** Вільна маржа рахунку, $. */
  availableUsd: number | null;
  /** Кошти рахунку разом із відкритим результатом, $: від них рахується розмір у режимі `account`. */
  equityUsd: number | null;
  /** Капітал, від якого рахувався розмір на цьому кроці: у режимі коштів рахунку він живий. */
  capitalUsd: number;
  /** Дій відкладено до наступного циклу, бо крок має ліміт запитів. */
  deferred: number;
  /** Монети, по яких у бота зараз є намір: за ними сусідні боти бачать, що монета зайнята. */
  claims: string[];
  /** Відкриті позиції рахунку — щоб сторінка «Трейдінг» показувала їх без запиту до біржі. */
  open: { symbol: string; side: "long" | "short"; qty: number; entry: number; pnlUsd: number }[];
  errors: string[];
}

export interface LiveRunDeps {
  db: D1Database;
  account: ExchangeAccount;
  bot: LiveBotId;
  cfg: LiveConfig;
  /** Налаштування ботів: намір читається з них (плече контртрендових, режим входу профілю тощо). */
  values: Record<string, unknown>;
  /** Монети, які веде інший бот реальної торгівлі на тому самому рахунку. */
  foreign?: ReadonlySet<string>;
  now: number;
}

/** Рядок журналу `live_orders`: по рядку на кожну відправлену дію й на кожен пропуск. */
interface LogRow {
  action: LiveAction["type"];
  symbol: string;
  side: "long" | "short" | null;
  kind: "limit" | "stop" | "market" | null;
  clientId: string | null;
  qty: number | null;
  price: number | null;
  stop: number | null;
  target: number | null;
  status: "sent" | "error" | "skipped";
  note: string | null;
}

export async function runLive(deps: LiveRunDeps): Promise<LiveCycleDetail> {
  const { db, account, bot, cfg, values, foreign, now } = deps;
  const detail: LiveCycleDetail = {
    bot,
    exchange: EXCHANGE_NAME[cfg.exchange],
    status: cfg.status,
    intents: 0,
    placed: 0,
    cancelled: 0,
    protectedCount: 0,
    resized: 0,
    closed: 0,
    skipped: {},
    positions: 0,
    availableUsd: null,
    equityUsd: null,
    capitalUsd: cfg.capitalUsd,
    deferred: 0,
    claims: [],
    open: [],
    errors: [],
  };
  const log: LogRow[] = [];

  const intents = await botIntents(db, bot, values);
  detail.intents = intents.length;
  const symbols = [...new Set(intents.map((i) => i.symbol))];
  detail.claims = symbols;

  let instruments = new Map<string, LiveInstrument>();
  let positions: Awaited<ReturnType<ExchangeAccount["positions"]>> = [];
  let orders: Awaited<ReturnType<ExchangeAccount["openOrders"]>> = [];
  try {
    [instruments, positions, orders] = await Promise.all([
      symbols.length ? account.instruments(symbols) : Promise.resolve(new Map<string, LiveInstrument>()),
      account.positions(),
      account.openOrders(),
    ]);
  } catch (e) {
    // Рахунок не відповів: нічого не робимо взагалі. Надсилати ордери, не знаючи стану рахунку,
    // означало б ставити їх наосліп і, можливо, вдруге.
    detail.errors.push(message(e));
    await save(db, bot, cfg, log, now);
    return detail;
  }
  detail.positions = positions.length;
  detail.open = positions.map((p) => ({ symbol: p.symbol, side: p.side, qty: p.qty, entry: p.entry, pnlUsd: Number(p.pnlUsd.toFixed(2)) }));
  try {
    const funds = await account.available();
    detail.availableUsd = Number(funds.free.toFixed(2));
    detail.equityUsd = Number(funds.equity.toFixed(2));
  } catch (e) {
    detail.errors.push(message(e));
  }

  // Капітал кроку: або число з налаштувань, або вільні кошти рахунку, якщо бот стоїть у цьому
  // режимі. Далі про режим не знає ніхто: звірка й розмір бачать звичайний капітал у доларах.
  const sized: LiveConfig = { ...cfg, capitalUsd: liveCapital(cfg, detail.equityUsd) };
  detail.capitalUsd = sized.capitalUsd;
  const actions = reconcile({ bot, now, cfg: sized, intents, orders, positions, instruments, foreign });
  // Пропуски не коштують запитів, тож їх видно всі одразу.
  for (const a of actions) {
    if (a.type !== "skip") continue;
    detail.skipped[a.reason] = (detail.skipped[a.reason] ?? 0) + 1;
    log.push({
      action: "skip",
      symbol: a.intent.symbol,
      side: a.intent.side,
      kind: a.intent.kind,
      clientId: null,
      qty: null,
      price: a.intent.entry,
      stop: a.intent.stop,
      target: a.intent.target,
      status: "skipped",
      note: a.reason,
    });
  }

  const todo = actions.filter((a) => a.type !== "skip").sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type));
  detail.deferred = Math.max(0, todo.length - MAX_ACTIONS);
  const levered = new Set<string>();

  for (const a of todo.slice(0, MAX_ACTIONS)) {
    try {
      switch (a.type) {
        case "cancel":
          await account.cancel(a.order.symbol, a.order);
          detail.cancelled++;
          log.push(row("cancel", a.order.symbol, a.order.side, a.order.kind, a.order.clientId, a.order.qty, a.order.price, null, null, a.reason));
          break;
        case "close":
          await account.closePosition(a.position.symbol, a.position.side, a.position.qty);
          detail.closed++;
          log.push(row("close", a.position.symbol, a.position.side, "market", null, a.position.qty, a.position.entry, null, null, a.reason));
          break;
        case "resize": {
          if (a.reduce) await account.closePosition(a.position.symbol, a.position.side, a.qty);
          else await account.place({ ...base(a), kind: "market", price: a.intent.entry, qty: a.qty, stop: null, target: null });
          detail.resized++;
          log.push(row("resize", a.intent.symbol, a.intent.side, "market", null, a.qty, a.intent.entry, null, null, a.reduce ? "зменшення" : "збільшення"));
          break;
        }
        case "protect":
          await account.protect(a.intent.symbol, a.intent.side, a.position.qty, a.intent.stop, a.intent.target, a.ids);
          detail.protectedCount++;
          log.push(row("protect", a.intent.symbol, a.intent.side, null, a.ids.stop, a.position.qty, a.position.entry, a.intent.stop, a.intent.target, null));
          break;
        case "place":
          if (!levered.has(a.intent.symbol)) {
            await account.setLeverage(a.intent.symbol, cfg.leverage, cfg.margin);
            levered.add(a.intent.symbol);
          }
          await account.place({
            symbol: a.intent.symbol,
            side: a.intent.side,
            kind: a.intent.kind,
            price: a.intent.entry,
            qty: a.qty,
            stop: a.intent.stop,
            target: a.intent.target,
            clientId: a.ids.entry,
            stopClientId: a.ids.stop,
            targetClientId: a.ids.target,
          });
          detail.placed++;
          log.push(row("place", a.intent.symbol, a.intent.side, a.intent.kind, a.ids.entry, a.qty, a.intent.entry, a.intent.stop, a.intent.target, null));
          break;
      }
    } catch (e) {
      const note = message(e);
      detail.errors.push(note);
      const symbol = a.type === "cancel" ? a.order.symbol : a.type === "close" ? a.position.symbol : a.intent.symbol;
      log.push({ action: a.type, symbol, side: null, kind: null, clientId: null, qty: null, price: null, stop: null, target: null, status: "error", note });
    }
  }

  await save(db, bot, cfg, log, now);
  return detail;
}

const base = (a: Extract<LiveAction, { type: "resize" }>) => ({
  symbol: a.intent.symbol,
  side: a.intent.side,
  clientId: "",
  stopClientId: "",
  targetClientId: "",
});

const row = (
  action: LiveAction["type"],
  symbol: string,
  side: "long" | "short" | null,
  kind: LogRow["kind"],
  clientId: string | null,
  qty: number | null,
  price: number | null,
  stop: number | null,
  target: number | null,
  note: string | null,
): LogRow => ({ action, symbol, side, kind, clientId: clientId || null, qty, price, stop, target, status: "sent", note });

/** Текст відмови без жодних ключів: у `ExchangeError` їх немає за побудовою, але обрізаємо й довжину. */
const message = (e: unknown): string => (e instanceof ExchangeError ? e.message : String(e)).slice(0, 300);

async function save(db: D1Database, bot: LiveBotId, cfg: LiveConfig, log: LogRow[], now: number): Promise<void> {
  if (!log.length) return;
  const ts = new Date(now).toISOString();
  const insert = db.prepare(
    `INSERT INTO live_orders (bot, ts, exchange, action, symbol, side, kind, client_id, qty, price, stop, target, status, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  // Пропуски повторюються щоциклу (той самий `missed` висітиме, поки живе паперова позиція),
  // тож у журнал ідуть лише перші кілька: інакше таблиця росла б на сотні рядків за добу.
  const rows = [...log.filter((l) => l.status !== "skipped"), ...log.filter((l) => l.status === "skipped").slice(0, 3)];
  await db.batch(rows.map((l) => insert.bind(bot, ts, cfg.exchange, l.action, l.symbol, l.side, l.kind, l.clientId, l.qty, l.price, l.stop, l.target, l.status, l.note)));
}
