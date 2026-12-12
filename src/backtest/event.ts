/**
 * Бектест бота Event Driven. Локально, не на Cloudflare.
 *
 * Чого цей бектест НЕ міряє: самої новини. Безкоштовного історичного архіву заголовків із часом публікації
 * не існує, тож подію тут підміняє її ціновий відпечаток — свічка 5m, де обсяг і розмах разом проходять пороги
 * (ті самі функції, якими живий бот підтверджує новину ціною). Тому числа звідси — це межа можливого для
 * геометрії входу, а не очікування від бота: новина й модель можуть лише відсіяти частину таких подій.
 *
 * Чого він міряє точно: скільки коштує затримка. Вхід робиться через latencyMin хвилин після закриття свічки
 * події, і розгортка затримки (0, 5, 15, 30, 60 хв) показує, що лишається від переваги на кожному кроці.
 */

import { bootstrapMeanCi, maxDrawdown } from "./report";
import {
  detectSpikes,
  eventFeeR,
  eventOrder,
  resolveEvent,
  tradeSide,
  type EventRules,
  type EventStatus,
  type Spike,
} from "../worker/bots/event";
import type { Candle } from "../worker/market/types";
import type { Fees, Side } from "../shared/risk";

const HOUR = 60 * 60_000;
const r3 = (v: number) => Number(v.toFixed(3));

export interface EventBacktestConfig {
  rules: EventRules;
  /** Скільки позицій разом. */
  maxPositions: number;
  fees: Fees;
  /** Проковзування на виконаннях за ринком, %. Тейк лімітний, тож його не торкається. */
  slippagePct: number;
  /** Затримка входу від закриття свічки події, хв. 0 — вхід за її закриттям (межа можливого). */
  latencyMin: number;
}

export interface EventTrade {
  symbol: string;
  /** Час закриття свічки події. */
  at: number;
  entryAt: number;
  side: Side;
  /** Бік руху на подію (при direction=fade не дорівнює side). */
  moveSide: Side;
  ret: number;
  volMult: number;
  moveMult: number;
  atr1h: number;
  entry: number;
  stop: number;
  target: number;
  status: EventStatus;
  resolvedAt: number | null;
  exitPrice: number | null;
  /** До комісій. */
  resultR: number | null;
  feeR: number;
  /** Після комісій: саме це йде в підсумки. */
  netR: number | null;
  holdHours: number | null;
}

/** Події всіх монет, зведені в один потік за часом. */
export function eventStream(
  m5: Map<string, Candle[]>,
  h1: Map<string, Candle[]>,
  rules: EventRules,
): { symbol: string; spike: Spike }[] {
  const out: { symbol: string; spike: Spike }[] = [];
  for (const [symbol, candles] of m5) {
    const hours = h1.get(symbol);
    if (!hours?.length) continue;
    for (const spike of detectSpikes(candles, hours, rules)) out.push({ symbol, spike });
  }
  return out.sort((a, b) => a.spike.at - b.spike.at);
}

/**
 * Паперова торгівля потоком подій: вхід за ринком через latencyMin хвилин, стоп від ATR 1h, тейк у R.
 * Подія, для якої всі місця зайняті, пропускається — як і в живому боті.
 */
