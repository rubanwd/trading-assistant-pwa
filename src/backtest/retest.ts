/**
 * Бектест бота Breakout Retest. Локально, не на Cloudflare.
 *
 * Що саме міряється. Тригер бота — сама ціна (пробій попереднього максимуму на 15m), тож бектест
 * бачить його повністю, як і в бота стрибків обсягу: нічого недоступного (новин, оголошень) у
 * правилах немає. Рахують ті самі функції, що в рушії: `latestBreakout`, `retestOrder` і
 * `resolveTube` з виходом за часом «лише в плюсі».
 *
 * Два проходи, як у бектесті каналів:
 *   1) монети по одній (разом свічки 15m у пам'ять не влазять): на кожному циклі бота — сетап,
 *      ордер і його доля, якби бот його взяв. Доля ордера не залежить від того, що бот брав іще,
 *      тож рахувати її можна окремо;
 *   2) портфель на зведеному потоці: місця, одна монета за раз і пауза після угоди.
 *
 * Список монет на кожен день беруть денні свічки: топ-N за обігом ЗА ПОПЕРЕДНЮ добу (у проді бот
 * бере топ за обігом із тікерів Bybit). Попередню — щоб у вибір не потрапило знання про майбутнє.
 */

import { RETEST_DEFAULTS, type RetestConfig } from "../shared/bots";
import type { Fees, Side } from "../shared/risk";
import { latestBreakout, retestOrder, type RetestFind, type RetestRules } from "../worker/bots/retest";
import { resolveTube, tubeFeeR, type TubeStatus } from "../worker/bots/tube";
import { atr } from "../worker/indicators";
import type { Candle } from "../worker/market/types";
import { bootstrapMeanCi, maxDrawdown } from "./report";

const M15 = 15 * 60_000;
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const r3 = (v: number) => Number(v.toFixed(3));

/** Цикл рушія ходить раз на півгодини (о :03 і :33), тож рішення ухвалюються на свічках :00 і :30. */
export const CYCLE_MS = 30 * 60_000;

export interface RetestBacktestConfig {
  rules: RetestRules;
  /** Скільки позицій і ліміток разом. */
  maxPositions: number;
  /** Скільки монет у списку за обігом. */
  topN: number;
  /** Невиконана лімітка живе стільки хвилин. */
  orderTtlMin: number;
  /** Через скільки хвилин після закриття свічки цикл ставить ордер (Cron о :03 і :33). */
  latencyMin: number;
  fees: Fees;
  /** Проковзування на виконаннях за ринком (стоп і вихід за часом), %. Лімітки — за своєю ціною. */
  slippagePct: number;
}

export const defaultConfig = (over: Partial<RetestConfig> = {}): RetestBacktestConfig => {
  const cfg = { ...RETEST_DEFAULTS, ...over };
  return {
    rules: cfg,
    maxPositions: cfg.maxPositions,
    topN: cfg.topN,
    orderTtlMin: cfg.orderTtlMin,
    latencyMin: 3,
    fees: { makerPct: 0.02, takerPct: 0.05 },
    slippagePct: 0.02,
  };
};

/** Один ордер бота з його долею: ставиться на циклі, наливається на відкаті або знімається. */
export interface RetestTrade {
  symbol: string;
  side: Side;
  /** Коли поставлено лімітку, мс UTC. */
  placedAt: number;
  expiresAt: number;
  /** Свічка пробою. */
  breakAt: number;
  prevHigh: number;
  peak: number;
  rangeAtr: number;
  breakPct: number;
  /** Вік пробою на момент постановки, свічок 15m. */
  ageBars: number;
  turnoverM: number;
  entry: number;
  stop: number;
  target: number;
  targetR: number;
  /** Наскільки лімітка нижче ціни на момент постановки, %. */
  gapPct: number;
  status: TubeStatus;
  filledAt: number | null;
  resolvedAt: number | null;
  exitPrice: number | null;
  resultR: number | null;
  feeR: number | null;
  /** Після комісій і проковзування: саме це йде в підсумки. */
  netR: number | null;
  holdHours: number | null;
}

