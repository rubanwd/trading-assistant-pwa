import type { ChannelConfig } from "../shared/bots";
import type { Fees, Side } from "../shared/risk";
import { advanceChannel, channelFeeR, channelFunding, channelR, channelSignal, channelStop, openTrack, stopReached, type ChannelExit, type FundingEvent } from "../worker/bots/channel";
import type { Candle } from "../worker/market/types";
import type { ChannelBtTrade } from "./channel";

/**
 * Портфельний бектест Channel 20/10: ті самі правила й ті самі чисті функції, що в рушії, але на кількох монетах.
 * Одна позиція на монету (як у боті), плюс портфельна стеля одночасних позицій.
 *
 * Рахується у два кроки, бо так результат не залежить від порядку перебору:
 *   1) для кожної монети — усі можливі входи (сигнал + наслідок, якби в нього зайшли). Наслідок від портфеля не залежить:
 *      вхід за Open наступної доби, стоп і супровід рахує `advanceChannel`.
 *   2) портфель іде по входах у часі й бере лише ті, де вільна і монета, і місце.
 */

const DAY = 86_400_000;

export interface CoinSeries {
  symbol: string;
  daily: Candle[];
  /** Дрібніші свічки для перевірки стопа; порожньо — стоп перевіряється денними. */
  hourly: Candle[];
  funding: FundingEvent[];
}

export interface MultiBacktestConfig {
  cfg: Pick<ChannelConfig, "entryDays" | "exitDays">;
  fees: Fees;
  slippagePct: number;
  /** Скільки позицій портфель тримає одночасно. */
  maxPositions: number;
  /** Які пробої брати. Бік відсіюється до портфеля: відкинутий сигнал місця не займає. */
  sides?: "both" | "long" | "short";
  /**
   * Сито настрою ринку: бік пробою має збігатися з настроєм ведучої монети (BTC вище/нижче своєї SMA).
   * null — сита немає. Повертає "bull" | "bear" на початок доби рішення.
   */
  regime?: ((day: number) => "bull" | "bear" | null) | null;
  /** Скільки позицій дозволено на одну монету (1 — як у боті: нова лише після виходу з попередньої). */
  perCoin?: number;
}

export interface Candidate extends ChannelBtTrade {
  symbol: string;
  /** Момент, коли сигнал оцінюється (закриття доби t). */
  decidedAt: number;
  /** Коли позиція звільнить монету й місце. Infinity — не закрилась до кінця даних. */
  releaseAt: number;
}

export type SkipReason = "coin_busy" | "no_slot";

