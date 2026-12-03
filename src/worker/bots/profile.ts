import type { BotMode, ProfileConfig, ProfileEntryMode } from "../../shared/bots";
import type { Side } from "../../shared/risk";
import { atr, ema, last, rsi } from "../indicators";
import type { Candle } from "../market/types";
import { marketRegime, trend, type MarketRegime, type Trend } from "../regime";
import { round, type TimeframeFeatures } from "../snapshot";
import { MIN_GAP_ATR, withMove, type TubeBias } from "./tube";

/**
 * Бот Volume Profile: горизонтальний профіль обсягу. Чисті функції — їх викликають і рушій (паперова торгівля
 * щогодини), і бектест.
 *
 * Профіль обсягу повертає звичайну гістограму обсягу на 90°: діапазон цін вікна ділиться на смуги, і для кожної
 * рахується, скільки грошей наторгували саме на цьому рівні ціни. З нього код бере три рівні:
 *   POC (point of control) — смуга з найбільшим обсягом, «центр тяжіння» ринку;
 *   зона вартості VAH / VAL — межі смуг, у яких наторгували valueAreaPct % усього обсягу.
 * Ідея обох варіантів бота: межі зони вартості — це краї, де ринок уже торгувався мало, а POC — магніт.
 *   fade  — лімітки на краях зони вартості (лонг на VAL, шорт на VAH) з тейком на POC: ставка на оберт у балансі;
 *   break — стоп-ордери за краями (лонг на VAH, шорт на VAL) з тейком у R: ставка на вихід із балансу.
 * Виконання, стоп, тейк і закриття за часом рахує спільний із «трубою» код (resolveTube) за свічками 15m.
 */

/** Скільки закритих свічок 1h бере бот: вікно профілю (до 288) плюс запас на ATR і EMA20. */
export const PROFILE_H1_LIMIT = 300;
/** Свічки 4h для настрою ринку, як у решті ботів. */
export const PROFILE_H4_LIMIT = 498;

/** Профіль обсягу: скільки грошей наторгували на кожному рівні ціни у вікні свічок. */
export interface VolumeProfile {
  /** Межі вікна: найменший Low і найбільший High. */
  low: number;
  high: number;
  /** Висота смуги в ціні. */
  step: number;
  /** Обсяг у кожній смузі в грошах, від нижньої. */
  bins: number[];
  total: number;
  /** Смуга з найбільшим обсягом і її середина. */
  pocIndex: number;
  poc: number;
  /** Межі зони вартості: верх найвищої і низ найнижчої смуги зони. */
  vah: number;
  val: number;
  /** Частка обсягу, що потрапила в зону вартості (не менша за valueAreaPct / 100). */
  valueShare: number;
}

/**
 * Профіль обсягу вікна свічок. Обсяг свічки — у грошах (обсяг × типова ціна), щоб роки з різною ціною монети
 * важили порівнянно, і розкладається рівномірно по смугах, які накриває діапазон свічки: тікових даних немає,
 * а рівномірний розподіл — стандартне наближення. null, якщо свічок замало або ціна не рухалась.
 */