/** Скільки свічок 15m після постановки переглядає виконання: TTL плюс два тижні на позицію в мінусі. */
const REPLAY_BARS = 1400;

/**
 * Усі ордери однієї монети без портфельних обмежень: на кожному циклі бота — свіжий сетап і його доля.
 *
 * `inUniverse(at)` відповідає, чи була монета в списку (топ за обігом) у цей момент: поза списком бот
 * її не бачить узагалі.
 */
export function symbolTrades(symbol: string, m15: Candle[], bt: RetestBacktestConfig, inUniverse: (at: number) => boolean): RetestTrade[] {
  if (m15.length < bt.rules.lookback + 4) return [];
  const atrSeries = atr(m15, 14);
  const out: RetestTrade[] = [];
  const slip = Math.max(0, bt.slippagePct) / 100;
  const maxHoldMs = bt.rules.maxHoldHours * HOUR;
  const hardHoldMs = bt.rules.hardHoldHours > 0 ? bt.rules.hardHoldHours * HOUR : 0;
  const now = m15[m15.length - 1]!.closeTime;

  for (let d = bt.rules.lookback + 1; d < m15.length; d++) {
    const c = m15[d]!;
    // Рішення — лише на циклах бота: свічки, що закрились о :00 і :30.
    if ((c.closeTime + 1) % CYCLE_MS !== 0) continue;
    const a = atrSeries[d];
    if (typeof a !== "number" || !Number.isFinite(a) || a <= 0) continue;
    const placedAt = c.closeTime + 1 + bt.latencyMin * 60_000;
    if (!inUniverse(placedAt)) continue;
    const find: RetestFind | null = latestBreakout(symbol, m15, bt.rules, placedAt, { end: d, atr15: a });
    if (!find) continue;
    const order = retestOrder(find, bt.rules);
    if (!order) continue;

    const expiresAt = placedAt + bt.orderTtlMin * 60_000;
    const res = resolveTube(
      { side: order.side, entry: order.entry, stop: order.stop, target: order.target, placedAt, expiresAt, maxHoldMs, mode: "retest", profitOnlyTimeout: true, hardHoldMs },
      m15.slice(d + 1, d + 1 + REPLAY_BARS),
      now,
    );
    const sign = order.side === "long" ? 1 : -1;
    // Виходи за ринком (стоп і час) платять проковзування; вхід і тейк — лімітки.
    let exitPrice = res.exitPrice;
    let resultR = res.resultR;
    if (exitPrice !== null && (res.status === "stop" || res.status === "timeout")) {
      exitPrice = exitPrice * (1 - sign * slip);
      const risk = Math.abs(order.entry - order.stop);
      resultR = risk > 0 ? r3(((exitPrice - order.entry) / risk) * sign) : null;
    }
    const fee = tubeFeeR(order, res.status, exitPrice, bt.fees, "retest");
    out.push({
      symbol,
      side: order.side,
      placedAt,
      expiresAt,
      breakAt: find.at,
      prevHigh: find.prevHigh,
      peak: find.peak,
      rangeAtr: find.rangeAtr,
      breakPct: find.breakPct,
      ageBars: find.ageBars,
      turnoverM: find.turnoverM,
      entry: order.entry,
      stop: order.stop,
      target: order.target,
      targetR: order.targetR,
      gapPct: order.gapPct,
      status: res.status,
      filledAt: res.filledAt,
      resolvedAt: res.resolvedAt,
      exitPrice,
      resultR,
      feeR: fee,
      netR: resultR === null || fee === null ? null : r3(resultR - fee),
      holdHours: res.filledAt === null || res.resolvedAt === null ? null : Number(((res.resolvedAt - res.filledAt) / HOUR).toFixed(2)),
    });
  }
  return out;
}

