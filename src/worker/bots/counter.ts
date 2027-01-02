import type { CounterConfig, DualExtras } from "../../shared/bots";
import type { Fees, Side } from "../../shared/risk";
import type { Candle } from "../market/types";
import { round, type TimeframeFeatures } from "../snapshot";
import { volumeProfile, type VolumeProfile } from "./profile";
import { turnoverM } from "./spike";
import { tubeFeatures, tubeMarket, type TubeBias, type TubeFeatures } from "./tube";

/**
 * Бот Counter Trend. Чисті функції: їх викликають і рушій (паперова торгівля щогодини), і бектест.
 *
 * Правила, які задав користувач:
 *   1. Капітал ділиться на parts (4) рівних частин; маржа однієї частини — 1/parts капіталу, обсяг — маржа × плече (5).
 *   2. Поки позиції немає, щогодини беруться pickN (4) найрухливіші монети з топ-topN (80 у Counter Trend,
 *      50 у решти родини) за капіталізацією,
 *      і кожна отримує одну лімітку ПРОТИ тренду: ціна вище EMA20 1h — лімітка в шорт над ціною, нижче — в лонг під нею.
 *      Ціна лімітки — рівень, на якому наторгували найбільше обсягу (смуга горизонтального профілю за 10 діб);
 *      якщо такої смуги в потрібній смузі відстаней немає — найближчий рівень підтримки чи опору (екстремум 1h);
 *      якщо немає й такого — відстань від сили тренду (чим далі ціна відійшла від EMA20, тим далі лімітка).
 *   3. Перша лімітка, що виконалась, скасовує решту: відкритою може бути лише одна позиція.
 *   4. До позиції одразу ставиться тейк-профіт на takePct (10%) від суми позиції й стоп-лос на stopPct
 *      (25%) від неї; stopPct = 0 повертає перші правила, де стопа не було.
 *   5. Якщо позиція прожила addAfterHours (1 год), тейк не спрацював, а збиток дійшов до addLossPct (20%) від суми
 *      позиції, бот добирає ще одну частину тією ж лімітною ціною далі проти тренду й переставляє тейк на
 *      addTakePct (1%) від суми збільшеної позиції — вихід у беззбиток або дрібний плюс.
 *   6. Позиція, що прожила maxHoldHours, у плюсі й не дійшла до тейка, закривається за ринком.
 *   7. Коли позиція закрита, бот знову сканує й ставить лімітки.
 *
 * Значення, змінені після бектесту (COUNTER_DEFAULTS пояснює, чому саме ці й чому це не підбір порога):
 * sides стартово «long» — бот купує падіння, але не продає ривки вгору, — і maxHoldHours 24 замість 4 годин.
 * Пізніше, на прохання користувача («він високо купляє»), змінено й відстань лімітки: minEntryAtr 1 → 3,
 * maxEntryAtr 4 → 8, trendFactor 0.5 → 1. Це єдина зміна правил ВХОДУ за весь час; розмір позиції й
 * геометрія виходу лишились як були.
 *
 * Ліквідацію код рахує так само, як біржа з ізольованою маржею: рух ціни на 1/плече мінус підтримуюча маржа
 * (при плечі 5 це 19.5% проти позиції). Стоп завжди ближчий до входу за неї (при плечі 5 і stopPct 25 це 5%
 * проти 19.5%), тож поки стоп увімкнений, ліквідації в паперовому обліку не буває: щоб дійти до її ціни,
 * ринок мусив пройти стоп. Перевірка ліквідації лишилась для stopPct = 0 — перших правил, де стопа не було.
 */

const HOUR = 3_600_000;
const M15 = 15 * 60_000;

/** Підтримуюча маржа, % від обсягу позиції: наближення до тарифів Bybit для великих монет. */
export const MAINT_MARGIN_PCT = 0.5;

/** Скільки закритих свічок 1h бере бот: вікно профілю (до 288) плюс запас на ATR, EMA20 і екстремуми. */
export const COUNTER_H1_LIMIT = 300;
/** Скільки свічок 1h з кожного боку робить екстремум рівнем підтримки чи опору. */
const PIVOT = 3;
/** Скільки найближчих рівнів з кожного боку бот тримає в ознаках. */
const PIVOTS_KEPT = 12;
/**
 * У скільки разів смуга профілю має бути більша за середню, щоб вважатись рівнем, де справді найбільше торгували.
 * Нижчі смуги — це просто ціни, крізь які ринок проходив; для них бот бере підтримку чи опір.
 */
