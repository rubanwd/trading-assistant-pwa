import { AI_BOTS, aiEnabled, type AiBotId } from "../shared/aiBots";
import { BOTS, botEnabledKey, isCounterBot, type BotId, type BotMode } from "../shared/bots";
import type { Desk } from "../shared/desk";
import { LIVE_BOT_IDS, LIVE_ENABLED_KEY, isLiveBot, liveConfig, type LiveExchange, type LiveStatus } from "../shared/live";
import type { Fees } from "../shared/risk";
import { netR as pickNetR, type PickRecord } from "./pickStats";

/**
 * Криві результату всіх ботів для розділу «Статистика».
 *
 * Навіщо окремий модуль, коли числа ботів уже віддає `/api/bots`: там на кожного бота йде його
 * повний стан (ордери, позиції, остання година), і для сторінки з двадцятьма графіками це було б
 * і дорого за рядками D1, і зайве. Тут з кожного бота беруться лише дві речі — підсумок і денна
 * крива, — і беруться агрегатом у SQL: денні таблиці вже згруповані, а `bot_orders` групується
 * запитом, а не вичиткою рядків у застосунок.
 *
 * Спільна шкала — % капіталу. Боти ведуть облік по-різному: одні в R (ризик на угоду), інші у
 * відсотках капіталу бота. R переводиться ризиком на угоду (`riskPct`), як і в списку ботів
 * (`botResultPct`), інакше їх не поставити на один графік. Власний вимірник теж лишається (`net`,
 * `unit`), бо саме в ньому написані всі бектести.
 */

/** Точка денної кривої: день, накопичений результат у % капіталу й скільки угод закрилось того дня. */
export interface CurveDay {
  d: string;
  v: number;
  n: number;
}

export interface BotCurve {
  id: string;
  name: string;
  mode: BotMode | "ai";
  enabled: boolean;
  /** У чому бот веде свій облік: R — ризик на угоду, % — частка капіталу бота. */
  unit: "R" | "%";
  /** Підсумок у власному вимірнику бота. */
  net: number;
  /** Той самий підсумок у % капіталу: лише так боти обох обліків стають на одну шкалу. */
  netPct: number;
  /** Закритих угод за період (у ботів у % капіталу — закритих позицій). */
  trades: number;
  /** Днів, за які є облік: у ботів у % доба пишеться завжди, тож це вік бота в періоді. */
  days: number;
  /** Найглибша просадка накопиченої кривої, % капіталу: від'ємна або 0. */
  drawdownPct: number;
  /** Накопичена крива, % капіталу. Порожня — за період не закрилось нічого. */
  curve: CurveDay[];
  /** Стан реальної торгівлі; null — бот реально не торгує. */
  live: { status: LiveStatus; exchange: LiveExchange } | null;
}

/** Денний рядок будь-якого джерела до переведення в спільну шкалу. */
interface RawDay {
  d: string;
  /** Результат доби у власному вимірнику бота. */
  v: number;
  n: number;
}

/** Накопичення, просадка й підсумок. Один і той самий розрахунок на всі джерела. */
function build(rows: RawDay[], unit: "R" | "%", riskPct: number) {
  const k = unit === "R" ? riskPct : 1;
  const curve: CurveDay[] = [];
  let sum = 0;
  let peak = 0;
  let dd = 0;
  let trades = 0;
  for (const r of rows) {
    sum += r.v;
    trades += r.n;
    const v = Number((sum * k).toFixed(3));
    peak = Math.max(peak, v);
    dd = Math.min(dd, v - peak);
    curve.push({ d: r.d, v, n: r.n });
  }
  return {
    curve,
    trades,
    days: rows.length,
    net: Number(sum.toFixed(unit === "R" ? 2 : 3)),
    netPct: Number((sum * k).toFixed(3)),
    drawdownPct: Number(dd.toFixed(3)),
  };
}

/**
 * Боти в R з `bot_orders` (труба, пробій, канали, профіль обсягу). Період береться за `created_at`,
 * бо саме по ньому йде індекс `bot_orders_created` і саме так рахує картка бота в розділі «Боти»;
 * день кривої — день закриття, бо результат з'являється тоді.
 */
const ORDERS_DAYS = `
  SELECT substr(COALESCE(resolved_at, created_at), 1, 10) AS d,
         COALESCE(SUM(result_r - COALESCE(fee_r, 0)), 0) AS v,
         COUNT(*) AS n
  FROM bot_orders
  WHERE bot = ? AND created_at >= ? AND status IN ('target', 'stop', 'timeout') AND result_r IS NOT NULL
  GROUP BY d ORDER BY d`;

const DAY_TABLE: Partial<Record<BotId, { sql: string; unit: "R" | "%" }>> = {
  trend: { sql: "SELECT day AS d, (pnl_pct - fee_pct + funding_pct) AS v, 0 AS n FROM trend_days WHERE day >= ? ORDER BY day", unit: "%" },
  carry: { sql: "SELECT day AS d, (funding_pct - fee_pct) AS v, 0 AS n FROM carry_days WHERE day >= ? ORDER BY day", unit: "%" },
  evt: { sql: "SELECT day AS d, (result_r - fee_r) AS v, trades AS n FROM evt_days WHERE day >= ? ORDER BY day", unit: "R" },
  spk: { sql: "SELECT day AS d, (result_r - fee_r) AS v, trades AS n FROM spk_days WHERE day >= ? ORDER BY day", unit: "R" },
};