/**
 * Портфель: із усіх можливих ордерів лишаються ті, які бот справді поставив би.
 *
 * Правила ті самі, що в `planRetest`: місце займає і лімітка, і позиція; монета, де вже щось
 * працює, нового ордера не отримує (саме тому поспіль узятих ордерів однієї монети немає); після
 * ВИКОНАНОЇ угоди монета йде на паузу. Місце звільняється, коли ордер знято (TTL) або позиція
 * закрилась.
 */
export function selectTrades(all: RetestTrade[], bt: RetestBacktestConfig, window?: { start: number; end: number }): RetestTrade[] {
  const cooldown = bt.rules.cooldownHours * HOUR;
  const sorted = [...all].sort((a, b) => a.placedAt - b.placedAt || a.symbol.localeCompare(b.symbol));
  /** Коли ордер звільняє місце: закриття позиції, а якщо не налився — зняття лімітки. */
  const freeAt = (t: RetestTrade) => (t.filledAt === null ? t.expiresAt : (t.resolvedAt ?? Infinity));
  const live: { symbol: string; until: number }[] = [];
  const pausedUntil = new Map<string, number>();
  const out: RetestTrade[] = [];

  for (const t of sorted) {
    if (window && (t.placedAt < window.start || t.placedAt > window.end)) continue;
    // Місця, що вже звільнились, викидаємо; решта зайнята на момент постановки.
    const busy = live.filter((p) => p.until > t.placedAt);
    live.length = 0;
    live.push(...busy);
    if (busy.some((p) => p.symbol === t.symbol)) continue;
    if ((pausedUntil.get(t.symbol) ?? 0) > t.placedAt) continue;
    if (busy.length >= bt.maxPositions) continue;
    if (t.filledAt !== null) pausedUntil.set(t.symbol, t.filledAt + cooldown);
    live.push({ symbol: t.symbol, until: freeAt(t) });
    out.push(t);
  }
  return out;
}

// ── Звіт ────────────────────────────────────────────────────────────────────

export interface RetestSummary {
  /** Поставлених ордерів. */
  orders: number;
  /** Скільки з них налилось. */
  filled: number;
  fillRate: number | null;
  /** Закритих угод. */
  trades: number;
  winRate: number | null;
  avgR: number | null;
  avgRCi: [number, number] | null;
  totalR: number;
  profitFactor: number | null;
  maxDrawdownR: number;
  target: number;
  stop: number;
  timeout: number;
  stillOpen: number;
  avgFeeR: number | null;
  avgTargetR: number | null;
  medianHoldHours: number | null;
}

export function summarize(trades: RetestTrade[], ci = true): RetestSummary {
  const filled = trades.filter((t) => t.filledAt !== null);
  const closed = filled.filter((t) => t.netR !== null).sort((a, b) => (a.resolvedAt ?? 0) - (b.resolvedAt ?? 0));
  const rs = closed.map((t) => t.netR!);
  const wins = rs.filter((r) => r > 0).length;
  const gain = rs.filter((r) => r > 0).reduce((s, r) => s + r, 0);
  const loss = -rs.filter((r) => r < 0).reduce((s, r) => s + r, 0);
  const total = rs.reduce((s, r) => s + r, 0);
  const holds = closed.map((t) => t.holdHours!).filter((h) => Number.isFinite(h)).sort((a, b) => a - b);
  return {
    orders: trades.length,
    filled: filled.length,
    fillRate: trades.length ? r3(filled.length / trades.length) : null,
    trades: rs.length,
    winRate: rs.length ? r3(wins / rs.length) : null,
    avgR: rs.length ? r3(total / rs.length) : null,
    avgRCi: ci ? bootstrapMeanCi(rs) : null,
    totalR: Number(total.toFixed(2)),
    profitFactor: loss > 0 ? Number((gain / loss).toFixed(2)) : null,
    maxDrawdownR: maxDrawdown(rs),
    target: closed.filter((t) => t.status === "target").length,
    stop: closed.filter((t) => t.status === "stop").length,
    timeout: closed.filter((t) => t.status === "timeout").length,
    stillOpen: filled.filter((t) => t.status === "open").length,
    avgFeeR: closed.length ? r3(closed.reduce((s, t) => s + (t.feeR ?? 0), 0) / closed.length) : null,
    avgTargetR: trades.length ? r3(trades.reduce((s, t) => s + t.targetR, 0) / trades.length) : null,
    medianHoldHours: holds.length ? Number(holds[Math.floor(holds.length / 2)]!.toFixed(2)) : null,
  };
}