export function volumeProfile(candles: Candle[], binCount: number, valueAreaPct: number): VolumeProfile | null {
  if (candles.length < 2 || !(binCount >= 4)) return null;
  let low = Infinity;
  let high = -Infinity;
  for (const c of candles) {
    low = Math.min(low, c.low);
    high = Math.max(high, c.high);
  }
  if (!(low > 0) || !(high > low)) return null;
  const step = (high - low) / binCount;
  const bins = new Array<number>(binCount).fill(0);
  for (const c of candles) {
    const money = c.volume * ((c.high + c.low + c.close) / 3);
    if (!(money > 0)) continue;
    const from = Math.min(binCount - 1, Math.max(0, Math.floor((c.low - low) / step)));
    const to = Math.min(binCount - 1, Math.max(0, Math.floor((c.high - low) / step)));
    if (from === to) {
      bins[from]! += money;
      continue;
    }
    // Частка обсягу смуги — частка діапазону свічки, що на неї припала.
    const span = c.high - c.low;
    for (let i = from; i <= to; i++) {
      const lo = Math.max(c.low, low + i * step);
      const hi = Math.min(c.high, low + (i + 1) * step);
      if (hi > lo) bins[i]! += (money * (hi - lo)) / span;
    }
  }
  const total = bins.reduce((s, v) => s + v, 0);
  if (!(total > 0)) return null;
  let pocIndex = 0;
  for (let i = 1; i < binCount; i++) if (bins[i]! > bins[pocIndex]!) pocIndex = i;
  // Зона вартості: від смуги POC щоразу додається сусідня смуга з більшим обсягом, поки не набереться частка.
  const need = (total * Math.min(100, Math.max(1, valueAreaPct))) / 100;
  let lo = pocIndex;
  let hi = pocIndex;
  let sum = bins[pocIndex]!;
  while (sum < need && (lo > 0 || hi < binCount - 1)) {
    const up = hi < binCount - 1 ? bins[hi + 1]! : -1;
    const down = lo > 0 ? bins[lo - 1]! : -1;
    if (up >= down) sum += bins[++hi]!;
    else sum += bins[--lo]!;
  }
  return {
    low: round(low)!,
    high: round(high)!,
    step,
    bins,
    total,
    pocIndex,
    poc: round(low + (pocIndex + 0.5) * step)!,
    vah: round(low + (hi + 1) * step)!,
    val: round(low + lo * step)!,
    valueShare: Number((sum / total).toFixed(3)),
  };
}

/** Де ціна відносно зони вартості. */
export type ProfileZone = "above" | "inside" | "below";

/** Ознаки монети на момент циклу: ціна, волатильність і профіль обсягу з рівнями. */
export interface ProfileFeatures {
  symbol: string;
  /** Закриття останньої свічки 1h і час її закриття, мс UTC. */
  price: number;
  closedAt: number;
  atr: number;
  atrPct: number;
  ema20: number;
  rsi: number | null;
  profile: VolumeProfile;
  zone: ProfileZone;
  /** Ширина зони вартості в ATR: наскільки далеко краї один від одного. */
  vaWidthAtr: number;
  /**
   * Частка діапазону профілю, яку займає зона вартості. Менша — обсяг зібрався у вузькому піку (ринок у балансі),
   * більша — розмазаний по всьому діапазону (тренд без одного центру).
   */
  balance: number;
  /** Відстань ціни до найближчого краю зони вартості, ATR. */
  edgeAtr: number;
  /** Відстань ціни до POC, ATR (зі знаком: додатна — ціна вище POC). */
  pocAtr: number;
  /** Тренд 4h і чи ціна вище EMA200 4h: з них складається настрій ринку. */
  trend4h: Trend | null;
  above200: boolean | null;
}

/** Ознаки однієї монети. h4 — ознаки 4h (timeframeFeatures). null, якщо свічок замало. */
export function profileFeatures(
  symbol: string,
  h1: Candle[],
  h4: TimeframeFeatures | null,
  opts: Pick<ProfileConfig, "profileHours" | "bins" | "valueAreaPct">,
): ProfileFeatures | null {
  const lastCandle = h1[h1.length - 1];
  if (!lastCandle || h1.length < 30 || !(lastCandle.close > 0)) return null;
  const window = h1.slice(-opts.profileHours);
  // Вікно має бути майже повним: профіль за кількома свічками нічого не каже.
  if (window.length < Math.min(opts.profileHours, 48)) return null;
  const profile = volumeProfile(window, opts.bins, opts.valueAreaPct);
  const closes = h1.map((c) => c.close);
  const a = last(atr(h1, 14));
  const center = last(ema(closes, 20));
  if (!profile || a === null || a <= 0 || center === null) return null;
  const price = lastCandle.close;
  const zone: ProfileZone = price > profile.vah ? "above" : price < profile.val ? "below" : "inside";
  const range = profile.high - profile.low;
  return {
    symbol,
    price,
    closedAt: lastCandle.closeTime,
    atr: round(a)!,
    atrPct: round((a / price) * 100)!,
    ema20: round(center)!,
    rsi: round(last(rsi(closes, 14))),
    profile,
    zone,
    vaWidthAtr: Number(((profile.vah - profile.val) / a).toFixed(2)),
    balance: Number((range > 0 ? (profile.vah - profile.val) / range : 1).toFixed(3)),
    edgeAtr: Number((Math.min(Math.abs(price - profile.vah), Math.abs(price - profile.val)) / a).toFixed(2)),
    pocAtr: Number(((price - profile.poc) / a).toFixed(2)),
    trend4h: h4 ? trend(h4) : null,
    above200: h4 && h4.ema200 !== null ? h4.close > h4.ema200 : null,
  };
}