const HVN_RATIO = 1.2;

/** Скільки останніх свічок 1h входить в обіг за добу. */
const TURNOVER_HOURS = 24;

/** Ознаки монети на момент циклу: усе, що є в ботів «труби», плюс профіль обсягу й рівні. */
export interface CounterFeatures extends TubeFeatures {
  /** Горизонтальний профіль обсягу за profileHours останніх свічок 1h; null — свічок замало. */
  profile: VolumeProfile | null;
  /** Локальні максимуми (опори) і мінімуми (підтримки) вікна, від найближчих до ціни. */
  highs: number[];
  lows: number[];
  /**
   * Обіг монети за останню добу, млн $ (та сама функція, що в бота стрибків). Потрібен лише ситу
   * ліквідності; у ботів з minTurnoverM = 0 він просто лежить в ознаках. Поле може бути відсутнє
   * у старих ознаках зі сховища рушія — там воно читається як null.
   */
  turnoverM: number | null;
}

/** Локальні екстремуми: свічка, вище (нижче) за PIVOT сусідів з кожного боку. */
function pivots(candles: Candle[], kind: "high" | "low"): number[] {
  const out: number[] = [];
  for (let i = PIVOT; i < candles.length - PIVOT; i++) {
    const v = kind === "high" ? candles[i]!.high : candles[i]!.low;
    let best = true;
    for (let j = i - PIVOT; j <= i + PIVOT && best; j++) {
      if (j === i) continue;
      const u = kind === "high" ? candles[j]!.high : candles[j]!.low;
      if (kind === "high" ? u > v : u < v) best = false;
    }
    if (best) out.push(round(v)!);
  }
  return out;
}

/** Профіль обсягу й рівні поверх уже порахованих ознак «труби»: щоб крок bot:data не рахував ATR і EMA двічі. */
export function counterFrom(base: TubeFeatures, h1: Candle[], cfg: Pick<CounterConfig, "profileHours" | "bins">): CounterFeatures {
  const window = h1.slice(-cfg.profileHours);
  const profile = window.length >= Math.min(cfg.profileHours, 48) ? volumeProfile(window, cfg.bins, 70) : null;
  const near = (xs: number[]) => xs.sort((a, b) => Math.abs(a - base.price) - Math.abs(b - base.price)).slice(0, PIVOTS_KEPT);
  const turnover = h1.length >= TURNOVER_HOURS ? Number(turnoverM(h1, h1.length - 1, TURNOVER_HOURS).toFixed(2)) : null;
  return { ...base, profile, highs: near(pivots(window, "high")), lows: near(pivots(window, "low")), turnoverM: turnover };
}

/** Ознаки однієї монети. h4 — ознаки 4h (timeframeFeatures), як у решті ботів. null, якщо свічок замало. */
export function counterFeatures(
  symbol: string,
  h1: Candle[],
  h4: TimeframeFeatures | null,
  cfg: Pick<CounterConfig, "profileHours" | "bins">,
): CounterFeatures | null {
  const base = tubeFeatures(symbol, h1, h4);
  return base ? counterFrom(base, h1, cfg) : null;
}

/** Монети від найрухливішої: той самий бал руху (ATR% × √активності обсягу), що в ботів «труби». */
export function rankCounter(features: CounterFeatures[]): CounterFeatures[] {
  return [...features].sort((a, b) => b.score - a.score || b.atrPct - a.atrPct);
}

/** Куди бот входить: проти руху монети. Ціна вище EMA20 1h — шорт, нижче — лонг. */
export const counterSide = (f: Pick<CounterFeatures, "price" | "ema20">): Side => (f.price >= f.ema20 ? "short" : "long");

/** Звідки взято ціну лімітки: profile — смуга обсягу, level — екстремум 1h, trend — відстань від сили тренду. */
export type CounterBasis = "profile" | "level" | "trend";

