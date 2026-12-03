import type { ProfileConfig } from "../shared/bots";
import type { Fees } from "../shared/risk";
import { ORDER_TTL_MS, resolveTube, tubeFeeR, type TubeStatus } from "../worker/bots/tube";
import {
  PROFILE_H1_LIMIT,
  PROFILE_H4_LIMIT,
  planProfileCycle,
  profileFeatures,
  profileFillMode,
  type ProfileFeatures,
  type ProfileOrderPlan,
  type ProfileRankBy,
} from "../worker/bots/profile";
import type { Candle } from "../worker/market/types";
import { timeframeFeatures, type TimeframeFeatures } from "../worker/snapshot";
import { bootstrapMeanCi, maxDrawdown } from "./report";
import type { SymbolCandles } from "./simulate";

/**
 * Бектест бота Volume Profile: ті самі профіль обсягу, рівні, план ордерів і паперове виконання, що й у рушії.
 * Цикл щогодини о HH:04 (рушій стартує о :03): профіль і ознаки зі свічок 1h і 4h, що вже закрились; ордери живуть
 * годину; виконання за свічками 15m (спільний код resolveTube). Позиції й ліміт місць рахуються так само, як у рушії.
 */

const HOUR = 3_600_000;
const M15 = 15 * 60_000;
/** Зсув циклу від початку години: рушій запускається о :03 і ставить ордери за хвилину. */
export const CYCLE_DELAY_MS = 4 * 60_000;

