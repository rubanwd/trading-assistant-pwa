/**
 * Breakout Retest: чисті функції для рушія й бектесту.
 *
 * Правила задав користувач: кожні пів години беремо 20 найгарячіших монет (топ за обігом за добу),
 * шукаємо на 15m пробій попереднього максимуму, ставимо лімітку трішки нижче — щоб узяти на відкаті, —
 * а тейк кладемо на сам максимум. Якщо за 2 години тейк не спрацював, а позиція в плюсі, виходимо за
 * ринком. Одночасно тільки одна монета.
 *
 * Геометрія в числах (лонг; шорт дзеркальний):
 *   prevHigh — максимум `lookback` свічок ДО свічки пробою: рівень, який пробили;
 *   peak     — максимум від свічки пробою до останньої свічки: новий максимум, на ньому тейк;
 *   range    — peak − prevHigh, висота пробою;
 *   entry    — peak − entryPullback × range (лімітка під максимумом);
 *   target   — peak − targetGap × range (0 — рівно максимум);
 *   stop     — entry − max(stopAtr × ATR(14) 15m, minStopPct% від входу).
 *
 * Жодного вільного тексту: на вході лише свічки й числа з налаштувань.
 */

import type { RetestConfig } from "../../shared/bots";
import type { Side } from "../../shared/risk";
import { atr, last } from "../indicators";
import type { Candle } from "../market/types";

export const M15 = 15 * 60_000;
const HOUR = 60 * 60_000;

/** Скільки свічок 15m бере бот: ATR(14), вікно пошуку максимуму й обіг за добу (96 свічок). */
export const RETEST_M15_LIMIT = 300;

/** Налаштування, від яких залежать чисті функції. Повний набір — RetestConfig у shared/bots. */
export type RetestRules = Pick<
  RetestConfig,
  | "lookback"
  | "minBreakPct"
  | "maxAgeBars"
  | "minRangeAtr"
  | "entryPullback"
  | "targetGap"
  | "stopAtr"
  | "minStopPct"
  | "maxHoldHours"
  | "hardHoldHours"
  | "cooldownHours"
  | "minTurnoverM"
  | "sides"
>;

/** Знайдений сетап: пробій, рівні й ціна на момент перегляду. */
export interface RetestFind {
  symbol: string;
  side: Side;
  /** Час закриття свічки пробою, мс UTC. */
  at: number;
  /** Індекс свічки пробою в масиві 15m: бектесту він потрібен, рушієві ні. */
  index: number;
  /** Рівень, який пробили: максимум `lookback` свічок до пробою (для шорта — мінімум). */
  prevHigh: number;
  /** Новий максимум від свічки пробою до зараз: на ньому стоїть тейк (для шорта — мінімум). */
  peak: number;
  /** Висота пробою, peak − prevHigh (завжди додатна). */
  range: number;
  /** Та сама висота в ATR(14) 15m: з нею сетапи різних монет порівнянні. */
  rangeAtr: number;
  /** Наскільки закриття свічки пробою вийшло за рівень, %. */
  breakPct: number;
  atr15: number;
  /** Останнє закриття 15m на момент перегляду. */
  lastPrice: number;
  /** Час того закриття, мс UTC. */
  lastAt: number;
  /** Обіг монети за добу перед пробоєм, млн $. */
  turnoverM: number;
  /** Вік пробою на момент перегляду, свічок 15m. */
  ageBars: number;
}

/** Обіг у грошах за `bars` свічок до `index` включно, млн $. */
export function turnoverM(m15: Candle[], index: number, bars = 96): number {
  let sum = 0;
  for (let i = Math.max(0, index - bars + 1); i <= index; i++) {
    const c = m15[i]!;
    if (Number.isFinite(c.volume) && Number.isFinite(c.close)) sum += c.volume * c.close;
  }
  return sum / 1e6;
}

/** Максимум highs (або мінімум lows) на відрізку [from, to]; NaN, якщо відрізок порожній. */
function extreme(m15: Candle[], from: number, to: number, side: Side): number {
  let out = NaN;
  for (let i = Math.max(0, from); i <= Math.min(to, m15.length - 1); i++) {
    const v = side === "long" ? m15[i]!.high : m15[i]!.low;
    if (!Number.isFinite(v)) continue;
    out = Number.isNaN(out) ? v : side === "long" ? Math.max(out, v) : Math.min(out, v);
  }
  return out;
}

