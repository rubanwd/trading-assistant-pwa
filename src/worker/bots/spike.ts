/**
 * Volume Spike: чисті функції для рушія й бектесту.
 *
 * Бот шукає стрибок обсягу на свічці 5m по всьому своєму списку монет. Новини він не читає взагалі:
 * стрибок у 20 разів до звичайного обсягу сам собою означає, що хтось уже торгує подію, і бот іде за
 * рухом, не знаючи заголовка.
 *
 * Детектор, геометрія входу й паперове виконання — це ті самі функції, що в бота подій
 * (`./event.ts`): `baseline`, `confirms`, `eventOrder`, `resolveEvent`. Тут лишається тільки те, чого
 * в того бота немає: пошук свіжого стрибка по монеті (бот бачить ринок раз на цикл, а не в момент
 * новини), поріг ліквідності й розподіл кандидатів по місцях.
 *
 * Жодного вільного тексту: на вході лише свічки й числа з налаштувань.
 */

import { baseline, confirms, windowMove, type EventRules } from "./event";
import type { Candle } from "../market/types";
import type { Side } from "../../shared/risk";

export const M5 = 5 * 60_000;
const HOUR = 60 * 60_000;

/**
 * Налаштування, від яких залежать чисті функції: пороги детектора й геометрія (спільні з ботом подій),
 * плюс своє — поріг обігу й вікно свіжості. Повний набір — SpikeConfig у shared/bots.
 */
export interface SpikeRules extends EventRules {
  /** Обіг монети за вікно порівняння, не менше, млн USDT. 0 — без порога. */
  minTurnoverM: number;
  /** Стрибок, старший за це, в угоду не йде, хв. */
  maxAgeMin: number;
}

/** Стрибок, знайдений у свіжому вікні: усе, що потрібно для рішення й для запису. */
export interface SpikeFind {
  symbol: string;
  /** Час закриття свічки стрибка, мс UTC. */
  at: number;
  /** Бік самого руху. */
  moveSide: Side;
  /** Рух свічки, частка. */
  ret: number;
  volMult: number;
  moveMult: number;
  /** Закриття свічки стрибка. */
  price: number;
  /** Обіг за вікно порівняння, млн USDT. */
  turnoverM: number;
  /**
   * Останнє закриття 5m на момент сканування — ціна, за якою бот і входить.
   *
   * Саме останнє, а не закриття свічки стрибка: вхід за ринком відбувається «зараз», і бектест міряв
   * рівно це (розгортка затримки 0…60 хв). ATR(14) 1h для стопа крок сканування не рахує — це ще один
   * запит на монету, а потрібен він лише для тих кількох стрибків, які справді стають угодою.
   */
  lastPrice: number;
  /** Час того закриття, мс UTC. */
  lastAt: number;
}

/** Обіг у грошах за вікно свічок до `index` включно, млн USDT. */
export function turnoverM(m5: Candle[], index: number, window: number): number {
  let sum = 0;
  for (let i = Math.max(0, index - window + 1); i <= index; i++) {
    const c = m5[i]!;
    if (Number.isFinite(c.volume) && Number.isFinite(c.close)) sum += c.volume * c.close;
  }
  return sum / 1e6;
}

/**
 * Найсвіжіший стрибок монети у вікні свіжості.
 *
 * Чому саме найсвіжіший, а не перший: вхід усе одно за ринком «зараз», тож чим молодший стрибок, тим
 * менша фактична затримка входу — а саме затримку й міряв бектест (0…60 хв майже нічого не змінюють,
 * але розтягувати її без потреби немає сенсу). Пауза по монеті далі все одно не дасть узяти другий
 * стрибок тієї ж монети, тож вибір стоїть лише між свічками одного вікна.
 *
 * Пороги міряються на ОКРЕМІЙ свічці, як у `detectSpikes` бектесту, а не в середньому по відрізку.
 */