export interface CounterLevel {
  entry: number;
  basis: CounterBasis;
  /** Відстань лімітки від ціни, ATR. */
  offsetAtr: number;
  /** Частка обсягу профілю в смузі рівня (лише для basis = profile). */
  volumeShare: number | null;
}

/**
 * Ціна лімітки для монети й боку.
 *
 * Смуга пошуку: від minEntryAtr (відсунутої силою тренду) до maxEntryAtr ATR від ціни, у бік, протилежний входу
 * (лонг — під ціною, шорт — над нею). У цій смузі беремо смугу профілю з найбільшим обсягом, якщо він помітно вищий
 * за середній (HVN_RATIO); якщо такого рівня немає — найдальший від ціни екстремум у смузі (ціна радше дійде до
 * глибшого рівня, перш ніж розвернутись); якщо немає й екстремумів — ближню межу смуги, тобто чисту відстань від сили тренду.
 *
 * Остання гілка («trend») — найчастіша: у проді 63 зі 132 входів родини прийшли саме з неї, бо глибоко під ціною
 * ні смуги обсягу, ні півота часто немає. Тому ближня межа смуги фактично й задає, наскільки високо бот купує, і
 * саме вона важить найбільше: тейк — це рух ціни на takePct/leverage %, стоп — на stopPct/leverage %, тож при
 * стартових 10% і 25% для беззбитковості треба влучність 71.4%, а піднімає її лише глибший вхід. Через це
 * minEntryAtr стартує з 3 ATR, а не з 1 (див. COUNTER_DEFAULTS).
 *
 * null, коли смуга порожня — тобто коли сила тренду відсунула ближню межу за maxEntryAtr. Тоді монета просто
 * не отримує лімітки в цьому циклі. Саме тому maxEntryAtr має бути з запасом над minEntryAtr: інакше
 * trendFactor не відсуває лімітку, а мовчки скасовує ордер у найсильніших рухах.
 */
export function counterLevel(f: CounterFeatures, side: Side, cfg: CounterConfig): CounterLevel | null {
  if (!(f.atr > 0) || !(f.price > 0)) return null;
  // Лонг купує під ціною, шорт продає над нею.
  const dir = side === "long" ? -1 : 1;
  const stretch = Math.abs(f.price - f.ema20) / f.atr;
  const minDist = Math.max(cfg.minEntryAtr, stretch * cfg.trendFactor) * f.atr;
  const maxDist = cfg.maxEntryAtr * f.atr;
  if (!(maxDist > minDist)) return null;
  const inBand = (price: number) => {
    const d = (price - f.price) * dir;
    return d >= minDist && d <= maxDist;
  };
  const level = (entry: number, basis: CounterBasis, volumeShare: number | null): CounterLevel | null =>
    entry > 0 ? { entry: round(entry)!, basis, offsetAtr: Number((Math.abs(entry - f.price) / f.atr).toFixed(2)), volumeShare } : null;

  const p = f.profile;
  if (p && p.total > 0) {
    let best = -1;
    let bestVol = 0;
    for (let i = 0; i < p.bins.length; i++) {
      const mid = p.low + (i + 0.5) * p.step;
      if (!inBand(mid) || p.bins[i]! <= bestVol) continue;
      best = i;
      bestVol = p.bins[i]!;
    }
    if (best >= 0 && bestVol >= (HVN_RATIO * p.total) / p.bins.length) return level(p.low + (best + 0.5) * p.step, "profile", Number((bestVol / p.total).toFixed(4)));
  }
  const pool = (side === "long" ? f.lows : f.highs).filter(inBand);
  if (pool.length) return level(side === "long" ? Math.min(...pool) : Math.max(...pool), "level", null);
  return level(f.price + dir * minDist, "trend", null);
}

/** Тейк-профіт: pct відсотків від суми позиції, тобто рух ціни на pct / плече відсотків. */
export function counterTarget(entry: number, side: Side, pct: number, leverage: number): number {
  const move = pct / Math.max(1e-9, leverage) / 100;
  return round(entry * (1 + (side === "long" ? move : -move)))!;
}

/**
 * Ціна стопа: збиток pct % від суми позиції, тобто рух ціни на pct / плече проти позиції.
 * null — стопа немає (pct = 0) або він за ціною ліквідації, тобто ніколи не спрацює.
 */