/**
 * Чи свічка `i` пробиває попередній максимум (мінімум) і який сетап із цього виходить.
 *
 * Пробоєм вважається саме ЗАКРИТТЯ за рівнем, а не торкання: прокол тінню — це найчастіше збір
 * стопів, після якого відкату в бік пробою не буває. `peak` береться від свічки пробою до кінця
 * історії: якщо після пробою ціна пішла ще вище, тейк стоїть на новому максимумі, а не на тому,
 * що був у момент пробою.
 */
export function breakoutAt(
  symbol: string,
  m15: Candle[],
  i: number,
  side: Side,
  rules: RetestRules,
  atr15: number,
  now: number,
  /** Остання свічка, яку бот бачить: до неї рахується новий максимум. Типово — кінець масиву. */
  end = m15.length - 1,
): RetestFind | null {
  const c = m15[i];
  if (!c || i < rules.lookback || i > end || !(atr15 > 0)) return null;
  const level = extreme(m15, i - rules.lookback, i - 1, side);
  if (!Number.isFinite(level) || !(level > 0)) return null;
  const beyond = side === "long" ? (c.close - level) / level : (level - c.close) / level;
  if (!(beyond * 100 >= rules.minBreakPct)) return null;
  const peak = extreme(m15, i, end, side);
  if (!Number.isFinite(peak)) return null;
  const range = Math.abs(peak - level);
  const rangeAtr = range / atr15;
  if (!(range > 0) || rangeAtr < rules.minRangeAtr) return null;
  const lastCandle = m15[end]!;
  return {
    symbol,
    side,
    at: c.closeTime,
    index: i,
    prevHigh: level,
    peak,
    range,
    rangeAtr: Number(rangeAtr.toFixed(2)),
    breakPct: Number((beyond * 100).toFixed(3)),
    atr15,
    lastPrice: lastCandle.close,
    lastAt: lastCandle.closeTime,
    turnoverM: Number(turnoverM(m15, i).toFixed(2)),
    ageBars: Math.max(0, Math.round((now - c.closeTime) / M15)),
  };
}

/**
 * Найсвіжіший пробій монети у вікні `maxAgeBars`.
 *
 * Шукаємо від найновішої закритої свічки назад: свіжий пробій — це той самий рух, на відкаті якого
 * бот і хоче купити. Старіший за вікно пробій пропускається: до нього ціна вже або дійшла до
 * максимуму, або розвернулась, і «відкат» у ньому означає вже інше.
 *
 * Бік береться той, який дозволений налаштуванням; коли дозволені обидва, перемагає свіжіший, а за
 * рівного віку — більша висота пробою.
 */
export function latestBreakout(
  symbol: string,
  m15: Candle[],
  rules: RetestRules,
  now: number,
  /**
   * `end` — індекс останньої свічки, яку бот «бачить» (типово остання в масиві), `atr15` — готовий
   * ATR(14) на ній. Обидва потрібні лише бектесту: він іде тим самим масивом по кожному циклу, і без
   * них довелось би нарізати масив і щоразу рахувати ATR заново. Рушій їх не передає.
   */
  opts: { end?: number; atr15?: number } = {},
): RetestFind | null {
  const end = Math.min(opts.end ?? m15.length - 1, m15.length - 1);
  if (end < rules.lookback + 1) return null;
  const a = opts.atr15 ?? last(atr(m15.slice(0, end + 1), 14));
  if (a === null || !(a > 0)) return null;
  const sides: Side[] = rules.sides === "both" ? ["long", "short"] : [rules.sides];
  const oldest = now - rules.maxAgeBars * M15;
  let best: RetestFind | null = null;
  for (let i = end; i >= rules.lookback; i--) {
    const c = m15[i]!;
    // Незакрита свічка в рішення не йде: її максимум ще зміниться.
    if (c.closeTime > now) continue;
    if (c.closeTime < oldest) break;
    for (const side of sides) {
      const find = breakoutAt(symbol, m15, i, side, rules, a, now, end);
      if (!find) continue;
      if (!best || find.at > best.at || (find.at === best.at && find.range > best.range)) best = find;
    }
    if (best) break;
  }
  return best && best.turnoverM >= rules.minTurnoverM ? best : null;
}

