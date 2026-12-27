import type { CounterConfig, DualExtras } from "../shared/bots";
import type { Fees } from "../shared/risk";
import {
  COUNTER_H1_LIMIT,
  counterFeePct,
  counterFeatures,
  counterSlipPct,
  counterLevel,
  counterPnlPct,
  counterRoiPct,
  counterStop,
  counterTarget,
  needsAdd,
  planCounterCycle,
  replayCounter,
  type CounterFeatures,
  type CounterOrder,
  type CounterPosition,
} from "../worker/bots/counter";
import { TUBE_H4_LIMIT } from "../worker/bots/tube";
import type { Candle } from "../worker/market/types";
import { timeframeFeatures, type TimeframeFeatures } from "../worker/snapshot";
import { bootstrapMeanCi, maxDrawdown } from "./report";
import type { SymbolCandles } from "./simulate";

/**
 * Бектест бота Counter Trend: ті самі ознаки, рівні ліміток, план циклу й паперове виконання, що й у рушії
 * (src/worker/bots/counter.ts). Цикл щогодини о HH:04 (рушій стартує о :03): ознаки зі свічок 1h і 4h, що вже
 * закрились; лімітки живуть годину; виконання, добір, тейк, ліквідація й закриття за часом — за свічками 15m.
 * Облік у % капіталу бота, а не в R: розмір позиції задано часткою капіталу, а не ризиком.
 *
 * Чого бектест не бачить: черги в стакані (лімітка вважається виконаною, коли ціна її пройшла — частково це
 * моделює `fillDepthPct`, який вимагає проходу на задану частку ціни), проковзування ліквідації в різкому русі
 * (вона рахується за розрахунковою ціною), тарифної сітки підтримуючої маржі Bybit і того, що біржа може закрити
 * позицію раніше через комісії. Фандинг — історичні ставки Binance.
 */

const HOUR = 3_600_000;
/** Зсув циклу від початку години: рушій запускається о :03 і ставить ордери за хвилину. */
export const CYCLE_DELAY_MS = 4 * 60_000;
/** Лімітка живе годину: до наступного циклу. */
const ORDER_TTL_MS = HOUR;

export interface CounterHour {
  /** Момент циклу, мс UTC. */
  t: number;
  features: CounterFeatures[];
}

function firstIndex<T>(arr: T[], pred: (x: T) => boolean): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pred(arr[mid]!)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/**
 * Ознаки всіх монет на кожен цикл. Залежать лише від вікна профілю й кількості смуг, тож для сітки параметрів
 * рахуються один раз на кожну таку пару. Монета без свіжої свічки 1h у цикл не йде.
 */
export function counterHours(symbols: SymbolCandles[], from: number, to: number, opts: Pick<CounterConfig, "profileHours" | "bins">): CounterHour[] {
  const state = symbols.map((s) => ({ s, i1: 0, i4: 0, k4: -1, f4: null as TimeframeFeatures | null }));
  const out: CounterHour[] = [];
  for (let h = Math.ceil(from / HOUR) * HOUR; h <= to; h += HOUR) {
    const t = h + CYCLE_DELAY_MS;
    const features: CounterFeatures[] = [];
    for (const st of state) {
      const h1 = st.s["1h"];
      const h4 = st.s["4h"];
      while (st.i1 < h1.length && h1[st.i1]!.closeTime < t) st.i1++;
      while (st.i4 < h4.length && h4[st.i4]!.closeTime < t) st.i4++;
      if (st.i1 === 0 || h1[st.i1 - 1]!.closeTime < t - 2 * HOUR) continue;
      if (st.i4 !== st.k4) {
        st.k4 = st.i4;
        st.f4 = st.i4 ? timeframeFeatures(h4.slice(Math.max(0, st.i4 - TUBE_H4_LIMIT), st.i4)) : null;
      }
      const f = counterFeatures(st.s.symbol, h1.slice(Math.max(0, st.i1 - COUNTER_H1_LIMIT), st.i1), st.f4, opts);
      if (f) features.push(f);
    }
    out.push({ t, features });
  }
  return out;
}