const COUNTER_DAYS =
  "SELECT day AS d, (pnl_pct - fee_pct - COALESCE(slip_pct, 0) + funding_pct) AS v, trades AS n FROM ctr_days WHERE bot = ? AND day >= ? ORDER BY day";

/** Ідеї одного AI-бота: комісія залежить від виду входу й виходу, тож рядки рахуються в коді. */
const AI_PICKS = `
  SELECT created_at, side, entry_kind, entry, stop, status, result_r, resolved_at
  FROM picks WHERE desk = ? AND bot = ? AND is_repeat = 0 AND verdict = 'pick' AND created_at >= ?
  ORDER BY id`;

async function ordersCurve(db: D1Database, id: BotId, sinceIso: string): Promise<RawDay[]> {
  const rows = await db.prepare(ORDERS_DAYS).bind(id, sinceIso).all<RawDay>();
  return rows.results;
}

async function aiCurve(db: D1Database, id: AiBotId, desk: Desk, sinceIso: string, fees: Fees): Promise<RawDay[]> {
  const rows = await db
    .prepare(AI_PICKS)
    .bind(desk, id, sinceIso)
    .all<Pick<PickRecord, "created_at" | "side" | "entry_kind" | "entry" | "stop" | "status" | "result_r" | "resolved_at">>();
  const byDay = new Map<string, RawDay>();
  for (const r of rows.results) {
    const net = pickNetR(r, fees);
    if (net === null) continue;
    const d = (r.resolved_at ?? r.created_at).slice(0, 10);
    const cur = byDay.get(d) ?? { d, v: 0, n: 0 };
    cur.v += net;
    cur.n += 1;
    byDay.set(d, cur);
  }
  return [...byDay.values()].sort((a, b) => a.d.localeCompare(b.d));
}

/**
 * Криві всіх ботів режиму. Паперові боти є лише в крипті; родина асистента працює в обох режимах,
 * тож в акціях лишається тільки вона.
 */
export async function botCurves(
  db: D1Database,
  opts: { desk: Desk; sinceIso: string; riskPct: number; values: Record<string, unknown>; fees: Fees },
): Promise<BotCurve[]> {
  const { desk, sinceIso, riskPct, values, fees } = opts;
  const sinceDay = sinceIso.slice(0, 10);
  const liveOf = (id: BotId) => {
    if (!isLiveBot(id)) return null;
    const cfg = liveConfig(id, values);
    return cfg.status === "off" ? null : { status: cfg.status, exchange: cfg.exchange };
  };

  const ai = await Promise.all(
    AI_BOTS.map(async (b) => {
      const rows = await aiCurve(db, b.id, desk, sinceIso, fees);
      return { id: b.id, name: b.name, mode: "ai" as const, enabled: b.id === "ai" ? values.pick_enabled !== "off" : aiEnabled(b.id, values), unit: "R" as const, live: null, ...build(rows, "R", riskPct) };
    }),
  );
  if (desk !== "crypto") return ai;

  const paper = await Promise.all(
    BOTS.map(async (b) => {
      const table = DAY_TABLE[b.id];
      const unit: "R" | "%" = isCounterBot(b.id) ? "%" : (table?.unit ?? "R");
      const rows = isCounterBot(b.id)
        ? (await db.prepare(COUNTER_DAYS).bind(b.id, sinceDay).all<RawDay>()).results
        : table
          ? (await db.prepare(table.sql).bind(sinceDay).all<RawDay>()).results
          : await ordersCurve(db, b.id, sinceIso);
      return { id: b.id, name: b.name, mode: b.mode, enabled: values[botEnabledKey(b.id)] !== "off", unit, live: liveOf(b.id), ...build(rows, unit, riskPct) };
    }),
  );
  return [...ai, ...paper];
}

/**
 * Ключі налаштувань, потрібні кривим: вмикачі ботів і стан реальної торгівлі. З реальної торгівлі
 * беруться лише `status` і `exchange` — решту полів (капітал, плече, стеля) крива не показує, а
 * зайві ключі коштували б рядків D1 на кожне відкриття сторінки.
 */
export const curveKeys = (liveKeysOf: (id: (typeof LIVE_BOT_IDS)[number]) => Record<string, string>) => [
  "risk_per_trade_pct",
  "pick_enabled",
  LIVE_ENABLED_KEY,
  ...BOTS.map((b) => botEnabledKey(b.id)),
  ...AI_BOTS.filter((b) => b.id !== "ai").map((b) => `${b.id}_enabled`),
  ...LIVE_BOT_IDS.flatMap((id) => [liveKeysOf(id).status!, liveKeysOf(id).exchange!]),
];