/** Ордер бота: лімітка під максимумом, тейк на максимумі, стоп від ATR. */
export interface RetestOrder {
  side: Side;
  entry: number;
  stop: number;
  target: number;
  /** Відстань до тейка в R: у цього бота вона не задається, а виходить із рівнів. */
  targetR: number;
  /** Наскільки лімітка нижче останньої ціни, %: нуль і менше означає, що відкат уже стався. */
  gapPct: number;
}

/**
 * Геометрія угоди з рівнів сетапу. null — коли ціни виходять непридатні (стоп за нулем, тейк не
 * вище за вхід) або коли ціна вже нижче лімітки: лімітка під ринком виконалась би відразу за ринком,
 * а це вже не «вхід на відкаті», а гонитва за пробоєм.
 */
export function retestOrder(f: RetestFind, rules: RetestRules): RetestOrder | null {
  const dir = f.side === "long" ? 1 : -1;
  const entry = f.peak - dir * rules.entryPullback * f.range;
  const target = f.peak - dir * rules.targetGap * f.range;
  const risk = Math.max(rules.stopAtr * f.atr15, (entry * rules.minStopPct) / 100);
  const stop = entry - dir * risk;
  if (!(entry > 0) || !(stop > 0) || !(risk > 0)) return null;
  if (!((target - entry) * dir > 0)) return null;
  const gapPct = ((f.lastPrice - entry) / entry) * 100 * dir;
  if (!(gapPct > 0)) return null;
  return {
    side: f.side,
    entry,
    stop,
    target,
    targetR: Number((((target - entry) * dir) / risk).toFixed(3)),
    gapPct: Number(gapPct.toFixed(3)),
  };
}

/** Чому сетап став або не став ордером. Той самий перелік показує сторінка бота. */
export type RetestDecision = "placed" | "stale" | "no_side" | "no_slot" | "cooldown" | "missed" | "no_candles" | "disabled" | "error";

export interface RetestPlanItem {
  find: RetestFind;
  decision: RetestDecision;
  /** Ордер; null, якщо до ордера не дійшло. */
  order: RetestOrder | null;
  /** Місце монети в списку за обігом, від 1. */
  rank: number;
}

/**
 * Розподіл сетапів по місцях.
 *
 * Порядок — за обігом монети, тобто за місцем у списку: бот і будувався навколо «найгарячіших»
 * монет, і коли місце одне, займати його має найліквідніша з тих, де є сетап, а не випадкова.
 * `openSymbols` — монети, де вже є лімітка чи позиція: другий ордер по тій самій монеті був би
 * тією самою ставкою двічі.
 */
export function planRetest(
  finds: RetestFind[],
  rules: RetestRules,
  opts: { open: number; maxPositions: number; openSymbols: Set<string>; cooldownUntil: Map<string, number>; enabled: boolean; now: number; rank: Map<string, number> },
): RetestPlanItem[] {
  const sorted = [...finds].sort((a, b) => (opts.rank.get(a.symbol) ?? 999) - (opts.rank.get(b.symbol) ?? 999) || a.symbol.localeCompare(b.symbol));
  let taken = 0;
  return sorted.map((find) => {
    const rank = opts.rank.get(find.symbol) ?? 0;
    const allowed = rules.sides === "both" || rules.sides === find.side;
    const order = retestOrder(find, rules);
    let decision: RetestDecision;
    if (!opts.enabled) decision = "disabled";
    else if (find.ageBars > rules.maxAgeBars) decision = "stale";
    else if (!allowed) decision = "no_side";
    else if (!order) decision = "missed";
    else if (opts.openSymbols.has(find.symbol)) decision = "cooldown";
    else if ((opts.cooldownUntil.get(find.symbol) ?? 0) > opts.now) decision = "cooldown";
    else if (opts.open + taken >= opts.maxPositions) decision = "no_slot";
    else {
      decision = "placed";
      taken++;
    }
    return { find, decision, order: decision === "placed" ? order : null, rank };
  });
}

/** Докуди монета на паузі після взятої угоди. */
export const cooldownEnd = (takenAt: number, rules: Pick<RetestRules, "cooldownHours">) => takenAt + rules.cooldownHours * HOUR;