export interface CounterBacktestConfig {
  cfg: CounterConfig & Partial<DualExtras>;
  fees: Fees;
  /**
   * Проковзування на ринкових виконаннях (стоп, закриття за часом, ліквідація), % від ціни.
   * Це припущення бектесту про біржу, а не налаштування бота: у ботів, які проковзування не книжать
   * (`cfg.slippagePct` = 0), воно все одно рахується, бо реальний рахунок його платить.
   */
  slippagePct: number;
  /** Фактично нараховані ставки фандингу по монетах; без них фандинг не враховується. */
  funding?: Map<string, { at: number; paid: number }[]>;
}

export interface CounterTrade {
  symbol: string;
  side: "long" | "short";
  openedAt: number;
  closedAt: number;
  entry: number;
  exit: number;
  adds: number;
  /** Маржа позиції, частка капіталу бота. */
  share: number;
  reason: "target" | "stop" | "timeout" | "liquidation";
  /** Усе у % капіталу бота. */
  pnlPct: number;
  feePct: number;
  slipPct: number;
  fundingPct: number;
  netPct: number;
  /** Результат у % від суми позиції, як показує біржа. */
  roiPct: number;
  hours: number;
}

export interface CounterHourPoint {
  t: number;
  /** % капіталу, зафіксовані цієї години. */
  net: number;
  open: boolean;
}

export interface CounterResult {
  trades: CounterTrade[];
  hours: CounterHourPoint[];
  /** Скільки ліміток поставлено й скільки з них виконалось. */
  placed: number;
  filled: number;
  adds: number;
}

/** Фандинг позиції за час життя, % капіталу: ставки на обсяг, який позиція мала в момент нарахування. */
function fundingFor(
  events: { at: number; paid: number }[] | undefined,
  side: "long" | "short",
  leverage: number,
  legs: { at: number; share: number }[],
  from: number,
  to: number,
): number {
  if (!events?.length) return 0;
  const dir = side === "long" ? 1 : -1;
  let sum = 0;
  for (let i = firstIndex(events.map((e) => e.at), (x) => x > from); i < events.length; i++) {
    const e = events[i]!;
    if (e.at > to) break;
    const share = legs.filter((l) => l.at <= e.at).reduce((s, l) => s + l.share, 0);
    sum += -dir * e.paid * share * leverage * 100;
  }
  return sum;
}

/**
 * Симуляція бота по готових ознаках. m15 — свічки 15m кожної монети.
 * Повторює кроки рушія: щогодини доводиться те, що сталося між циклами, потім ставляться нові лімітки
 * (якщо позиції немає) або перевіряється, чи час добрати.
 */
