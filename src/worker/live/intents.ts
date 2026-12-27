import { botInfo, counterCfg, isChannelBot, isCounterBot, isTubeBot, profileConfig } from "../../shared/bots";
import type { LiveBotId, LiveEntryKind, LiveIntent } from "../../shared/live";
import { counterStop } from "../bots/counter";
import { profileFillMode } from "../bots/profile";

/**
 * Намір бота — те, що зараз має бути на біржі — читається з ТИХ САМИХ паперових таблиць, які веде
 * сам бот. Жодних власних рішень: якщо в бота стоїть лімітка, тут буде намір поставити лімітку;
 * якщо бот закрив позицію, наміру не буде, і звірка закриє її на біржі.
 *
 * Звідси й межа можливостей: реальна торгівля йде рівно за крок позаду паперової. Бот порахував
 * свій цикл — намір змінився — наступний крок `live:<бот>` переносить зміну на біржу.
 *
 * Запитів до бази тут один-два на бота, і всі по індексу активних рядків
 * (`bot_orders_active`, `ctr_orders_active`, `ctr_positions_status`, `*_positions_open`), бо
 * читання рядків D1 на безкоштовному плані — дефіцит (див. CLAUDE.md про міграцію 0037).
 */

type Side = "long" | "short";

interface OrderRow {
  id: number;
  symbol: string;
  side: Side;
  entry: number;
  stop: number;
  trail_stop: number | null;
  target: number;
  status: string;
  created_at: string;
  filled_at: string | null;
}

const ms = (iso: string | null): number => (iso ? Date.parse(iso) : 0);

/** Боти «труби», профіль обсягу й родина каналу живуть у спільній таблиці `bot_orders`. */
async function sharedOrderIntents(db: D1Database, bot: LiveBotId, values: Record<string, unknown>): Promise<LiveIntent[]> {
  const rows = await db
    .prepare(
      `SELECT id, symbol, side, entry, stop, trail_stop, target, status, created_at, filled_at
         FROM bot_orders WHERE bot = ? AND status IN ('pending', 'open')`,
    )
    .bind(bot)
    .all<OrderRow>();
  const kind = entryKind(bot, values);
  return rows.results.map((r) => {
    const open = r.status === "open";
    return {
      key: `o${r.id}`,
      symbol: r.symbol,
      side: r.side,
      kind,
      role: open ? "position" : "entry",
      resize: false,
      at: open ? ms(r.filled_at) || ms(r.created_at) : ms(r.created_at),
      entry: r.entry,
      // Родина каналу щодня підтягує стоп: на біржі має стояти підтягнутий, а не початковий.
      stop: r.trail_stop ?? r.stop,
      // target 0 означає «тейка немає» (родина каналу виходить лише за стопом).
      target: r.target > 0 ? r.target : null,
      share: null,
    } satisfies LiveIntent;
  });
}

/**
 * Як бот входить. «Труба» в режимі fade і профіль обсягу в режимі fade ставлять лімітки,
 * breakout і профіль у режимі break — стоп-ордери в бік руху, родина каналу входить за ринком
 * одразу після закриття доби (у папері це Open наступної свічки 15m).
 */
function entryKind(bot: LiveBotId, values: Record<string, unknown>): LiveEntryKind {
  if (isChannelBot(bot)) return "market";
  if (bot === "vp") return profileFillMode(profileConfig(values).entryMode) === "fade" ? "limit" : "stop";
  if (isTubeBot(bot)) return botInfo(bot).mode === "breakout" ? "stop" : "limit";
  return "limit";
}