export interface ProfileHour {
  /** Момент циклу, мс UTC. */
  t: number;
  features: ProfileFeatures[];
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
 * Ознаки всіх монет на кожен цикл. Залежать лише від вікна профілю, смуг і частки зони вартості, тож для сітки
 * параметрів рахуються один раз на кожну таку трійку. Монета без свіжої свічки 1h у цикл не йде.
 */
export function profileHours(
  symbols: SymbolCandles[],
  from: number,
  to: number,
  opts: Pick<ProfileConfig, "profileHours" | "bins" | "valueAreaPct">,
): ProfileHour[] {
  const state = symbols.map((s) => ({ s, i1: 0, i4: 0, k4: -1, f4: null as TimeframeFeatures | null }));
  const out: ProfileHour[] = [];
  for (let h = Math.ceil(from / HOUR) * HOUR; h <= to; h += HOUR) {
    const t = h + CYCLE_DELAY_MS;
    const features: ProfileFeatures[] = [];
    for (const st of state) {
      const h1 = st.s["1h"];
      const h4 = st.s["4h"];
      while (st.i1 < h1.length && h1[st.i1]!.closeTime < t) st.i1++;
      while (st.i4 < h4.length && h4[st.i4]!.closeTime < t) st.i4++;
      if (st.i1 === 0 || h1[st.i1 - 1]!.closeTime < t - 2 * HOUR) continue;
      if (st.i4 !== st.k4) {
        st.k4 = st.i4;
        st.f4 = st.i4 ? timeframeFeatures(h4.slice(Math.max(0, st.i4 - PROFILE_H4_LIMIT), st.i4)) : null;
      }
      const f = profileFeatures(st.s.symbol, h1.slice(Math.max(0, st.i1 - PROFILE_H1_LIMIT), st.i1), st.f4, opts);
      if (f) features.push(f);
    }
    out.push({ t, features });
  }
  return out;
}

export interface ProfileBacktestConfig {
  cfg: ProfileConfig;
  fees: Fees;
  /** Проковзування на ринкових виконаннях (стоп, за часом, вхід стоп-ордером у режимі break), % від ціни. */
  slippagePct: number;
  rankBy?: ProfileRankBy;
}

export interface ProfileBtOrder extends ProfileOrderPlan {
  createdAt: number;
  status: TubeStatus;
  filledAt: number | null;
  resolvedAt: number | null;
  exitPrice: number | null;
  resultR: number | null;
  feeR: number | null;
  slipR: number;
  /** Після комісій і проковзування; null, якщо ордер не виконався або позиція відкрита на кінець даних. */
  netR: number | null;
}

/** Симуляція бота по готових ознаках. m15 — свічки 15m кожної монети. */
export function simulateProfile(hours: ProfileHour[], m15: Map<string, Candle[]>, bt: ProfileBacktestConfig): ProfileBtOrder[] {
  const mode = profileFillMode(bt.cfg.entryMode);
  const orders: ProfileBtOrder[] = [];
  let active: ProfileBtOrder[] = [];
  const holdMs = bt.cfg.maxHoldHours * HOUR;
  const span = Math.ceil((ORDER_TTL_MS + holdMs) / M15) + 4;
  const cursors = new Map<string, number>();
  for (const { t, features } of hours) {
    // Позиції, що на момент циклу вже виконались і ще не закрились (рушій бачить лише свічки, що закрились до циклу).
    active = active.filter((o) => o.resolvedAt === null || o.resolvedAt >= t);
    const open = active.filter((o) => o.filledAt !== null && o.filledAt < t).map((o) => ({ symbol: o.symbol, side: o.side }));
    const plan = planProfileCycle(features, open, bt.cfg, { rankBy: bt.rankBy });
    for (const p of plan.orders) {
      const candles = m15.get(p.symbol) ?? [];
      let start = cursors.get(p.symbol) ?? 0;
      while (start < candles.length && candles[start]!.openTime < t) start++;
      cursors.set(p.symbol, start);
      const res = resolveTube(
        { side: p.side, entry: p.entry, stop: p.stop, target: p.target, placedAt: t, expiresAt: t + ORDER_TTL_MS, maxHoldMs: holdMs, mode },
        candles.slice(start, start + span),
        Number.POSITIVE_INFINITY,
      );
      const fee = tubeFeeR(p, res.status, res.exitPrice, bt.fees, mode);
      const risk = Math.abs(p.entry - p.stop);
      // Проковзування на ринкових виконаннях: стоп і закриття за часом, а в режимі break ще й вхід стоп-ордером.
      const takerExit = res.exitPrice !== null && res.status !== "target" ? res.exitPrice : 0;
      const takerEntry = mode === "breakout" && res.exitPrice !== null ? p.entry : 0;
      const slip = risk > 0 ? ((takerExit + takerEntry) * bt.slippagePct) / 100 / risk : 0;
      const o: ProfileBtOrder = {
        ...p,
        createdAt: t,
        ...res,
        feeR: fee,
        slipR: Number(slip.toFixed(3)),
        netR: res.resultR === null || fee === null ? null : Number((res.resultR - fee - slip).toFixed(3)),
      };
      orders.push(o);
      if (o.filledAt !== null) active.push(o);
    }
  }
  return orders;
}

// ── Звіт ───────────────────────────────────────────────────────────────────

export interface ProfileSummary {
  trades: number;
  wins: number;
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
  /** Середній тейк у R: у режимі fade він залежить від того, де POC. */
  avgTargetR: number | null;
}

const r3 = (v: number) => Number(v.toFixed(3));

export function profileSummary(orders: ProfileBtOrder[], ci = true): ProfileSummary {
  const closed = orders.filter((o) => o.netR !== null).sort((a, b) => a.resolvedAt! - b.resolvedAt!);
  const rs = closed.map((o) => o.netR!);
  const wins = rs.filter((r) => r > 0).length;
  const gain = rs.filter((r) => r > 0).reduce((s, r) => s + r, 0);
  const loss = -rs.filter((r) => r < 0).reduce((s, r) => s + r, 0);
  const total = rs.reduce((s, r) => s + r, 0);
  return {
    trades: rs.length,
    wins,
    winRate: rs.length ? r3(wins / rs.length) : null,
    avgR: rs.length ? r3(total / rs.length) : null,
    avgRCi: ci ? bootstrapMeanCi(rs) : null,
    totalR: Number(total.toFixed(2)),
    profitFactor: loss > 0 ? Number((gain / loss).toFixed(2)) : null,
    maxDrawdownR: maxDrawdown(rs),
    target: closed.filter((o) => o.status === "target").length,
    stop: closed.filter((o) => o.status === "stop").length,
    timeout: closed.filter((o) => o.status === "timeout").length,
    avgFeeR: closed.length ? r3(closed.reduce((s, o) => s + (o.feeR ?? 0), 0) / closed.length) : null,
    avgTargetR: closed.length ? r3(closed.reduce((s, o) => s + o.targetR, 0) / closed.length) : null,
  };
}

export interface ProfileReport {
  overall: ProfileSummary & { orders: number; filled: number; fillRate: number | null; tradesPerDay: number; stillOpen: number; medianHoldHours: number | null };
  bySide: Record<string, ProfileSummary>;
  byBias: Record<string, ProfileSummary>;
  /** Скільки R обіцяв тейк: чи варто брати ордери з далеким POC. */
  byTargetR: Record<string, ProfileSummary>;
  /** Наскільки вузька була зона вартості (баланс ринку). */
  byBalance: Record<string, ProfileSummary>;
  bySymbol: Record<string, ProfileSummary>;
  byYear: Record<string, ProfileSummary>;
  byMonth: Record<string, ProfileSummary>;
}

function groupBy(orders: ProfileBtOrder[], key: (o: ProfileBtOrder) => string): Record<string, ProfileSummary> {
  const groups = new Map<string, ProfileBtOrder[]>();
  for (const o of orders) {
    const k = key(o);
    groups.set(k, [...(groups.get(k) ?? []), o]);
  }
  return Object.fromEntries([...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, profileSummary(v)]));
}

const bucket = (v: number, edges: number[]) => {
  for (const e of edges) if (v < e) return `<${e}`;
  return `≥${edges[edges.length - 1]}`;
};