const bucket = (v: number, edges: number[]) => {
  for (const e of edges) if (v < e) return `<${e}`;
  return `≥${edges[edges.length - 1]}`;
};

function groupBy(trades: RetestTrade[], key: (t: RetestTrade) => string): Record<string, RetestSummary> {
  const groups = new Map<string, RetestTrade[]>();
  for (const t of trades) groups.set(key(t), [...(groups.get(key(t)) ?? []), t]);
  const order = (a: string, b: string) => {
    const na = Number(a.replace(/[^\d.-]/g, ""));
    const nb = Number(b.replace(/[^\d.-]/g, ""));
    return Number.isFinite(na) && Number.isFinite(nb) && /[<≥]/.test(a) ? na - nb : a.localeCompare(b);
  };
  return Object.fromEntries([...groups.keys()].sort(order).map((k) => [k, summarize(groups.get(k)!)]));
}

export interface RetestReport {
  overall: RetestSummary & { perDay: number };
  bySide: Record<string, RetestSummary>;
  byRange: Record<string, RetestSummary>;
  byGap: Record<string, RetestSummary>;
  bySymbol: Record<string, RetestSummary>;
  byYear: Record<string, RetestSummary>;
  byMonth: Record<string, RetestSummary>;
}

export function report(trades: RetestTrade[], start: number, end: number): RetestReport {
  const days = Math.max(1, (end - start) / DAY);
  const filled = trades.filter((t) => t.filledAt !== null);
  const month = (t: number) => new Date(t).toISOString().slice(0, 7);
  return {
    overall: { ...summarize(trades), perDay: Number((filled.length / days).toFixed(2)) },
    bySide: groupBy(trades, (t) => t.side),
    byRange: groupBy(trades, (t) => bucket(t.rangeAtr, [1, 2, 4])),
    byGap: groupBy(trades, (t) => bucket(t.gapPct, [0.25, 0.5, 1])),
    bySymbol: groupBy(trades, (t) => t.symbol),
    byYear: groupBy(trades, (t) => month(t.placedAt).slice(0, 4)),
    byMonth: groupBy(trades, (t) => month(t.placedAt)),
  };
}

const line = (s: RetestSummary) =>
  `ордерів ${String(s.orders).padStart(5)} · налилось ${s.fillRate === null ? " — " : String(Math.round(s.fillRate * 100)).padStart(3) + "%"} · угод ${String(s.trades).padStart(5)} · у плюсі ${
    s.winRate === null ? " — " : String(Math.round(s.winRate * 100)).padStart(3) + "%"
  } · середнє ${s.avgR === null ? "   —  " : (s.avgR > 0 ? "+" : "") + s.avgR.toFixed(3)}R${
    s.avgRCi ? ` [${s.avgRCi[0].toFixed(3)} … ${s.avgRCi[1].toFixed(3)}]` : ""
  } · разом ${s.totalR.toFixed(0).padStart(5)}R · просадка ${String(s.maxDrawdownR).padStart(5)}R`;

const block = (title: string, groups: Record<string, RetestSummary>) => ["", `${title}:`, ...Object.entries(groups).map(([k, s]) => `  ${k.padEnd(12)} ${line(s)}`)];