export function counterStop(entry: number, side: Side, pct: number, leverage: number, maintPct = MAINT_MARGIN_PCT): number | null {
  if (!(pct > 0)) return null;
  const liqRoi = 100 - maintPct * leverage;
  if (pct >= liqRoi) return null;
  const move = pct / Math.max(1e-9, leverage) / 100;
  return round(entry * (1 - (side === "long" ? move : -move)))!;
}

/**
 * Ціна ліквідації для ізольованої маржі: збиток з'їдає маржу, лишаючи підтримуючу.
 * Рух ціни = 1/плече − підтримуюча маржа. Від доборів не залежить: маржа й обсяг ростуть разом.
 */
export function counterLiq(entry: number, side: Side, leverage: number, maintPct = MAINT_MARGIN_PCT): number {
  const move = Math.max(0.0005, 1 / Math.max(1e-9, leverage) - maintPct / 100);
  return round(entry * (1 - (side === "long" ? move : -move)))!;
}

/** Результат позиції у % від суми позиції (як показує біржа): рух ціни × плече. */
export const counterRoiPct = (p: { side: Side; entry: number; leverage: number }, price: number) =>
  ((price - p.entry) / p.entry) * (p.side === "long" ? 1 : -1) * p.leverage * 100;

/** Результат позиції у % капіталу бота: рух ціни × плече × частка капіталу в маржі. */
export const counterPnlPct = (p: { side: Side; entry: number; leverage: number; share: number }, price: number) =>
  counterRoiPct(p, price) * p.share;

/** Комісія одного виконання у % капіталу бота: обсяг (маржа × плече) × ставка. */
export const counterFeePct = (share: number, leverage: number, kind: "maker" | "taker", fees: Fees) =>
  share * leverage * Math.max(0, kind === "maker" ? fees.makerPct : fees.takerPct);

/**
 * Проковзування одного ринкового виконання у % капіталу бота: обсяг × відсоток від ціни.
 * Рахується так само, як комісія, і лише на ринкових виходах — лімітка виконується за своєю ціною.
 */
export const counterSlipPct = (share: number, leverage: number, slippagePct: number | undefined) =>
  share * leverage * Math.max(0, slippagePct ?? 0);

// ── Паперове виконання ─────────────────────────────────────────────────────

/** Лімітка бота: entry — поки чекає, add — добір до відкритої позиції. */
export interface CounterOrder {
  id: number;
  symbol: string;
  side: Side;
  kind: "entry" | "add";
  entry: number;
  placedAt: number;
  /** Коли ордер знімається; null — добір живе, поки жива позиція. */
  expiresAt: number | null;
  /** Місце монети в рейтингу руху: за рівних умов першою виконується найрухливіша. */
  rank: number;
}

/** Відкрита позиція бота. entry — середня ціна з урахуванням доборів. */
export interface CounterPosition {
  symbol: string;
  side: Side;
  /** Маржа, частка капіталу бота: 1/parts на вході, по 1/parts за кожен добір. */
  share: number;
  leverage: number;
  entry: number;
  target: number;
  /** Ціна стопа; null — стопа немає. Після добору перераховується від нової середньої ціни. */
  stop: number | null;
  liq: number;
  adds: number;
  filledAt: number;
}

export type CounterCloseReason = "target" | "stop" | "timeout" | "liquidation";

/** Що сталося за час між циклами. */
export type CounterEvent =
  | { type: "fill"; at: number; orderId: number; symbol: string; side: Side; price: number }
  | { type: "cancel"; at: number; orderId: number }
  | { type: "add"; at: number; orderId: number; price: number; entry: number; share: number; target: number; stop: number | null }
  | { type: "close"; at: number; price: number; reason: CounterCloseReason; roiPct: number };

export interface CounterReplay {
  events: CounterEvent[];
  position: CounterPosition | null;
  /** Ордери, що й далі чекають. */
  pending: CounterOrder[];
  /** Останнє закриття 15m кожної монети: з нього бот рахує поточний стан позиції. */
  last: Map<string, { price: number; at: number }>;
  /** До якого часу свічки вже пораховано: наступний цикл починає звідси, щоб не зарахувати ту саму подію двічі. */
  trackedTo: number | null;
}

