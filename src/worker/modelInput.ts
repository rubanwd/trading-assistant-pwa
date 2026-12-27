import type { Snapshot, SnapshotLevels, TimeframeFeatures } from "./snapshot";

/**
 * Що саме бачить модель: лише пораховані кодом ознаки, ні сирих свічок, ні заголовків новин.
 * Цим входом користуються аналітик сигналу (`signals/review.ts`) та ідея скану (`pick.ts`).
 */

/** Стиснуті ознаки таймфрейму: положення ціни відносно EMA у відсотках. */
function tf(f: TimeframeFeatures) {
  const dist = (ema: number | null) => (ema === null ? null : Number((((f.close - ema) / ema) * 100).toFixed(2)));
  return {
    change_pct: f.changePct,
    vs_ema20_pct: dist(f.ema20),
    vs_ema50_pct: dist(f.ema50),
    vs_ema200_pct: dist(f.ema200),
    rsi14: f.rsi14,
    atr_pct: f.atrPct,
  };
}

const prices = (l: SnapshotLevels) => ({
  support: l.support.map((x) => ({ price: x.price, touches: x.touches })),
  resistance: l.resistance.map((x) => ({ price: x.price, touches: x.touches })),
});

/** Стиснутий знімок монети для моделі: ознаки трьох таймфреймів, рівні, фандинг, відкритий інтерес. */
export function compactSymbol(s: Snapshot) {
  return {
    symbol: s.symbol,
    price: s.price,
    trend_4h: s.regime.trend,
    trend_1d: s.regime.higherTrend,
    volatility_1h: s.regime.volatility,
    "1h": tf(s.tf["1h"]),
    "4h": tf(s.tf["4h"]),
    "1d": tf(s.tf["1d"]),
    levels_1h: prices(s.levels["1h"]),
    levels_4h: prices(s.levels["4h"]),
    funding_rate_pct: s.funding ? Number((s.funding.rate * 100).toFixed(4)) : null,
    open_interest_change_24h_pct: s.openInterest?.change24hPct ?? null,
  };
}

/** Поля новини від сортувальника: до моделі йдуть лише вони, а не сам заголовок. */
export interface NewsField {
  category: string;
  impact: string;
  sentiment: string;
  symbols: string[];
  relevance: number;
  age_hours: number;
}