export function formatReport(r: RetestReport, meta: { from: string; to: string; symbols: number; bt: RetestBacktestConfig }): string {
  const c = meta.bt.rules;
  return [
    `Breakout Retest (пробій максимуму на 15m і вхід на відкаті) · ${meta.from} — ${meta.to} · ${meta.symbols} монет`,
    `Сетап: максимум ${c.lookback} свічок 15m · закриття за рівнем ≥ ${c.minBreakPct}% · висота ≥ ${c.minRangeAtr} ATR · не старший за ${c.maxAgeBars} свічки · боки ${c.sides}`,
    `Угода: лімітка на ${c.entryPullback} висоти нижче максимуму (живе ${meta.bt.orderTtlMin} хв) · тейк на максимумі${c.targetGap > 0 ? ` мінус ${c.targetGap} висоти` : ""} · стоп ${c.stopAtr} ATR 15m (не ближче ${c.minStopPct}%)`,
    `Вихід: у плюсі через ${c.maxHoldHours} год${c.hardHoldHours > 0 ? `, у мінусі через ${c.hardHoldHours} год` : ", у мінусі — лише за стопом"} · пауза по монеті ${c.cooldownHours} год · місць ${meta.bt.maxPositions} · топ-${meta.bt.topN} за обігом · проковзування ${meta.bt.slippagePct}%`,
    "",
    `Разом      ${line(r.overall)}`,
    `           угод на добу ${r.overall.perDay} · тейк ${r.overall.target} / стоп ${r.overall.stop} / за часом ${r.overall.timeout} · ще відкрито ${r.overall.stillOpen}`,
    `           тейк у середньому ${r.overall.avgTargetR ?? "—"}R · комісії ${r.overall.avgFeeR ?? "—"}R на угоду · медіана тримання ${r.overall.medianHoldHours ?? "—"} год`,
    ...block("Бік угоди", r.bySide),
    ...block("Висота пробою, ATR", r.byRange),
    ...block("Глибина відкату до лімітки, %", r.byGap),
    ...block("Рік", r.byYear),
  ].join("\n");
}

export function tradesCsv(trades: RetestTrade[]): string {
  const iso = (v: number | null) => (v === null ? "" : new Date(v).toISOString());
  const head = "placed_at,symbol,side,break_at,age_bars,prev_high,peak,range_atr,break_pct,gap_pct,entry,stop,target,target_r,turnover_m,status,filled_at,resolved_at,exit,result_r,fee_r,net_r,hold_hours";
  return (
    [
      head,
      ...trades.map((t) =>
        [
          iso(t.placedAt), t.symbol, t.side, iso(t.breakAt), t.ageBars, t.prevHigh, t.peak, t.rangeAtr, t.breakPct, t.gapPct,
          t.entry, t.stop, t.target, t.targetR, t.turnoverM, t.status, iso(t.filledAt), iso(t.resolvedAt), t.exitPrice ?? "",
          t.resultR ?? "", t.feeR ?? "", t.netR ?? "", t.holdHours ?? "",
        ].join(","),
      ),
    ].join("\n") + "\n"
  );
}

// ── Список монет за обігом ──────────────────────────────────────────────────

/**
 * Топ-N монет на кожну добу за обігом ЗА ПОПЕРЕДНЮ добу: так список будується лише з того, що бот
 * знав би на початок доби. У проді той самий список дають тікери Bybit (обіг за останні 24 години).
 */
export function dailyUniverse(daily: { symbol: string; candles: Candle[] }[], topN: number): Map<string, Set<string>> {
  const byDay = new Map<string, { symbol: string; turnover: number }[]>();
  for (const { symbol, candles } of daily) {
    for (const c of candles) {
      if (!Number.isFinite(c.volume) || !Number.isFinite(c.close)) continue;
      // Обіг цієї доби вирішує склад списку на НАСТУПНУ добу.
      const next = new Date(c.closeTime + 1).toISOString().slice(0, 10);
      byDay.set(next, [...(byDay.get(next) ?? []), { symbol, turnover: c.volume * c.close }]);
    }
  }
  const out = new Map<string, Set<string>>();
  for (const [day, rows] of byDay) {
    out.set(day, new Set(rows.sort((a, b) => b.turnover - a.turnover).slice(0, topN).map((r) => r.symbol)));
  }
  return out;
}

/** Чи була монета в списку на добу моменту `at`. */
export const inUniverseAt = (universe: Map<string, Set<string>>, symbol: string) => (at: number) =>
  universe.get(new Date(at).toISOString().slice(0, 10))?.has(symbol) ?? false;