export function latestSpike(symbol: string, m5: Candle[], rules: SpikeRules, now: number): SpikeFind | null {
  if (m5.length <= rules.volWindow) return null;
  const base = baseline(m5, rules.volWindow);
  const last = m5[m5.length - 1]!;
  const oldest = now - rules.maxAgeMin * 60_000;
  for (let i = m5.length - 1; i >= rules.volWindow; i--) {
    const c = m5[i]!;
    if (c.closeTime < oldest) break;
    // Свічка, яка ще не закрилась, у рішення не йде: її обсяг неповний.
    if (c.closeTime > now) continue;
    const move = windowMove(m5, i, i, base);
    if (!move || !confirms(move, rules)) continue;
    const turnover = turnoverM(m5, i, rules.volWindow);
    if (turnover < rules.minTurnoverM) continue;
    return {
      symbol,
      at: c.closeTime,
      moveSide: move.ret >= 0 ? "long" : "short",
      ret: move.ret,
      volMult: Number(move.volMult.toFixed(2)),
      moveMult: Number(move.moveMult.toFixed(2)),
      price: move.price,
      turnoverM: Number(turnover.toFixed(2)),
      lastPrice: last.close,
      lastAt: last.closeTime,
    };
  }
  return null;
}

/** Чому стрибок став або не став угодою. Той самий перелік пише і таблиця spk_spikes. */
export type SpikeDecision = "traded" | "stale" | "no_side" | "no_slot" | "cooldown" | "no_candles" | "disabled" | "error";

export interface SpikePlanItem {
  find: SpikeFind;
  decision: SpikeDecision;
  /** Бік угоди; null, якщо бік заборонений налаштуванням або рішення не «взято». */
  side: Side | null;
  /** Вік стрибка на момент рішення, хв. */
  ageMin: number;
}

/**
 * Розподіл знайдених стрибків по місцях. Сильніші (за обсягом) ідуть першими: місць менше, ніж
 * стрибків у буремний день, і вибір «хто саме» має бути відтворюваним, а не випадковим.
 *
 * `openSymbols` — монети, у яких позиція вже відкрита: друга позиція по тій самій монеті була б тією
 * самою ставкою двічі. `cooldownUntil` — до якого часу монета на паузі після ВЗЯТОЇ угоди.
 */
export function planSpikes(
  finds: SpikeFind[],
  rules: SpikeRules,
  opts: { open: number; maxPositions: number; openSymbols: Set<string>; cooldownUntil: Map<string, number>; enabled: boolean; now: number },
): SpikePlanItem[] {
  const sorted = [...finds].sort((a, b) => b.volMult - a.volMult || a.symbol.localeCompare(b.symbol));
  let taken = 0;
  return sorted.map((find) => {
    const ageMin = Number(((opts.now - find.at) / 60_000).toFixed(1));
    const side: Side | null =
      rules.direction === "momentum" ? find.moveSide : find.moveSide === "long" ? "short" : "long";
    const allowed = side !== null && (rules.sides === "both" || rules.sides === side);
    let decision: SpikeDecision;
    if (!opts.enabled) decision = "disabled";
    else if (ageMin > rules.maxAgeMin) decision = "stale";
    else if (!allowed) decision = "no_side";
    else if (!(find.lastPrice > 0)) decision = "no_candles";
    else if (opts.openSymbols.has(find.symbol)) decision = "cooldown";
    else if ((opts.cooldownUntil.get(find.symbol) ?? 0) > opts.now) decision = "cooldown";
    else if (opts.open + taken >= opts.maxPositions) decision = "no_slot";
    else {
      decision = "traded";
      taken++;
    }
    return { find, decision, side: decision === "traded" ? side : null, ageMin };
  });
}

/** Докуди монета на паузі після взятої угоди. */
export const cooldownEnd = (takenAt: number, rules: Pick<SpikeRules, "cooldownHours">) => takenAt + rules.cooldownHours * HOUR;