export function simulateCounter(hours: CounterHour[], m15: Map<string, Candle[]>, bt: CounterBacktestConfig): CounterResult {
  const { cfg } = bt;
  const legShare = 1 / cfg.parts;
  const trades: CounterTrade[] = [];
  const points: CounterHourPoint[] = [];
  let position: CounterPosition | null = null;
  let pending: CounterOrder[] = [];
  let legs: { at: number; share: number }[] = [];
  let feePct = 0;
  let slipPct = 0;
  let trackedTo: number | null = null;
  let nextId = 1;
  let placed = 0;
  let filled = 0;
  let adds = 0;

  for (const { t, features } of hours) {
    const symbols = new Set([...(position ? [position.symbol] : []), ...pending.map((o) => o.symbol)]);
    const candles = new Map<string, Candle[]>();
    for (const symbol of symbols) {
      const all = m15.get(symbol) ?? [];
      const from = trackedTo ?? Math.min(position?.filledAt ?? Infinity, ...pending.map((o) => o.placedAt));
      const lo = firstIndex(all, (c) => c.closeTime > from);
      const hi = firstIndex(all, (c) => c.closeTime > t);
      candles.set(symbol, all.slice(lo, hi));
    }
    const r = replayCounter({ orders: pending, position, candles, now: t, cfg, trackedTo });
    let net = 0;
    for (const ev of r.events) {
      if (ev.type === "fill") {
        filled++;
        position = {
          symbol: ev.symbol, side: ev.side, share: legShare, leverage: cfg.leverage, entry: ev.price,
          target: counterTarget(ev.price, ev.side, cfg.takePct, cfg.leverage), stop: counterStop(ev.price, ev.side, cfg.stopPct, cfg.leverage), liq: 0, adds: 0, filledAt: ev.at,
        };
        legs = [{ at: ev.at, share: legShare }];
        feePct = counterFeePct(legShare, cfg.leverage, "maker", bt.fees);
        slipPct = 0;
      } else if (ev.type === "add") {
        adds++;
        legs.push({ at: ev.at, share: legShare });
        feePct += counterFeePct(legShare, cfg.leverage, "maker", bt.fees);
      } else if (ev.type === "close") {
        const p = position!;
        const share = legs.reduce((s, l) => s + l.share, 0);
        const taker = ev.reason !== "target";
        feePct += counterFeePct(share, cfg.leverage, taker ? "taker" : "maker", bt.fees);
        // Проковзування лише на ринкових виходах: тейк — лімітка.
        if (taker) slipPct += counterSlipPct(share, cfg.leverage, bt.slippagePct);
        const pnl = counterPnlPct({ side: p.side, entry: p.entry, leverage: cfg.leverage, share }, ev.price);
        const fund = fundingFor(bt.funding?.get(p.symbol), p.side, cfg.leverage, legs, p.filledAt, ev.at);
        const netPct = pnl - feePct - slipPct + fund;
        trades.push({
          symbol: p.symbol,
          side: p.side,
          openedAt: p.filledAt,
          closedAt: ev.at,
          entry: p.entry,
          exit: ev.price,
          adds: legs.length - 1,
          share,
          reason: ev.reason,
          pnlPct: Number(pnl.toFixed(4)),
          feePct: Number(feePct.toFixed(4)),
          slipPct: Number(slipPct.toFixed(4)),
          fundingPct: Number(fund.toFixed(4)),
          netPct: Number(netPct.toFixed(4)),
          roiPct: Number(counterRoiPct({ side: p.side, entry: p.entry, leverage: cfg.leverage }, ev.price).toFixed(2)),
          hours: Number(((ev.at - p.filledAt) / HOUR).toFixed(2)),
        });
        net += netPct;
        position = null;
      }
    }
    position = r.position;
    pending = r.pending;
    trackedTo = r.trackedTo ?? trackedTo;

    if (position) {
      // Поки позиція відкрита, нових входів немає: лишаються тільки добори.
      pending = pending.filter((o) => o.kind === "add");
      const price = r.last.get(position.symbol)?.price ?? null;
      if (price !== null && !pending.length && needsAdd(position, price, t, cfg)) {
        const f = features.find((x) => x.symbol === position!.symbol);
        const level = f ? counterLevel(f, position.side, cfg) : null;
        if (level) pending = [{ id: nextId++, symbol: position.symbol, side: position.side, kind: "add", entry: level.entry, placedAt: t, expiresAt: null, rank: 1 }];
      }
    } else {
      const plan = planCounterCycle(features, cfg);
      pending = plan.orders.map((o) => ({ id: nextId++, symbol: o.symbol, side: o.side, kind: "entry" as const, entry: o.entry, placedAt: t, expiresAt: t + ORDER_TTL_MS, rank: o.rank }));
      placed += pending.length;
      trackedTo = t;
    }
    points.push({ t, net, open: position !== null });
  }
  return { trades, hours: points, placed, filled, adds };
}

// ── Звіт ───────────────────────────────────────────────────────────────────

export interface CounterSummary {
  trades: number;
  wins: number;
  winRate: number | null;
  totalPct: number;
  aprPct: number;
  /** Середній тиждень, % капіталу, і 95% ДІ (бутстреп). */
  weekPct: number | null;
  weekCi: [number, number] | null;
  maxDrawdownPct: number;
  worstWeekPct: number | null;
  /** Частка годин з відкритою позицією. */
  utilization: number;
  avgNetPct: number | null;
  avgHoldHours: number | null;
  byReason: Record<"target" | "stop" | "timeout" | "liquidation", { count: number; netPct: number }>;
  addRate: number | null;
  feePct: number;
  fundingPct: number;
  days: number;
}

const r2 = (v: number) => Number(v.toFixed(2));

