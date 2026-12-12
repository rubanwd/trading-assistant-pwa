/**
 * Event Driven: чисті функції для рушія й бектесту.
 *
 * Бот торгує подіями (оголошення біржі, новина з високим впливом), але жодна подія не стає угодою
 * без цінового підтвердження: ринок має вже рухатись у бік події. Саме це підтвердження тут і рахується —
 * у бектесті воно ж є і тригером (новинного архіву не існує, тож подію підміняє її ціновий відпечаток:
 * ривок обсягу й розмаху на свічках 5m).
 *
 * Жодного вільного тексту: на вході лише свічки й числа з налаштувань.
 */

import { atr } from "../indicators";
import type { Candle } from "../market/types";
import type { Fees, Side } from "../../shared/risk";
import { feeR } from "../../shared/risk";

/** Свічка 5m: найдрібніший крок, на якому бот бачить реакцію ринку. */
export const M5 = 5 * 60_000;
export const HOUR = 60 * 60_000;

/** Налаштування, від яких залежать чисті функції. Повний набір — EventConfig у shared/bots. */
export interface EventRules {
  /** Скільки свічок 5m іде в основу порівняння (288 = доба). */
  volWindow: number;
  /** Обсяг свічки події, разів до середнього у вікні. */
  minVolMult: number;
  /** Рух свічки події, разів до типового руху у вікні. */
  minMoveMult: number;
  /**
   * Верхня межа того самого руху; 0 — без межі. Рух, більший за неї, бот пропускає:
   * у бектесті помірні рухи продовжувались, а найсильніші частіше відкочувались.
   */
  maxMoveMult: number;
  /** Нижня межа руху в абсолютних відсотках: відсікає шум на спокійних монетах. */
  minMovePct: number;
  /** Стоп за входом, ATR(14) 1h. */
  stopAtr: number;
  /** Стоп не ближче, % від входу. */
  minStopPct: number;
  /** Тейк, R. */
  targetR: number;
  /** Найдовше тримати позицію, год. */
  maxHoldHours: number;
  /** Пауза для тієї самої монети після події, год. */
  cooldownHours: number;
  /** momentum — у бік руху, fade — проти. */
  direction: "momentum" | "fade";
  /** Які боки дозволені. */
  sides: "both" | "long" | "short";
}

/** Основа для порівняння: середній обсяг і типовий рух у вікні перед кожною свічкою. Префіксні суми, O(1) на свічку. */
export interface Baseline {
  /** Середній обсяг свічок [i-window, i-1]; NaN, поки вікна не набралось. */
  volMean: Float64Array;
  /** Середньоквадратичний рух свічки у вікні, частка ціни; NaN, поки вікна не набралось. */
  sigma: Float64Array;
}

export function baseline(m5: Candle[], window: number): Baseline {
  const n = m5.length;
  const volMean = new Float64Array(n).fill(NaN);
  const sigma = new Float64Array(n).fill(NaN);
  if (window < 2) return { volMean, sigma };
  // Префіксні суми: sumV[i] — обсяг свічок [0, i), sumR2[i] — сума квадратів руху.
  const sumV = new Float64Array(n + 1);
  const sumR2 = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const c = m5[i]!;
    const ret = c.open > 0 ? (c.close - c.open) / c.open : 0;
    sumV[i + 1] = sumV[i]! + (Number.isFinite(c.volume) ? c.volume : 0);
    sumR2[i + 1] = sumR2[i]! + ret * ret;
  }
  for (let i = window; i < n; i++) {
    volMean[i] = (sumV[i]! - sumV[i - window]!) / window;
    sigma[i] = Math.sqrt((sumR2[i]! - sumR2[i - window]!) / window);
  }
  return { volMean, sigma };
}

/** Рух і обсяг відрізка свічок [from, to] проти основи порівняння на його початку. */
export interface Move {
  /** Рух від відкриття першої свічки до закриття останньої, частка. */
  ret: number;
  /** Обсяг відрізка, разів до середнього обсягу такої ж кількості свічок. */
  volMult: number;
  /** |ret| у типових рухах свічки, з поправкою на довжину відрізка (√n). */
  moveMult: number;
  /** Остання ціна відрізка. */
  price: number;
}