export function simulateEvent(
  stream: { symbol: string; spike: Spike }[],
  m5: Map<string, Candle[]>,
  bt: EventBacktestConfig,
  window?: { start: number; end: number },
): EventTrade[] {
  const out: EventTrade[] = [];
  const step = Math.max(0, Math.round(bt.latencyMin / 5));
  const slip = Math.max(0, bt.slippagePct) / 100;
  const maxHoldMs = bt.rules.maxHoldHours * HOUR;
  const cooldown = bt.rules.cooldownHours * HOUR;
  /**
   * Місце в портфелі займається з моменту ПОДІЇ, а не з моменту входу: інакше більша затримка
   * сама собою звільняла б місця, і кількість угод на різних затримках не можна було б порівнювати.
   */
  const live: { heldFrom: number; resolvedAt: number | null }[] = [];
  /** Пауза по монеті — від останньої ВЗЯТОЇ події, як у живому боті. */
  const lastTaken = new Map<string, number>();

  for (const { symbol, spike } of stream) {
    if (window && (spike.at < window.start || spike.at > window.end)) continue;
    const side = tradeSide(spike, bt.rules);
    if (!side) continue;
    const since = lastTaken.get(symbol);
    if (since !== undefined && spike.at - since < cooldown) continue;
    const candles = m5.get(symbol);
    if (!candles) continue;
    const entryIdx = spike.index + step;
    const entryCandle = candles[entryIdx];
    // Вхід уже за межами історії: подія в угоду не йде.
    if (!entryCandle) continue;
    const busy = live.filter((p) => p.heldFrom <= spike.at && (p.resolvedAt === null || p.resolvedAt > spike.at)).length;
    if (busy >= bt.maxPositions) continue;
    lastTaken.set(symbol, spike.at);

    const sign = side === "long" ? 1 : -1;
    // Вхід за ринком: проковзування проти нас.
    const entry = entryCandle.close * (1 + sign * slip);
    const order = eventOrder(side, entry, spike.atr1h, bt.rules);
    if (!order) continue;
    const entryAt = entryCandle.closeTime;
    const now = candles[candles.length - 1]!.closeTime;
    const res = resolveEvent({ ...order, entryAt, maxHoldMs }, candles, now, entryIdx);

    // Виходи за ринком (стоп і час) теж платять проковзування; тейк — лімітка.
    let exitPrice = res.exitPrice;
    let resultR = res.resultR;
    if (exitPrice !== null && (res.status === "stop" || res.status === "timeout")) {
      exitPrice = exitPrice * (1 - sign * slip);
      const risk = Math.abs(order.entry - order.stop);
      resultR = risk > 0 ? r3(((exitPrice - order.entry) / risk) * sign) : null;
    }
    const fee = eventFeeR(order, res.status, exitPrice, bt.fees);
    live.push({ heldFrom: spike.at, resolvedAt: res.resolvedAt });
    out.push({
      symbol,
      at: spike.at,
      entryAt,
      side,
      moveSide: spike.moveSide,
      ret: r3(spike.ret),
      volMult: spike.volMult,
      moveMult: spike.moveMult,
      atr1h: spike.atr1h,
      entry: order.entry,
      stop: order.stop,
      target: order.target,
      status: res.status,
      resolvedAt: res.resolvedAt,
      exitPrice,
      resultR,
      feeR: fee,
      netR: resultR === null ? null : r3(resultR - fee),
      holdHours: res.resolvedAt === null ? null : Number(((res.resolvedAt - entryAt) / HOUR).toFixed(2)),
    });
  }
  return out;
}

export interface EventSummary {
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
  avgFeeR: number | null;
  medianHoldHours: number | null;
}

export function eventSummary(trades: EventTrade[], ci = true): EventSummary {
  const closed = trades.filter((t) => t.netR !== null).sort((a, b) => a.resolvedAt! - b.resolvedAt!);
  const rs = closed.map((t) => t.netR!);
  const wins = rs.filter((r) => r > 0).length;
  const gain = rs.filter((r) => r > 0).reduce((s, r) => s + r, 0);
  const loss = -rs.filter((r) => r < 0).reduce((s, r) => s + r, 0);
  const total = rs.reduce((s, r) => s + r, 0);
  const holds = closed.map((t) => t.holdHours!).filter((h) => Number.isFinite(h)).sort((a, b) => a - b);
  return {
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
    avgFeeR: closed.length ? r3(closed.reduce((s, t) => s + t.feeR, 0) / closed.length) : null,
    medianHoldHours: holds.length ? Number(holds[Math.floor(holds.length / 2)]!.toFixed(2)) : null,
  };
}

/** Порядок підписів: кошики («<10», «≥40») — за числом у підписі, решта — за алфавітом. */
function labelOrder(a: string, b: string): number {
  const n = (s: string) => {
    const m = /-?\d+(?:\.\d+)?/.exec(s);
    return m ? Number(m[0]) : NaN;
  };
  const [x, y] = [n(a), n(b)];
  if (Number.isFinite(x) && Number.isFinite(y) && x !== y) return x - y;
  return a.localeCompare(b);
}

function groupBy(trades: EventTrade[], key: (t: EventTrade) => string): Record<string, EventSummary> {
  const groups = new Map<string, EventTrade[]>();
  for (const t of trades) groups.set(key(t), [...(groups.get(key(t)) ?? []), t]);
  return Object.fromEntries([...groups.entries()].sort(([a], [b]) => labelOrder(a, b)).map(([k, v]) => [k, eventSummary(v, false)]));
}

/** Межі кошиків: значення потрапляє в кошик, чия верхня межа перша не менша за нього. */
const bucket = (value: number, edges: number[]) => {
  for (const e of edges) if (value < e) return `<${e}`;
  return `≥${edges[edges.length - 1]}`;
};

export interface EventReport {
  overall: EventSummary & { perDay: number; stillOpen: number };
  bySide: Record<string, EventSummary>;
  /** Наскільки сильним був обсяг події. */
  byVolMult: Record<string, EventSummary>;
  /** Наскільки сильним був рух події. */
  byMoveMult: Record<string, EventSummary>;
  bySymbol: Record<string, EventSummary>;
  byYear: Record<string, EventSummary>;
  byMonth: Record<string, EventSummary>;
}