/** Контртрендова родина: лімітки в `ctr_orders`, позиції в `ctr_positions`, усе з колонкою `bot`. */
async function counterIntents(db: D1Database, bot: LiveBotId, values: Record<string, unknown>): Promise<LiveIntent[]> {
  const cfg = counterCfg(bot as Parameters<typeof counterCfg>[0], values);
  const share = 1 / Math.max(1, cfg.parts);
  const [orders, positions] = await Promise.all([
    db
      .prepare("SELECT id, symbol, side, kind, entry, target, stop FROM ctr_orders WHERE bot = ? AND status = 'pending'")
      .bind(bot)
      .all<{ id: number; symbol: string; side: Side; kind: string; entry: number; target: number; stop: number | null }>(),
    db
      .prepare("SELECT id, symbol, side, entry, target, stop, share, opened_at FROM ctr_positions WHERE bot = ? AND status = 'open'")
      .bind(bot)
      .all<{ id: number; symbol: string; side: Side; entry: number; target: number; stop: number | null; share: number; opened_at: string }>(),
  ]);
  const now = Date.now();
  const out: LiveIntent[] = orders.results.map((r) => ({
    key: `o${r.id}`,
    symbol: r.symbol,
    side: r.side,
    kind: "limit",
    role: r.kind === "add" ? "add" : "entry",
    resize: false,
    at: now,
    entry: r.entry,
    // Стоп, яким він був би для цієї лімітки, бот уже порахував (колонка `stop`, міграція 0022);
    // для старих рядків без нього рахуємо тим самим правилом. Після виконання намір позиції
    // поставить точний стоп від середнього входу.
    stop: r.stop ?? counterStop(r.entry, r.side, cfg.stopPct, cfg.leverage),
    target: r.target > 0 ? r.target : null,
    share,
  }));
  for (const p of positions.results) {
    out.push({
      key: `p${p.id}`,
      symbol: p.symbol,
      side: p.side,
      kind: "limit",
      role: "position",
      resize: false,
      at: ms(p.opened_at),
      entry: p.entry,
      stop: p.stop ?? null,
      target: p.target > 0 ? p.target : null,
      share: p.share,
    });
  }
  return out;
}

/** Бот подій і бот стрибків: вхід за ринком, облік в R, по одній таблиці позицій. */
async function marketIntents(db: D1Database, table: "evt_positions" | "spk_positions"): Promise<LiveIntent[]> {
  const rows = await db
    .prepare(`SELECT id, symbol, side, entry, stop, target, opened_at FROM ${table} WHERE status = 'open'`)
    .all<{ id: number; symbol: string; side: Side; entry: number; stop: number; target: number; opened_at: string }>();
  return rows.results.map((r) => ({
    key: `p${r.id}`,
    symbol: r.symbol,
    side: r.side,
    kind: "market",
    role: "position",
    resize: false,
    at: ms(r.opened_at),
    entry: r.entry,
    stop: r.stop,
    target: r.target > 0 ? r.target : null,
    share: null,
  }));
}

/**
 * Trend Basket: кошик часток без стопа й тейка. Єдиний бот, чий розмір підганяється під намір
 * (`resize`), бо перебалансування — це і є його стратегія; смуга в нього своя (25%), а тут лише
 * допуск на округлення.
 */
async function trendIntents(db: D1Database): Promise<LiveIntent[]> {
  const rows = await db
    .prepare("SELECT id, symbol, side, units, last_price, entry_price, opened_at FROM trend_holdings WHERE status = 'open'")
    .all<{ id: number; symbol: string; side: Side; units: number; last_price: number; entry_price: number; opened_at: string }>();
  return rows.results.map((r) => ({
    key: `p${r.id}`,
    symbol: r.symbol,
    side: r.side,
    kind: "market",
    role: "position",
    resize: true,
    at: ms(r.opened_at),
    entry: r.entry_price,
    stop: null,
    target: null,
    // `units` — знакова кількість на одиницю капіталу, тож обсяг позиції як частка капіталу
    // це |units| × ціна останньої переоцінки. Плеча в кошика немає, тож це й частка маржі.
    share: Math.abs(r.units * r.last_price),
  }));
}

/** Намір одного бота. Порожній список — на біржі в цього бота нічого бути не має. */
export async function botIntents(db: D1Database, bot: LiveBotId, values: Record<string, unknown>): Promise<LiveIntent[]> {
  if (isCounterBot(bot)) return counterIntents(db, bot, values);
  if (bot === "evt") return marketIntents(db, "evt_positions");
  if (bot === "spk") return marketIntents(db, "spk_positions");
  if (bot === "trend") return trendIntents(db);
  return sharedOrderIntents(db, bot, values);
}