export function windowMove(m5: Candle[], from: number, to: number, base: Baseline): Move | null {
  if (from < 0 || to >= m5.length || to < from) return null;
  const volMean = base.volMean[from];
  const sigma = base.sigma[from];
  if (!Number.isFinite(volMean) || !Number.isFinite(sigma) || !(volMean! > 0) || !(sigma! > 0)) return null;
  const first = m5[from]!;
  const last = m5[to]!;
  if (!(first.open > 0)) return null;
  let volume = 0;
  for (let i = from; i <= to; i++) volume += m5[i]!.volume;
  const n = to - from + 1;
  const ret = (last.close - first.open) / first.open;
  return {
    ret,
    volMult: volume / (volMean! * n),
    // Випадковий рух за n свічок росте як √n: без поправки довгі відрізки проходили б поріг самі собою.
    moveMult: Math.abs(ret) / (sigma! * Math.sqrt(n)),
    price: last.close,
  };
}

/** Подія: момент, монета, бік руху й ознаки, за якими код вирішив, що ринок реагує. */
export interface Spike {
  /** Час закриття свічки (або відрізка), на якій подію видно, мс UTC. */
  at: number;
  /** Індекс цієї свічки у масиві 5m. */
  index: number;
  /** Бік самого руху (не бік угоди). */
  moveSide: Side;
  ret: number;
  volMult: number;
  moveMult: number;
  /** ATR(14) 1h на момент події. */
  atr1h: number;
  price: number;
}