export interface MultiStats {
  signals: number;
  entered: number;
  coinBusy: number;
  noSlot: number;
  beyondStop: number;
  periodEnd: number;
  /** Найбільша кількість одночасно відкритих позицій. */
  peakPositions: number;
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

/** Усі можливі входи однієї монети за період: по сигналу на кожне придатне закриття доби, без огляду на зайнятість. */
export function coinCandidates(s: CoinSeries, from: number, to: number, bt: MultiBacktestConfig): { candidates: Candidate[]; beyondStop: number; periodEnd: number; signals: number } {
  const { entryDays, exitDays } = bt.cfg;
  const { daily, hourly, funding } = s;
  const slip = bt.slippagePct / 100;
  const end = Math.max(hourly.length ? hourly[hourly.length - 1]!.closeTime + 1 : 0, daily.length ? daily[daily.length - 1]!.closeTime + 1 : 0);
  const hourOpen = new Map(hourly.map((c) => [c.openTime, c.open]));
  const priceAt = (at: number) => hourOpen.get(at) ?? daily[firstIndex(daily, (c) => c.closeTime >= at)]?.open ?? 0;
  const candidates: Candidate[] = [];
  let beyondStop = 0;
  let periodEnd = 0;
  let signals = 0;
  for (let i = Math.max(entryDays, firstIndex(daily, (c) => c.openTime >= from)); i < daily.length && daily[i]!.openTime < to; i++) {
    const t = daily[i]!;
    const sig = channelSignal(daily.slice(i - entryDays, i + 1), entryDays);
    if (!sig?.side) continue;
    if (bt.sides && bt.sides !== "both" && sig.side !== bt.sides) continue;
    if (bt.regime) {
      const mood = bt.regime(t.openTime);
      if (mood === null || (sig.side === "long") !== (mood === "bull")) continue;
    }
    signals++;
    const next = daily[i + 1];
    if (!next || next.openTime !== t.openTime + DAY || next.openTime >= to) {
      periodEnd++;
      continue;
    }
    const side = sig.side;
    const stop = channelStop(daily.slice(Math.max(0, i + 1 - exitDays), i + 1), side, exitDays);
    if (stop === null || stopReached(side, stop, next.open)) {
      beyondStop++;
      continue;
    }
    const entry = next.open * (side === "long" ? 1 + slip : 1 - slip);
    const track = openTrack(side, entry, stop, next.openTime, t.openTime);
    const adv = advanceChannel(track, daily, hourly, end, exitDays);
    const c: Candidate = {
      symbol: s.symbol, decidedAt: t.closeTime, releaseAt: adv.exit ? adv.exit.to : Infinity,
      side, signalDay: t.openTime, close: sig.close, upper: sig.upper, lower: sig.lower, filledAt: next.openTime, entry,
      initialStop: stop, stop: adv.track.stop, exit: adv.exit, exitPrice: null, resultR: null, feeR: null, fundingR: null,
      fundingAmbiguous: 0, netR: null, openR: null,
    };
    if (adv.exit) {
      const exitPrice = adv.exit.price * (side === "long" ? 1 - slip : 1 + slip);
      const f = channelFunding(adv.track, funding, next.openTime, adv.exit, end, priceAt);
      c.exitPrice = exitPrice;
      c.resultR = channelR(adv.track, exitPrice);
      c.feeR = channelFeeR(adv.track, exitPrice, bt.fees);
      c.fundingR = f.r;
      c.fundingAmbiguous = f.ambiguous;
      c.netR = Number((c.resultR - c.feeR + f.r).toFixed(4));
    } else {
      const last = hourly.length ? hourly[hourly.length - 1]!.close : daily[daily.length - 1]!.close;
      c.openR = channelR(adv.track, last);
    }
    candidates.push(c);
  }
  return { candidates, beyondStop, periodEnd, signals };
}

export interface MultiResult {
  trades: Candidate[];
  skipped: { candidate: Candidate; reason: SkipReason }[];
  stats: MultiStats;
}

/**
 * Портфель: входи в часі, монета зайнята власною позицією, місць `maxPositions`.
 * Якщо в один день сигналів більше, ніж місць, беруться перші за алфавітом — порядок задає перебір списку, не сила пробою.
 */
export function runPortfolio(series: CoinSeries[], from: number, to: number, bt: MultiBacktestConfig): MultiResult {
  const all: Candidate[] = [];
  const stats: MultiStats = { signals: 0, entered: 0, coinBusy: 0, noSlot: 0, beyondStop: 0, periodEnd: 0, peakPositions: 0 };
  for (const s of series) {
    const r = coinCandidates(s, from, to, bt);
    all.push(...r.candidates);
    stats.signals += r.signals;
    stats.beyondStop += r.beyondStop;
    stats.periodEnd += r.periodEnd;
  }
  all.sort((a, b) => a.filledAt - b.filledAt || a.symbol.localeCompare(b.symbol));
  const perCoin = Math.max(1, bt.perCoin ?? 1);
  const busy = new Map<string, number[]>();
  const open: number[] = [];
  const trades: Candidate[] = [];
  const skipped: MultiResult["skipped"] = [];
  for (const c of all) {
    // Звільнити місця позицій, що закрились до моменту рішення.
    for (let i = open.length - 1; i >= 0; i--) if (open[i]! < c.decidedAt) open.splice(i, 1);
    const b = busy.get(c.symbol) ?? [];
    const held = b.filter((r) => r >= c.decidedAt);
    busy.set(c.symbol, held);
    if (held.length >= perCoin) {
      stats.coinBusy++;
      skipped.push({ candidate: c, reason: "coin_busy" });
      continue;
    }
    if (open.length >= bt.maxPositions) {
      stats.noSlot++;
      skipped.push({ candidate: c, reason: "no_slot" });
      continue;
    }
    held.push(c.releaseAt);
    open.push(c.releaseAt);
    stats.peakPositions = Math.max(stats.peakPositions, open.length);
    stats.entered++;
    trades.push(c);
  }
  return { trades, skipped, stats };
}

/** Настрій ринку за ведучою монетою: закриття попередньої доби проти SMA за `days` діб. */
export function smaRegime(leader: Candle[], days: number): (day: number) => "bull" | "bear" | null {
  const byDay = new Map<number, "bull" | "bear">();
  for (let i = days; i < leader.length; i++) {
    const sma = leader.slice(i - days, i).reduce((s, c) => s + c.close, 0) / days;
    byDay.set(leader[i]!.openTime, leader[i]!.close >= sma ? "bull" : "bear");
  }
  return (day) => byDay.get(day) ?? null;
}