/** Настрій ринку: як у решті ботів — тренд орієнтира 4h і частка монет вище EMA200 4h. */
export function profileMarket(features: ProfileFeatures[], leader = "BTCUSDT"): { market: MarketRegime; bias: TubeBias } {
  const lead = features.find((f) => f.symbol === leader);
  const market = marketRegime(lead?.trend4h ?? null, features.map((f) => f.above200));
  return { market, bias: market.mood === "risk_on" ? "bull" : market.mood === "risk_off" ? "bear" : "neutral" };
}

/** За чим вибирати монети години: edge — ціна найближче до краю зони вартості; balance — найвужча зона; move — найбільший ATR%. */
export type ProfileRankBy = "edge" | "balance" | "move";

export function rankProfile(features: ProfileFeatures[], by: ProfileRankBy = "edge"): ProfileFeatures[] {
  const key = (f: ProfileFeatures) => (by === "balance" ? f.balance : by === "move" ? -f.atrPct : f.edgeAtr);
  return [...features].sort((a, b) => key(a) - key(b) || a.edgeAtr - b.edgeAtr);
}

export interface ProfileOrderPlan {
  symbol: string;
  side: Side;
  /** Ціна й ATR у момент циклу. */
  price: number;
  atr: number;
  entry: number;
  stop: number;
  target: number;
  /** Рівні профілю на момент постановки. */
  poc: number;
  vah: number;
  val: number;
  balance: number;
  /** Відстань ордера від ціни, ATR, і скільки R дає тейк. */
  offsetAtr: number;
  targetR: number;
  bias: TubeBias;
  rank: number;
}

/**
 * Ордери в лонг і шорт для однієї монети.
 * fade: лімітка лонга на VAL під ціною, шорта на VAH над нею, тейк — POC (обидва рівні мають бути з правильного
 *   боку від ціни, тобто ціна в зоні вартості); скільки це R, залежить від того, де POC.
 * break: стоп-ордер лонга на VAH над ціною, шорта на VAL під нею, тейк — targetR R.
 * Ордер, у якого вхід, стоп, тейк чи відстань непридатні, не ставиться: причина — у reasons.
 */
export function profileOrders(f: ProfileFeatures, bias: TubeBias, cfg: ProfileConfig, rank = 1): { orders: ProfileOrderPlan[]; skipped: { side: Side; reason: ProfileSkip }[] } {
  const orders: ProfileOrderPlan[] = [];
  const skipped: { side: Side; reason: ProfileSkip }[] = [];
  const gap = MIN_GAP_ATR * f.atr;
  for (const side of ["long", "short"] as const) {
    const dir = side === "long" ? 1 : -1;
    // fade купує на нижньому краї, break купує на верхньому.
    const entry = cfg.entryMode === "fade" ? (side === "long" ? f.profile.val : f.profile.vah) : side === "long" ? f.profile.vah : f.profile.val;
    // Лімітка лонга мусить бути під ціною, стоп-ордер лонга — над нею, і не впритул до ціни.
    const below = cfg.entryMode === "fade" ? side === "long" : side === "short";
    if (below ? entry > f.price - gap : entry < f.price + gap) {
      skipped.push({ side, reason: "side" });
      continue;
    }
    const risk = Math.max(cfg.stopAtr * f.atr, (entry * cfg.minStopPct) / 100);
    const stop = entry - dir * risk;
    const target = cfg.entryMode === "fade" ? f.profile.poc : entry + dir * cfg.targetR * risk;
    const targetR = Number((((target - entry) / risk) * dir).toFixed(2));
    if (!(entry > 0) || !(stop > 0) || !(target > 0)) {
      skipped.push({ side, reason: "price" });
      continue;
    }
    if (Math.abs(f.price - entry) > cfg.maxEdgeAtr * f.atr) {
      skipped.push({ side, reason: "far" });
      continue;
    }
    if (targetR < cfg.minTargetR) {
      skipped.push({ side, reason: "target" });
      continue;
    }
    orders.push({
      symbol: f.symbol,
      side,
      price: f.price,
      atr: f.atr,
      entry: round(entry)!,
      stop: round(stop)!,
      target: round(target)!,
      poc: f.profile.poc,
      vah: f.profile.vah,
      val: f.profile.val,
      balance: f.balance,
      offsetAtr: Number((Math.abs(f.price - entry) / f.atr).toFixed(2)),
      targetR,
      bias,
      rank,
    });
  }
  return { orders, skipped };
}

