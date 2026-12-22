import { feeR, type Fees, type Side } from "../shared/risk";
import { PICK_HIT_BASE_RATE, PICK_TARGET_BASE_RATE, type PickStatus, type PickVerdict } from "./pick";

/**
 * Облік ідей скану: результат кожної ідеї й підсумки. Чисті функції; рядки бере API з таблиці picks.
 * Повтори (та сама монета й напрямок, поки попередня ідея відкрита) не є окремими ідеями: їх лише рахуємо.
 */

export interface PickRecord {
  id: number;
  created_at: string;
  symbol: string;
  side: Side;
  entry_kind: "market" | "pullback";
  entry: number;
  stop: number;
  target: number;
  score: number;
  verdict: PickVerdict;
  probability: number | null;
  status: PickStatus;
  /** Результат у R без комісій. */
  result_r: number | null;
  resolved_at: string | null;
  /** Скільки разів поспіль ідею повторили наступні скани. */
  repeats: number;
  /** Чи пройшла ціна +1R до закриття: 1 | 0; null у відкритих, без входу та в ідеях до міграції 0019. */
  hit?: number | null;
  /** Версія правил, за якими складено ідею (PICK_RULES_VERSION). */
  rules_version?: number | null;
  /** Стиль балу й поріг фільтра імпульсу на момент ідеї: щоб історію можна було різати на однорідні періоди. */
  pick_style?: string | null;
  min_rsi_1h?: number | null;
  /** Бот родини, якому належить ідея; у рядках до міграції 0035 завжди 'ai'. */
  bot?: string | null;
}

/** win — ідея підтвердилась (ціль або закриття за часом у плюсі); loss — програла; open — ще триває; none — вхід не виконався. */
export type PickOutcome = "win" | "loss" | "open" | "none";

export function outcome(r: Pick<PickRecord, "status" | "result_r">): PickOutcome {
  if (r.status === "open") return "open";
  if (r.status === "unfilled") return "none";
  if (r.status === "target") return "win";
  if (r.status === "stop") return "loss";
  return (r.result_r ?? 0) > 0 ? "win" : "loss";
}

/**
 * Результат після комісій, R. Вхід за ринком платить taker, лімітка — maker; ціль виходить лімітним ордером (maker),
 * стоп і закриття за часом — за ринком (taker). null, поки ідея відкрита або вхід не виконався.
 */
export function netR(r: Pick<PickRecord, "side" | "entry_kind" | "entry" | "stop" | "status" | "result_r">, fees: Fees): number | null {
  if (r.result_r === null || r.status === "open" || r.status === "unfilled") return null;
  const dir = r.side === "long" ? 1 : -1;
  const exit = r.entry + dir * r.result_r * Math.abs(r.entry - r.stop);
  const fee = feeR(
    { price: r.entry, kind: r.entry_kind === "market" ? "taker" : "maker" },
    r.stop,
    [{ price: exit, share: 1, kind: r.status === "target" ? "maker" : "taker" }],
    fees,
  );
  return Number((r.result_r - fee).toFixed(2));
}

export interface PickGroup {
  ideas: number;
  open: number;
  /** Вхід не виконався. */
  unfilled: number;
  wins: number;
  losses: number;
  target: number;
  stop: number;
  expired: number;
  /**
   * Частка закритих ідей, що вийшли в плюс. Увага: сюди входять і закриття за часом у дрібному плюсі,
   * тож це не «влучність» — для неї дивись targetRate і hitRate.
   */
  winRate: number | null;
  /** Частка закритих, що дійшли до цілі 2R. Головна метрика влучності: закриття за часом її не роздуває. */
  targetRate: number | null;
  /** Скільки закритих ідей пройшли +1R і по скількох це взагалі відомо (у старих ідеях hit не писався). */
  hits: number;
  hitKnown: number;
  hitRate: number | null;
  /** Після комісій. */
  avgR: number | null;
  totalR: number;
  /** Скільки з totalR зробили влучання в ціль і скільки — усі інші закриті ідеї. */
  targetR: number;
  restR: number;
}

export function group(rows: PickRecord[], fees: Fees): PickGroup {
  const g: PickGroup = {
    ideas: rows.length, open: 0, unfilled: 0, wins: 0, losses: 0, target: 0, stop: 0, expired: 0,
    winRate: null, targetRate: null, hits: 0, hitKnown: 0, hitRate: null, avgR: null, totalR: 0, targetR: 0, restR: 0,
  };
  let closed = 0;
  for (const r of rows) {
    const o = outcome(r);
    if (o === "open") g.open++;
    else if (o === "none") g.unfilled++;
    else {
      closed++;
      if (o === "win") g.wins++;
      else g.losses++;
      const net = netR(r, fees) ?? 0;
      if (r.status === "target") {
        g.target++;
        g.targetR += net;
      } else {
        if (r.status === "stop") g.stop++;
        else g.expired++;
        g.restR += net;
      }
      if (r.hit !== null && r.hit !== undefined) {
        g.hitKnown++;
        if (r.hit) g.hits++;
      }
    }
  }
  g.targetR = Number(g.targetR.toFixed(2));
  g.restR = Number(g.restR.toFixed(2));
  g.totalR = Number((g.targetR + g.restR).toFixed(2));
  if (closed) {
    g.winRate = g.wins / closed;
    g.targetRate = g.target / closed;
    g.avgR = Number((g.totalR / closed).toFixed(2));
  }
  if (g.hitKnown) g.hitRate = g.hits / g.hitKnown;
  return g;
}

export interface PickSummary {
  all: PickGroup;
  byVerdict: Record<PickVerdict, PickGroup>;
  bySide: Record<Side, PickGroup>;
  byEntry: Record<"market" | "pullback", PickGroup>;
  /**
   * Оцінки ШІ проти факту: середня обіцяна ймовірність цілі й частка ідей, що дійшли до цілі.
   * `anchor` і `hitAnchor` — базові частоти цілі й події +1R із бектесту: з ними порівнюють targetRate і hitRate.
   */
  calibration: { n: number; predicted: number | null; actual: number | null; anchor: number; hitAnchor: number };
}

/**
 * `anchors` — базові частоти бота родини з бектесту: у кожного з них своя геометрія, тож і «звичайна ідея
 * без переваги» в кожного своя. Без них беруться числа AI Analyst.
 */
export function summarize(rows: PickRecord[], fees: Fees, anchors?: { anchor?: number; hitAnchor?: number }): PickSummary {
  const by = <K extends string>(keys: readonly K[], key: (r: PickRecord) => K) =>
    Object.fromEntries(keys.map((k) => [k, group(rows.filter((r) => key(r) === k), fees)])) as Record<K, PickGroup>;
  const rated = rows.filter((r) => r.verdict === "pick" && r.probability !== null && (r.status === "target" || r.status === "stop" || r.status === "expired"));
  return {
    all: group(rows, fees),
    byVerdict: by(["pick", "pass", "none"] as const, (r) => r.verdict),
    bySide: by(["long", "short"] as const, (r) => r.side),
    byEntry: by(["market", "pullback"] as const, (r) => r.entry_kind),
    calibration: {
      n: rated.length,
      predicted: rated.length ? rated.reduce((s, r) => s + r.probability!, 0) / rated.length : null,
      actual: rated.length ? rated.filter((r) => r.status === "target").length / rated.length : null,
      anchor: anchors?.anchor ?? PICK_TARGET_BASE_RATE,
      hitAnchor: anchors?.hitAnchor ?? PICK_HIT_BASE_RATE,
    },
  };
}