export function counterSummary(result: CounterResult, from: number, to: number): CounterSummary {
  const { trades, hours } = result;
  const days = Math.max(1, (to - from) / (24 * HOUR));
  const weeks: number[] = [];
  for (let i = 0; i < hours.length; i += 168) weeks.push(hours.slice(i, i + 168).reduce((s, h) => s + h.net, 0));
  const total = trades.reduce((s, x) => s + x.netPct, 0);
  const closed = trades.length;
  const reason = (k: "target" | "stop" | "timeout" | "liquidation") => {
    const mine = trades.filter((x) => x.reason === k);
    return { count: mine.length, netPct: r2(mine.reduce((s, x) => s + x.netPct, 0)) };
  };
  return {
    trades: closed,
    wins: trades.filter((x) => x.netPct > 0).length,
    winRate: closed ? Number((trades.filter((x) => x.netPct > 0).length / closed).toFixed(3)) : null,
    totalPct: r2(total),
    aprPct: r2((total / days) * 365),
    weekPct: weeks.length ? Number((weeks.reduce((s, x) => s + x, 0) / weeks.length).toFixed(3)) : null,
    weekCi: bootstrapMeanCi(weeks),
    maxDrawdownPct: maxDrawdown(trades.map((x) => x.netPct)),
    worstWeekPct: weeks.length ? r2(Math.min(...weeks)) : null,
    utilization: hours.length ? Number((hours.filter((h) => h.open).length / hours.length).toFixed(3)) : 0,
    avgNetPct: closed ? Number((total / closed).toFixed(4)) : null,
    avgHoldHours: closed ? r2(trades.reduce((s, x) => s + x.hours, 0) / closed) : null,
    byReason: { target: reason("target"), stop: reason("stop"), timeout: reason("timeout"), liquidation: reason("liquidation") },
    addRate: closed ? Number((trades.filter((x) => x.adds > 0).length / closed).toFixed(3)) : null,
    feePct: r2(trades.reduce((s, x) => s + x.feePct + x.slipPct, 0)),
    fundingPct: r2(trades.reduce((s, x) => s + x.fundingPct, 0)),
    days: Math.round(days),
  };
}

const sign = (v: number, d = 2) => `${v > 0 ? "+" : ""}${v.toFixed(d)}%`;

export function formatCounterLine(name: string, s: CounterSummary): string {
  const ci = s.weekCi ? ` [${s.weekCi[0]} … ${s.weekCi[1]}]` : "";
  return (
    `  ${name.padEnd(26)} ${sign(s.aprPct, 1)} річних · разом ${sign(s.totalPct, 1)} · тиждень ${s.weekPct ?? "—"}%${ci} · просадка ${s.maxDrawdownPct}% · ` +
    `угод ${s.trades} (у плюсі ${s.winRate === null ? "—" : Math.round(s.winRate * 100) + "%"}, ${s.avgHoldHours ?? "—"} год, доборів ${s.addRate === null ? "—" : Math.round(s.addRate * 100) + "%"}) · ` +
    `зайнято ${Math.round(s.utilization * 100)}% · стопів ${s.byReason.stop.count} · ліквідацій ${s.byReason.liquidation.count} (${sign(s.byReason.liquidation.netPct, 1)})`
  );
}

function group(trades: CounterTrade[], key: (t: CounterTrade) => string): Record<string, { trades: number; winRate: number; netPct: number; liquidations: number }> {
  const out = new Map<string, CounterTrade[]>();
  for (const t of trades) out.set(key(t), [...(out.get(key(t)) ?? []), t]);
  return Object.fromEntries(
    [...out.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [
        k,
        {
          trades: v.length,
          winRate: Number((v.filter((x) => x.netPct > 0).length / v.length).toFixed(2)),
          netPct: r2(v.reduce((s, x) => s + x.netPct, 0)),
          liquidations: v.filter((x) => x.reason === "liquidation").length,
        },
      ]),
  );
}

export function counterReport(result: CounterResult, from: number, to: number) {
  return {
    overall: { ...counterSummary(result, from, to), placed: result.placed, filled: result.filled, fillRate: result.placed ? Number((result.filled / result.placed).toFixed(3)) : null, adds: result.adds },
    bySide: group(result.trades, (t) => t.side),
    byReason: group(result.trades, (t) => t.reason),
    bySymbol: group(result.trades, (t) => t.symbol),
    byYear: group(result.trades, (t) => new Date(t.openedAt).toISOString().slice(0, 4)),
    byMonth: group(result.trades, (t) => new Date(t.openedAt).toISOString().slice(0, 7)),
  };
}