export function profileReport(orders: ProfileBtOrder[], from: number, to: number): ProfileReport {
  const filled = orders.filter((o) => o.filledAt !== null);
  const holds = filled
    .filter((o) => o.resolvedAt !== null)
    .map((o) => (o.resolvedAt! - o.filledAt!) / HOUR)
    .sort((a, b) => a - b);
  const days = Math.max(1, (to - from) / (24 * HOUR));
  return {
    overall: {
      ...profileSummary(filled),
      orders: orders.length,
      filled: filled.length,
      fillRate: orders.length ? r3(filled.length / orders.length) : null,
      tradesPerDay: Number((filled.length / days).toFixed(2)),
      stillOpen: filled.filter((o) => o.netR === null).length,
      medianHoldHours: holds.length ? Number(holds[Math.floor(holds.length / 2)]!.toFixed(1)) : null,
    },
    bySide: groupBy(filled, (o) => o.side),
    byBias: groupBy(filled, (o) => o.bias),
    byTargetR: groupBy(filled, (o) => bucket(o.targetR, [0.75, 1.25, 2])),
    byBalance: groupBy(filled, (o) => bucket(o.balance, [0.4, 0.55, 0.7])),
    bySymbol: groupBy(filled, (o) => o.symbol),
    byYear: groupBy(filled, (o) => new Date(o.createdAt).toISOString().slice(0, 4)),
    byMonth: groupBy(filled, (o) => new Date(o.createdAt).toISOString().slice(0, 7)),
  };
}

const fmtR = (v: number | null) => (v === null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(3)}R`);
const fmtPct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}%`);

export function profileLine(name: string, s: ProfileSummary): string {
  const ci = s.avgRCi ? ` [${s.avgRCi[0]} … ${s.avgRCi[1]}]` : "";
  return `  ${name.padEnd(12)} угод ${String(s.trades).padStart(6)} · у плюсі ${fmtPct(s.winRate).padStart(4)} · середнє ${fmtR(s.avgR)}${ci} · разом ${s.totalR.toFixed(1)}R · PF ${s.profitFactor ?? "—"} · просадка ${s.maxDrawdownR}R`;
}

export function formatProfileReport(rep: ProfileReport, meta: { name: string; from: string; to: string; symbols: number; cfg: ProfileConfig; extra?: string }): string {
  const o = rep.overall;
  const c = meta.cfg;
  return [
    `${meta.name} · бектест ${meta.from} — ${meta.to} · ${meta.symbols} монет`,
    `Параметри: ${c.entryMode === "fade" ? "лімітки на краях зони, тейк POC" : `стоп-ордери за краями, тейк ${c.targetR}R`} · профіль ${c.profileHours} год / ${c.bins} смуг / зона ${c.valueAreaPct}% · ${c.pickN} з ${c.topN} монет · стоп ${c.stopAtr} ATR (не ближче ${c.minStopPct}%) · край не далі ${c.maxEdgeAtr} ATR · тейк не менше ${c.minTargetR}R · баланс ≤ ${c.balanceMax} · до ${c.maxHoldHours} год · до ${c.maxPositions} позицій · лише в бік руху ${c.trendOnly ? "так" : "ні"} · без нейтрального ринку ${c.skipNeutral ? "так" : "ні"}${meta.extra ? ` · ${meta.extra}` : ""}`,
    "",
    `Ордерів ${o.orders} · виконалось ${o.filled} (${fmtPct(o.fillRate)}) · ${o.tradesPerDay} угоди на добу · медіана утримання ${o.medianHoldHours ?? "—"} год · відкрито на кінець ${o.stillOpen}`,
    `Тейк ${o.target} · стоп ${o.stop} · за часом ${o.timeout} · комісії ${fmtR(o.avgFeeR)} · середній тейк ${o.avgTargetR ?? "—"}R`,
    profileLine("Усі", o),
    "",
    "Напрямок:",
    ...Object.entries(rep.bySide).map(([k, s]) => profileLine(k, s)),
    "Ринок:",
    ...Object.entries(rep.byBias).map(([k, s]) => profileLine(k, s)),
    "Тейк, R:",
    ...Object.entries(rep.byTargetR).map(([k, s]) => profileLine(k, s)),
    "Зона / діапазон:",
    ...Object.entries(rep.byBalance).map(([k, s]) => profileLine(k, s)),
    "Роки:",
    ...Object.entries(rep.byYear).map(([k, s]) => profileLine(k, s)),
    "Монети:",
    ...Object.entries(rep.bySymbol)
      .sort(([, a], [, b]) => b.totalR - a.totalR)
      .map(([k, s]) => profileLine(k.replace(/USDT$/, ""), s)),
  ].join("\n");
}

export function profileTradesCsv(orders: ProfileBtOrder[]): string {
  const head = "created_at,symbol,side,bias,rank,price,atr,entry,stop,target,poc,vah,val,balance,offset_atr,target_r,status,filled_at,resolved_at,exit_price,result_r,fee_r,slip_r,net_r";
  const iso = (t: number | null) => (t === null ? "" : new Date(t).toISOString());
  const rows = orders
    .filter((o) => o.filledAt !== null)
    .map((o) =>
      [iso(o.createdAt), o.symbol, o.side, o.bias, o.rank, o.price, o.atr, o.entry, o.stop, o.target, o.poc, o.vah, o.val, o.balance, o.offsetAtr, o.targetR, o.status, iso(o.filledAt), iso(o.resolvedAt), o.exitPrice ?? "", o.resultR ?? "", o.feeR ?? "", o.slipR, o.netR ?? ""].join(","),
    );
  return [head, ...rows].join("\n") + "\n";
}