/**
 * Чому ордер не поставлено. side — рівень не з того боку від ціни або впритул до неї (ціна вже вийшла із зони
 * вартості, і ордер виконався б одразу, як ринковий);
 * price — непридатні ціни; far — рівень задалеко, за годину до нього не дійти; target — тейк дає менше ніж minTargetR;
 * imbalance — зона вартості завширшки більш як balanceMax діапазону (ринок не в балансі); trend — ордер проти руху монети;
 * position — по цій монеті й напрямку вже відкрита позиція; slots — ліміт позицій.
 */
export type ProfileSkip = "side" | "price" | "far" | "target" | "imbalance" | "trend" | "position" | "slots";

export interface ProfileCyclePlan {
  market: MarketRegime;
  bias: TubeBias;
  /** Усі монети в порядку вибору. */
  ranked: ProfileFeatures[];
  /** Монети, взяті в цю годину. */
  chosen: string[];
  orders: ProfileOrderPlan[];
  skipped: { symbol: string; side: Side; reason: ProfileSkip }[];
  /** neutral — ринок без напрямку, а фільтр не дозволяє ставити ордери. */
  idle: "neutral" | null;
}

/**
 * План години: настрій ринку, порядок монет, pickN монет і ордери для них.
 * open — відкриті позиції бота: по монеті й напрямку з позицією новий ордер не ставиться, а кожен новий ордер
 * займає місце в ліміті позицій, ніби вже виконався (як у решті ботів).
 */
export function planProfileCycle(
  features: ProfileFeatures[],
  open: { symbol: string; side: Side }[],
  cfg: ProfileConfig,
  opts: { leader?: string; rankBy?: ProfileRankBy } = {},
): ProfileCyclePlan {
  const { market, bias } = profileMarket(features, opts.leader);
  const skipped: ProfileCyclePlan["skipped"] = [];
  // Ринок не в балансі: профіль розмазаний, краю зони вартості немає сенсу довіряти.
  const balanced = features.filter((f) => {
    if (cfg.balanceMax > 0 && f.balance > cfg.balanceMax) {
      skipped.push({ symbol: f.symbol, side: "long", reason: "imbalance" });
      return false;
    }
    return true;
  });
  const ranked = rankProfile(balanced, opts.rankBy);
  const idle = cfg.skipNeutral && bias === "neutral" ? "neutral" : null;
  const chosen = idle ? [] : ranked.slice(0, cfg.pickN);
  const busy = new Set(open.map((o) => `${o.symbol}:${o.side}`));
  let slots = cfg.maxPositions - open.length;
  const orders: ProfileOrderPlan[] = [];
  chosen.forEach((f, i) => {
    const plan = profileOrders(f, bias, cfg, i + 1);
    for (const s of plan.skipped) skipped.push({ symbol: f.symbol, side: s.side, reason: s.reason });
    for (const o of plan.orders) {
      if (cfg.trendOnly && !withMove(f, o.side)) skipped.push({ symbol: o.symbol, side: o.side, reason: "trend" });
      else if (busy.has(`${o.symbol}:${o.side}`)) skipped.push({ symbol: o.symbol, side: o.side, reason: "position" });
      else if (slots <= 0) skipped.push({ symbol: o.symbol, side: o.side, reason: "slots" });
      else {
        orders.push(o);
        slots--;
      }
    }
  });
  return { market, bias, ranked, chosen: chosen.map((f) => f.symbol), orders, skipped, idle };
}

/** Режим виконання для спільного коду «труби»: лімітки на краях — fade, стоп-ордери за краями — breakout. */
export const profileFillMode = (mode: ProfileEntryMode): BotMode => (mode === "fade" ? "fade" : "breakout");