export function formatCounterReport(
  r: ReturnType<typeof counterReport>,
  meta: { name: string; from: string; to: string; symbols: number; cfg: CounterConfig & Partial<DualExtras>; extra?: string },
): string {
  const o = r.overall;
  const rows = (title: string, g: Record<string, { trades: number; winRate: number; netPct: number; liquidations: number }>) => [
    "",
    title,
    ...Object.entries(g).map(([k, v]) => `  ${k.padEnd(12)} угод ${String(v.trades).padStart(4)} · у плюсі ${Math.round(v.winRate * 100)}% · разом ${sign(v.netPct, 1)} · ліквідацій ${v.liquidations}`),
  ];
  return [
    `${meta.name}: ${meta.from} — ${meta.to}, ${meta.symbols} монет${meta.extra ? ` · ${meta.extra}` : ""}`,
    `Налаштування: боки ${meta.cfg.sides}${meta.cfg.regime && meta.cfg.regime !== "off" ? ` · сито ${meta.cfg.regime}/${meta.cfg.neutral ?? "both"}` : ""}` +
      `${meta.cfg.hardHoldHours ? ` · жорсткий вихід ${meta.cfg.hardHoldHours} год` : ""} · ${meta.cfg.parts} частини × плече ${meta.cfg.leverage} · тейк ${meta.cfg.takePct}% · ` +
      `добір на −${meta.cfg.addLossPct}% (до ${meta.cfg.maxAdds}) з тейком ${meta.cfg.addTakePct}% · ` +
      `закриття в плюсі через ${meta.cfg.maxHoldHours} год · лімітка ${meta.cfg.minEntryAtr}–${meta.cfg.maxEntryAtr} ATR, тренд ×${meta.cfg.trendFactor} · профіль ${meta.cfg.profileHours}h/${meta.cfg.bins}`,
    "",
    `Разом: ${sign(o.aprPct, 1)} річних, ${sign(o.totalPct, 1)} за ${o.days} днів · просадка ${o.maxDrawdownPct}% · зайнято ${Math.round(o.utilization * 100)}% годин`,
    `Угоди: ${o.trades} закритих з ${o.placed} ліміток (виконалось ${o.fillRate === null ? "—" : Math.round(o.fillRate * 100) + "%"}) · у плюсі ${o.winRate === null ? "—" : Math.round(o.winRate * 100) + "%"} · ` +
      `середня ${o.avgNetPct === null ? "—" : sign(o.avgNetPct, 3)} капіталу · тримав ${o.avgHoldHours} год · доборів ${o.adds}`,
    `Виходи: тейк ${o.byReason.target.count} (${sign(o.byReason.target.netPct, 1)}) · стоп ${o.byReason.stop.count} (${sign(o.byReason.stop.netPct, 1)}) · ` +
      `за часом ${o.byReason.timeout.count} (${sign(o.byReason.timeout.netPct, 1)}) · ліквідацій ${o.byReason.liquidation.count} (${sign(o.byReason.liquidation.netPct, 1)})`,
    `Витрати: комісії й проковзування −${o.feePct}% · фандинг ${sign(o.fundingPct, 2)} · тиждень ${o.weekPct ?? "—"}%${o.weekCi ? ` [${o.weekCi[0]} … ${o.weekCi[1]}]` : ""} · найгірший ${o.worstWeekPct ?? "—"}%`,
    ...rows("Напрямок:", r.bySide),
    ...rows("Роки:", r.byYear),
    ...rows("Монети:", r.bySymbol),
  ].join("\n");
}

export function counterTradesCsv(trades: CounterTrade[]): string {
  const iso = (t: number) => new Date(t).toISOString();
  return (
    [
      "symbol,side,opened,closed,hours,entry,exit,adds,share,reason,roi_pct,pnl_pct,fee_pct,slip_pct,funding_pct,net_pct",
      ...trades.map((t) =>
        [t.symbol, t.side, iso(t.openedAt), iso(t.closedAt), t.hours, t.entry, t.exit, t.adds, t.share, t.reason, t.roiPct, t.pnlPct, t.feePct, t.slipPct, t.fundingPct, t.netPct].join(","),
      ),
    ].join("\n") + "\n"
  );
}