/**
 * Чи ціна пройшла лімітку в цій свічці. Лімітка лонга — під ціною, шорта — над нею; торкання не рахується.
 *
 * depth — наскільки глибше за лімітку має зайти ціна, частка від 1 (0.0005 — це 0.05%). Нуль лишає
 * поведінку решти ботів: досить проходу на тік. Ненульова глибина моделює чергу в стакані: ордер, який
 * ціна лише зачепила й розвернулась, на біржі частіше не наливається зовсім.
 */
const crossed = (c: Candle, side: Side, price: number, depth = 0) =>
  side === "long" ? c.low < price * (1 - depth) : c.high > price * (1 + depth);

/** Остання свічка 15m години: за нею бот ухвалює щогодинні рішення (закриття за часом). */
const endsHour = (c: Candle) => (c.openTime % HOUR) + M15 >= HOUR;

/**
 * Паперове виконання за свічками 15m: виконання ліміток, добір, тейк, стоп, ліквідація й закриття за часом.
 * Свічки всіх монет зводяться в один час: перша лімітка, що виконалась, відкриває позицію, решта в ту саму мить
 * скасовується. Порядок цін усередині свічки невідомий, тож у свічці входу тейк і стоп не зараховуємо; у свічці
 * добору — тейк і вихід за часом. Події проти позиції впорядковані відстанню від входу: добір (addLossPct),
 * стоп (stopPct), ліквідація (1/плече). Ціна, що дійшла до дальшого рівня, пройшла й ближчий, тому поки стоп
 * увімкнений, ліквідації не буває: її місце займає стоп (у свічці входу теж). Добір свічку не закриває — після
 * нього вона перевіряється знову, проти нової середньої ціни.
 * Закриття за часом перевіряється на останній свічці години, бо саме щогодини бот ухвалює рішення.
 */