export function eventReport(trades: EventTrade[], start: number, end: number): EventReport {
  const days = Math.max(1, (end - start) / 86_400_000);
  const month = (t: number) => new Date(t).toISOString().slice(0, 7);
  return {
    overall: {
      ...eventSummary(trades),
      perDay: Number((trades.length / days).toFixed(2)),
      stillOpen: trades.filter((t) => t.status === "open").length,
    },
    bySide: groupBy(trades, (t) => t.side),
    byVolMult: groupBy(trades, (t) => bucket(t.volMult, [10, 20, 40])),
    byMoveMult: groupBy(trades, (t) => bucket(t.moveMult, [5, 7, 10])),
    bySymbol: groupBy(trades, (t) => t.symbol),
    byYear: groupBy(trades, (t) => month(t.at).slice(0, 4)),
    byMonth: groupBy(trades, (t) => month(t.at)),
  };
}

const line = (s: EventSummary) =>
  `угод ${String(s.trades).padStart(5)} · у плюсі ${s.winRate === null ? " — " : String(Math.round(s.winRate * 100)).padStart(3) + "%"} · середнє ${
    s.avgR === null ? "   —  " : (s.avgR > 0 ? "+" : "") + s.avgR.toFixed(3)
  }R${s.avgRCi ? ` [${s.avgRCi[0].toFixed(3)} … ${s.avgRCi[1].toFixed(3)}]` : ""} · разом ${s.totalR.toFixed(0).padStart(5)}R · просадка ${String(s.maxDrawdownR).padStart(5)}R`;

const block = (title: string, groups: Record<string, EventSummary>) => [
  "",
  `${title}:`,
  ...Object.entries(groups).map(([k, s]) => `  ${k.padEnd(12)} ${line(s)}`),
];

export function formatEventReport(
  r: EventReport,
  /** `title` підставляє бот Volume Spike: правила ті самі, інша лише перша стрічка звіту. */
  meta: { from: string; to: string; symbols: number; rules: EventRules; latencyMin: number; maxPositions: number; slippagePct: number; title?: string },
): string {
  const { rules: c } = meta;
  return [
    `${meta.title ?? "Event Driven (ціновий відпечаток події)"} · ${meta.from} — ${meta.to} · ${meta.symbols} монет`,
    `Поріг: обсяг ≥ ${c.minVolMult}× · рух ${c.minMoveMult}…${c.maxMoveMult > 0 ? c.maxMoveMult : "∞"}σ і ≥ ${c.minMovePct}% · вікно ${c.volWindow} свічок 5m · пауза ${c.cooldownHours} год`,
    `Угода: ${c.direction === "momentum" ? "у бік руху" : "проти руху"} · боки ${c.sides} · затримка входу ${meta.latencyMin} хв · стоп ${c.stopAtr} ATR 1h (не ближче ${c.minStopPct}%) · тейк ${c.targetR}R · ${c.maxHoldHours} год · місць ${meta.maxPositions} · проковзування ${meta.slippagePct}%`,
    "",
    `Разом      ${line(r.overall)}`,
    `           подій на добу ${r.overall.perDay} · тейк ${r.overall.target} / стоп ${r.overall.stop} / за часом ${r.overall.timeout} · ще відкрито ${r.overall.stillOpen}`,
    `           комісії ${r.overall.avgFeeR ?? "—"}R на угоду · медіана тримання ${r.overall.medianHoldHours ?? "—"} год`,
    ...block("Бік угоди", r.bySide),
    ...block("Обсяг події", r.byVolMult),
    ...block("Сила руху", r.byMoveMult),
    ...block("Рік", r.byYear),
  ].join("\n");
}

/** Розгортка затримки: те саме на кожному значенні, щоб побачити, скільки її коштує. */
export function latencyCurve(
  stream: { symbol: string; spike: Spike }[],
  m5: Map<string, Candle[]>,
  bt: EventBacktestConfig,
  latencies: number[],
  window?: { start: number; end: number },
): { latencyMin: number; summary: EventSummary }[] {
  return latencies.map((latencyMin) => ({
    latencyMin,
    summary: eventSummary(simulateEvent(stream, m5, { ...bt, latencyMin }, window)),
  }));
}

export function formatLatencyCurve(rows: { latencyMin: number; summary: EventSummary }[]): string {
  return [
    "Затримка входу → що лишається від переваги:",
    ...rows.map((x) => `  ${String(x.latencyMin).padStart(3)} хв   ${line(x.summary)}`),
  ].join("\n");
}

export function eventTradesCsv(trades: EventTrade[]): string {
  const head = "symbol,event_at,entry_at,side,move_side,ret,vol_mult,move_mult,entry,stop,target,status,exit_price,result_r,fee_r,net_r,hold_hours";
  const iso = (t: number | null) => (t === null ? "" : new Date(t).toISOString());
  return [
    head,
    ...trades.map((t) =>
      [
        t.symbol, iso(t.at), iso(t.entryAt), t.side, t.moveSide, t.ret, t.volMult, t.moveMult,
        t.entry, t.stop, t.target, t.status, t.exitPrice ?? "", t.resultR ?? "", t.feeR, t.netR ?? "", t.holdHours ?? "",
      ].join(","),
    ),
  ].join("\n");
}