/** ATR(14) 1h, вирівняний до свічок 5m: для кожного моменту — остання закрита година. */
export function atr1hAt(h1: Candle[], atrSeries: number[], at: number): number | null {
  // Двійковий пошук останньої години, що закрилась не пізніше `at`.
  let lo = 0;
  let hi = h1.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (h1[mid]!.closeTime <= at) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (found < 0) return null;
  const value = atrSeries[found];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/** Чи проходить рух пороги підтвердження: достатньо сильний, але не вже відпрацьований. */
export const confirms = (m: Move, r: EventRules): boolean =>
  m.volMult >= r.minVolMult &&
  m.moveMult >= r.minMoveMult &&
  (r.maxMoveMult <= 0 || m.moveMult <= r.maxMoveMult) &&
  Math.abs(m.ret) * 100 >= r.minMovePct;

/**
 * Події монети за всю історію свічок 5m: свічки, де обсяг і розмах разом проходять пороги.
 * У бектесті це тригер (замість новини), у рушії — та сама перевірка, лише на відрізку після новини.
 *
 * Пауза між подіями тут НЕ застосовується: вона належить рішенню, а не пошуку. Інакше слабка подія
 * з'їдала б паузу й ховала сильнішу, що йде за нею, а сітка бектесту фільтрувала б уже обрізаний потік.
 */
export function detectSpikes(m5: Candle[], h1: Candle[], rules: EventRules): Spike[] {
  const base = baseline(m5, rules.volWindow);
  const atrSeries = atr(h1);
  const out: Spike[] = [];
  for (let i = rules.volWindow; i < m5.length; i++) {
    const c = m5[i]!;
    const move = windowMove(m5, i, i, base);
    if (!move || !confirms(move, rules)) continue;
    const a = atr1hAt(h1, atrSeries, c.closeTime);
    if (a === null) continue;
    out.push({
      at: c.closeTime,
      index: i,
      moveSide: move.ret >= 0 ? "long" : "short",
      ret: move.ret,
      volMult: Number(move.volMult.toFixed(2)),
      moveMult: Number(move.moveMult.toFixed(2)),
      atr1h: a,
      price: move.price,
    });
  }
  return out;
}

/**
 * Сплеск після події: перша свічка 5m, на якій обсяг і розмах разом проходять пороги.
 *
 * Міряти треба саме окрему свічку, а не весь відрізок «подія → зараз»: обсяг відрізка ділиться на
 * його довжину, тож через 25 хвилин після новини поріг 20× вимагав би вже ~100× в одній свічці,
 * а поріг руху ріс би як √n. Бектест (`detectSpikes`) рахує одну свічку — рушій має рахувати так само.
 *
 * `side` — напрям, який задала сама подія: сплеск у протилежний бік підтвердженням не є.
 */
export function findSpike(
  m5: Candle[],
  from: number,
  base: Baseline,
  rules: EventRules,
  side: Side | null,
): { move: Move; index: number } | null {
  for (let i = Math.max(from, 0); i < m5.length; i++) {
    const move = windowMove(m5, i, i, base);
    if (!move || !confirms(move, rules)) continue;
    if (side && (move.ret >= 0 ? "long" : "short") !== side) continue;
    return { move, index: i };
  }
  return null;
}

/** Бік угоди: напрям руху або проти нього, з урахуванням дозволених боків. */
export function tradeSide(spike: Pick<Spike, "moveSide">, rules: EventRules): Side | null {
  const side: Side = rules.direction === "momentum" ? spike.moveSide : spike.moveSide === "long" ? "short" : "long";
  if (rules.sides !== "both" && rules.sides !== side) return null;
  return side;
}

/** Геометрія угоди: вхід за ринком, стоп від ATR 1h (не ближче minStopPct), тейк у R. */
export interface EventOrder {
  side: Side;
  entry: number;
  stop: number;
  target: number;
}

export function eventOrder(side: Side, entry: number, atr1h: number, rules: EventRules): EventOrder | null {
  if (!(entry > 0) || !(atr1h > 0)) return null;
  const floor = (entry * rules.minStopPct) / 100;
  const distance = Math.max(atr1h * rules.stopAtr, floor);
  if (!(distance > 0)) return null;
  const sign = side === "long" ? 1 : -1;
  const stop = entry - sign * distance;
  if (!(stop > 0)) return null;
  return { side, entry, stop, target: entry + sign * distance * rules.targetR };
}

export type EventStatus = "target" | "stop" | "timeout" | "open";

export interface EventResult {
  status: EventStatus;
  resolvedAt: number | null;
  exitPrice: number | null;
  /** Результат до комісій, R. */
  resultR: number | null;
}

/**
 * Паперове виконання за свічками 5m від входу. Коли свічка містить і стоп, і тейк, зараховується стоп:
 * усередині свічки порядку не видно, і так підсумок не кращий за дійсність.
 */
export function resolveEvent(
  order: EventOrder & { entryAt: number; maxHoldMs: number },
  m5: Candle[],
  now: number,
  /** З якого індексу починати перегляд: щоб не перечитувати історію перед входом на кожній угоді. */
  fromIndex = 0,
): EventResult {
  const risk = Math.abs(order.entry - order.stop);
  if (!(risk > 0)) return { status: "open", resolvedAt: null, exitPrice: null, resultR: null };
  const sign = order.side === "long" ? 1 : -1;
  const r = (price: number) => Number((((price - order.entry) / risk) * sign).toFixed(3));
  const deadline = order.entryAt + order.maxHoldMs;
  let last: Candle | null = null;
  for (let i = Math.max(0, fromIndex); i < m5.length; i++) {
    const c = m5[i]!;
    if (c.openTime < order.entryAt) continue;
    if (c.openTime >= deadline) break;
    const hitStop = order.side === "long" ? c.low <= order.stop : c.high >= order.stop;
    const hitTarget = order.side === "long" ? c.high >= order.target : c.low <= order.target;
    if (hitStop) return { status: "stop", resolvedAt: c.closeTime, exitPrice: order.stop, resultR: r(order.stop) };
    if (hitTarget) return { status: "target", resolvedAt: c.closeTime, exitPrice: order.target, resultR: r(order.target) };
    last = c;
  }
  // Термін вийшов: вихід за ринком за останнім закриттям, яке бот бачив.
  if (last && now >= deadline) return { status: "timeout", resolvedAt: last.closeTime, exitPrice: last.close, resultR: r(last.close) };
  return { status: "open", resolvedAt: null, exitPrice: null, resultR: null };
}

/** Комісії угоди в R: вхід за ринком (taker), тейк лімітний (maker), стоп і вихід за часом за ринком (taker). */
export function eventFeeR(order: EventOrder, status: EventStatus, exitPrice: number | null, fees: Fees): number {
  if (status === "open" || exitPrice === null) return 0;
  return feeR({ price: order.entry, kind: "taker" }, order.stop, [{ price: exitPrice, share: 1, kind: status === "target" ? "maker" : "taker" }], fees);
}