export function replayCounter(
  input: {
    orders: CounterOrder[];
    position: CounterPosition | null;
    candles: Map<string, Candle[]>;
    now: number;
    cfg: CounterConfig & Partial<DualExtras>;
    /** Свічки, що закрились не пізніше, вже пораховані минулими циклами. */
    trackedTo?: number | null;
  },
): CounterReplay {
  const { cfg, now } = input;
  // Глибина проходу лімітки: 0.05% записується як 0.0005. Нуль — як у решти ботів, досить проходу на тік.
  const depth = Math.max(0, cfg.fillDepthPct ?? 0) / 100;
  const from = input.trackedTo ?? -Infinity;
  const events: CounterEvent[] = [];
  let position = input.position ? { ...input.position } : null;
  let pending = [...input.orders];
  const share = 1 / cfg.parts;

  const timeline: Candle[] = [];
  const owner = new Map<Candle, string>();
  const rankOf = new Map<string, number>();
  for (const o of input.orders) rankOf.set(o.symbol, Math.min(rankOf.get(o.symbol) ?? Infinity, o.rank));
  for (const [symbol, candles] of input.candles) {
    for (const c of candles) {
      if (c.closeTime > now || c.closeTime <= from) continue;
      timeline.push(c);
      owner.set(c, symbol);
    }
  }
  timeline.sort((a, b) => a.openTime - b.openTime || (rankOf.get(owner.get(a)!) ?? 99) - (rankOf.get(owner.get(b)!) ?? 99) || owner.get(a)!.localeCompare(owner.get(b)!));

  const last = new Map<string, { price: number; at: number }>();
  let trackedTo: number | null = input.trackedTo ?? null;
  const close = (price: number, at: number, reason: CounterCloseReason) => {
    events.push({ type: "close", at, price: round(price)!, reason, roiPct: Number(counterRoiPct(position!, price).toFixed(2)) });
    position = null;
  };

  for (const c of timeline) {
    const symbol = owner.get(c)!;
    last.set(symbol, { price: c.close, at: c.closeTime });
    trackedTo = trackedTo === null ? c.closeTime : Math.max(trackedTo, c.closeTime);
    if (position && position.symbol === symbol && c.openTime >= position.filledAt) {
      // 1. Події проти позиції всередині свічки йдуть у порядку відстані від входу: добір
      //    (addLossPct), стоп (stopPct), ліквідація (1/плече). Ціна, що дійшла до дальшого рівня,
      //    пройшла й ближчий, тож добір свічку не закриває: після нього та сама свічка перевіряється
      //    ще раз, уже проти нової середньої ціни, нового стопа й нової ліквідації.
      let added = false;
      let closedHere = false;
      for (;;) {
        const p: CounterPosition = position!;
        const add = pending.find((o) => o.kind === "add" && o.symbol === symbol && c.openTime >= o.placedAt && crossed(c, p.side, o.entry, depth));
        const stop = p.stop;
        const stopHit = stop !== null && (p.side === "long" ? c.low <= stop : c.high >= stop);
        const addFirst = add !== undefined && (!stopHit || Math.abs(add.entry - p.entry) < Math.abs(stop! - p.entry));
        if (add && addFirst) {
          const total = p.share + share;
          const entry = round((p.entry * p.share + add.entry * share) / total)!;
          const next: CounterPosition = {
            ...p,
            share: total,
            entry,
            adds: p.adds + 1,
            target: counterTarget(entry, p.side, cfg.addTakePct, p.leverage),
            stop: counterStop(entry, p.side, cfg.stopPct, p.leverage),
            liq: counterLiq(entry, p.side, p.leverage),
          };
          position = next;
          pending = pending.filter((o) => o.id !== add.id);
          events.push({ type: "add", at: c.openTime, orderId: add.id, price: add.entry, entry, share: total, target: next.target, stop: next.stop });
          added = true;
          continue;
        }
        if (stopHit) close(stop!, c.closeTime, "stop");
        // Ліквідація: до неї свічка доходить лише тоді, коли стопа немає (stopPct = 0 або за нею).
        else if (p.side === "long" ? c.low <= p.liq : c.high >= p.liq) close(p.liq, c.closeTime, "liquidation");
        else break;
        closedHere = true;
        break;
      }
      if (closedHere) {
        pending = pending.filter((o) => (o.kind === "add" ? (events.push({ type: "cancel", at: c.closeTime, orderId: o.id }), false) : true));
        continue;
      }
      // У свічці добору тейк і вихід за часом не зараховуємо: порядок цін у ній невідомий.
      if (added) continue;
      const p: CounterPosition = position!;
      // 2. Тейк-профіт. Він теж лімітка, тож вимога проходу стосується і його: продаж лонга стоїть над
      //    ціною, купівля шорта — під нею, тож бік перевірки протилежний боку позиції.
      if (crossed(c, p.side === "long" ? "short" : "long", p.target, depth)) {
        close(p.target, c.closeTime, "target");
        pending = pending.filter((o) => (o.kind === "add" ? (events.push({ type: "cancel", at: c.closeTime, orderId: o.id }), false) : true));
        continue;
      }
      // 3. Щогодинне рішення: позиція прожила своє й зараз у плюсі — закриваємо за ринком.
      //    Жорсткий горизонт (боти з шортами, hardHoldHours > 0) закриває і в мінусі.
      const lived = c.closeTime - p.filledAt;
      const hard = (cfg.hardHoldHours ?? 0) > 0 && lived >= cfg.hardHoldHours! * HOUR;
      if (endsHour(c) && (hard || (lived >= cfg.maxHoldHours * HOUR && counterRoiPct(p, c.close) > 0))) {
        close(c.close, c.closeTime, "timeout");
        pending = pending.filter((o) => (o.kind === "add" ? (events.push({ type: "cancel", at: c.closeTime, orderId: o.id }), false) : true));
      }
      continue;
    }
    if (position) continue;
    // Позиції немає: шукаємо першу лімітку, яку пройшла ціна.
    const hit = pending.find(
      (o) => o.kind === "entry" && o.symbol === symbol && c.openTime >= o.placedAt && (o.expiresAt === null || c.closeTime < o.expiresAt) && crossed(c, o.side, o.entry, depth),
    );
    if (!hit) continue;
    position = {
      symbol: hit.symbol,
      side: hit.side,
      share,
      leverage: cfg.leverage,
      entry: hit.entry,
      target: counterTarget(hit.entry, hit.side, cfg.takePct, cfg.leverage),
      stop: counterStop(hit.entry, hit.side, cfg.stopPct, cfg.leverage),
      liq: counterLiq(hit.entry, hit.side, cfg.leverage),
      adds: 0,
      filledAt: c.openTime,
    };
    events.push({ type: "fill", at: c.openTime, orderId: hit.id, symbol: hit.symbol, side: hit.side, price: hit.entry });
    // Правило 3: виконана лімітка скасовує решту.
    for (const o of pending) if (o.id !== hit.id) events.push({ type: "cancel", at: c.openTime, orderId: o.id });
    pending = [];
    // У свічці входу тейк і стоп не зараховуємо: порядок цін усередині неї невідомий. Виняток — рух аж
    // до ліквідації: щоб дійти до неї, ціна мусила пройти стоп (він завжди ближчий до входу), тож таку
    // свічку закриває стоп; ліквідація лишається тільки там, де стопа немає.
    if (position.side === "long" ? c.low <= position.liq : c.high >= position.liq) {
      if (position.stop !== null) close(position.stop, c.closeTime, "stop");
      else close(position.liq, c.closeTime, "liquidation");
    }
  }

  return { events, position, pending: position ? pending : pending.filter((o) => o.kind !== "add"), last, trackedTo };
}

/** Чи час добирати: позиція прожила своє, тейк не спрацював, а збиток дійшов до порога. */
export function needsAdd(p: CounterPosition, price: number, now: number, cfg: CounterConfig): boolean {
  if (p.adds >= cfg.maxAdds || p.share + 1 / cfg.parts > 1 + 1e-9) return false;
  if (now < p.filledAt + cfg.addAfterHours * HOUR) return false;
  return counterRoiPct(p, price) <= -cfg.addLossPct;
}

/**
 * Чи час закривати за ринком: позиція прожила maxHoldHours, у плюсі й не дійшла до тейка.
 * Жорсткий горизонт hardHoldHours (боти з шортами) закриває позицію й у мінусі.
 */
export const needsTimeoutExit = (p: CounterPosition, price: number, now: number, cfg: CounterConfig & Partial<DualExtras>) =>
  ((cfg.hardHoldHours ?? 0) > 0 && now >= p.filledAt + cfg.hardHoldHours! * HOUR) ||
  (now >= p.filledAt + cfg.maxHoldHours * HOUR && counterRoiPct(p, price) > 0);

export interface CounterOrderPlan {
  symbol: string;
  side: Side;
  price: number;
  atr: number;
  entry: number;
  target: number;
  stop: number | null;
  liq: number;
  basis: CounterBasis;
  offsetAtr: number;
  volumeShare: number | null;
  rank: number;
}

export interface CounterCyclePlan {
  ranked: CounterFeatures[];
  chosen: string[];
  orders: CounterOrderPlan[];
  /**
   * Монети, які цикл пропустив: side — бік заборонений налаштуванням sides, regime — бік не збігається
   * зі старшим трендом (лише боти з шортами), turnover — обіг монети за добу нижчий за поріг
   * (лише боти з minTurnoverM), level — не вдалося порахувати рівень лімітки.
   */
  skipped: { symbol: string; reason: "level" | "side" | "regime" | "turnover" | "far" }[];
  /** Настрій ринку, за яким працювало сито режиму; null — сита немає. */
  bias: TubeBias | null;
}

/** Чи бот бере цей бік: налаштування sides (both — обидва, long — лише купівля падінь, short — лише продаж ривків). */
export const sideAllowed = (side: Side, cfg: Pick<CounterConfig, "sides">): boolean => cfg.sides === "both" || cfg.sides === side;

/**
 * Сито ліквідності: чи наторгували на монеті за добу досить, щоб паперова угода мала сенс.
 * Поріг 0 вимикає сито. Монета без обігу в ознаках (старий запис у сховищі) сито НЕ проходить:
 * краще пропустити годину, ніж узяти угоду, про ліквідність якої нічого не відомо.
 */
export const turnoverAllowed = (f: Pick<CounterFeatures, "turnoverM">, cfg: Partial<DualExtras>): boolean => {
  const min = cfg.minTurnoverM ?? 0;
  if (!(min > 0)) return true;
  return f.turnoverM !== null && f.turnoverM !== undefined && f.turnoverM >= min;
};

/**
 * Сито режиму ботів Counter Trend Short і Counter Trend Dual: контртрендовий вхід береться лише в бік
 * старшого тренду, тобто бот купує падіння у зростаючому ринку й продає ривки в падаючому.
 *
 * Навіщо: без сита «обидва боки» гірші за кожен окремо. Ціна частіше вище EMA20 1h, тож шортових ліміток
 * удвічі більше, вони першими займають єдине місце й витісняють лонги. Сито лишає ботові лише дозволений бік,
 * тож витіснення немає зовсім: у бичачому ринку шортових ліміток просто не існує.
 *
 * market — настрій ринку (тренд BTC 4h і частка монет вище EMA200 4h, той самий marketRegime, що в застосунку);
 * coin — тренд самої монети (ціна вище чи нижче EMA200 4h); both — обидві умови; off — сита немає.
 * Нейтральний ринок (mixed) віддається налаштуванню neutral; монета без ознак 4h сито не проходить.
 */
export function regimeAllows(side: Side, f: Pick<CounterFeatures, "above200">, bias: TubeBias, cfg: Partial<DualExtras>): boolean {
  const regime = cfg.regime ?? "off";
  if (regime === "off") return true;
  if (regime === "market" || regime === "both") {
    const neutral = cfg.neutral ?? "both";
    const allowed = bias === "bull" ? "long" : bias === "bear" ? "short" : neutral;
    if (allowed === "none") return false;
    if (allowed !== "both" && allowed !== side) return false;
  }
  if (regime === "coin" || regime === "both") {
    if (f.above200 === null) return false;
    if (f.above200 !== (side === "long")) return false;
  }
  return true;
}

/**
 * План години, коли позиції немає: pickN найрухливіших монет і по одній лімітці проти тренду для кожної.
 * Монети з забороненим боком пропускаються, а не замінюють собою порядок: список спершу впорядкований за балом руху.
 */
export function planCounterCycle(features: CounterFeatures[], cfg: CounterConfig & Partial<DualExtras>): CounterCyclePlan {
  const ranked = rankCounter(features);
  const orders: CounterOrderPlan[] = [];
  const skipped: CounterCyclePlan["skipped"] = [];
  const chosen: string[] = [];
  const bias = (cfg.regime ?? "off") === "off" ? null : tubeMarket(features).bias;
  for (const f of ranked) {
    if (orders.length >= cfg.pickN) break;
    const side = counterSide(f);
    if (!sideAllowed(side, cfg)) {
      skipped.push({ symbol: f.symbol, reason: "side" });
      continue;
    }
    if (bias !== null && !regimeAllows(side, f, bias, cfg)) {
      skipped.push({ symbol: f.symbol, reason: "regime" });
      continue;
    }
    if (!turnoverAllowed(f, cfg)) {
      skipped.push({ symbol: f.symbol, reason: "turnover" });
      continue;
    }
    const level = counterLevel(f, side, cfg);
    if (!level) {
      skipped.push({ symbol: f.symbol, reason: "level" });
      continue;
    }
    // Стеля відстані: глибина задана в ATR, а в найрухливіших монетах ATR 1h буває 6–11% ціни, тож
    // 3 ATR стають 20–70% від неї. Такий ордер за годину життя не наливається ніколи (живі дані:
    // 96 ордерів далі 10% від ціни — 0 наливів), тож квиток віддається наступній монеті рейтингу.
    if (cfg.maxEntryPct && Math.abs(level.entry - f.price) > (f.price * cfg.maxEntryPct) / 100) {
      skipped.push({ symbol: f.symbol, reason: "far" });
      continue;
    }
    chosen.push(f.symbol);
    orders.push({
      symbol: f.symbol,
      side,
      price: f.price,
      atr: f.atr,
      entry: level.entry,
      target: counterTarget(level.entry, side, cfg.takePct, cfg.leverage),
      stop: counterStop(level.entry, side, cfg.stopPct, cfg.leverage),
      liq: counterLiq(level.entry, side, cfg.leverage),
      basis: level.basis,
      offsetAtr: level.offsetAtr,
      volumeShare: level.volumeShare,
      rank: orders.length + 1,
    });
  }
  return { ranked, chosen, orders, skipped, bias };
}
