/**
 * Агент `event`: останнє слово про подію, яку код уже визнав придатною.
 *
 * Модель НЕ бачить заголовка. Новина доходить до неї лише полями сортувальника (категорія, вплив, тон,
 * релевантність), а оголошення біржі — своїм типом із переліку. Решта входу — числа, які порахував код:
 * наскільки ринок уже відреагував, скільки часу минуло, яка геометрія угоди.
 *
 * Модель не змінює рівнів і не вибирає розміру: вона відповідає на одне питання —
 * чи варто брати цю угоду і яка ймовірність дійти до цілі раніше за стоп.
 */

import type { Side } from "../../shared/risk";
import type { AnnounceType } from "./sources";

/**
 * Базова частота «позиція закрилась у плюсі» для цих правил, %. Якір шкали: без неї модель обіцяє
 * «десь половину» на будь-що. 50% — з бектесту цінового відпечатка (npm run backtest:event, 990 угод),
 * а не з живих подій: живих даних поки немає, і після 100 закритих угод це треба перелічити.
 *
 * Питання саме про «у плюсі», а не про тейк: тейк (2R) брали лише 11% угод, більшість закривав час,
 * тож ймовірність дійти до цілі була б майже завжди малою й нічого не розрізняла б.
 */
export const EVENT_WIN_BASE_RATE = 50;

/** Чому модель вирішила так: перелік, щоб причину можна було порахувати в статистиці. */
export const EVENT_REASONS = [
  "strong_confirmation",
  "event_matches_direction",
  "weak_confirmation",
  "move_exhausted",
  "event_stale",
  "event_priced_in",
  "regime_against",
  "low_impact_event",
  "other",
] as const;
export type EventReason = (typeof EVENT_REASONS)[number];

export interface EventReviewArgs {
  symbol: string;
  kind: "announce" | "news";
  announceType: AnnounceType | null;
  /** Поля сортувальника; null для оголошень біржі. */
  news: { category: string; impact: string; sentiment: string; relevance: number } | null;
  /** Скільки хвилин минуло від публікації події. */
  ageMin: number;
  /**
   * Реакція ціни після події, порахована кодом: `movePct`, `moveSigma` і `volMult` — свічка сплеску
   * (та сама, яку міряє бектест), `sinceEventPct` — увесь рух від моменту події до входу.
   */
  reaction: { movePct: number; moveSigma: number; volMult: number; sinceEventPct: number };
  /** Геометрія угоди від коду. */
  trade: { side: Side; stopPct: number; targetR: number; maxHoldHours: number };
  /** Ринок навколо, з тих самих свічок 1h, які крок уже взяв. */
  market: {
    /** Частка свічок вікна з ATR не вищим за поточний: 0.9 — ринок уже розгойданий. */
    atrRank: number | null;
    /** Тренд монети на 1h: ціна проти EMA20 і EMA50. */
    coinTrend1h: "up" | "down" | "range" | null;
  };
}

/** Вхід для моделі: лише числа й значення з переліків. Сирого тексту тут немає. */
export function eventReviewInput(a: EventReviewArgs) {
  return {
    symbol: a.symbol,
    event: {
      kind: a.kind,
      announcement_type: a.announceType,
      category: a.news?.category ?? null,
      impact: a.news?.impact ?? null,
      sentiment: a.news?.sentiment ?? null,
      relevance: a.news?.relevance ?? null,
      age_minutes: a.ageMin,
    },
    price_reaction: {
      move_pct: Number(a.reaction.movePct.toFixed(2)),
      move_in_typical_candles: Number(a.reaction.moveSigma.toFixed(1)),
      volume_vs_normal: Number(a.reaction.volMult.toFixed(1)),
      move_since_event_pct: Number(a.reaction.sinceEventPct.toFixed(2)),
    },
    trade: {
      side: a.trade.side,
      stop_distance_pct: Number(a.trade.stopPct.toFixed(2)),
      target_r: a.trade.targetR,
      max_hold_hours: a.trade.maxHoldHours,
    },
    market: { atr_rank: a.market.atrRank, coin_trend_1h: a.market.coinTrend1h },
    win_base_rate_pct: EVENT_WIN_BASE_RATE,
  };
}

export const EVENT_SYSTEM = `Ти оцінюєш угоду на події для трейдера безстрокових контрактів. Торгівля паперова.
На вході JSON: подія (оголошення біржі або поля новини від сортувальника), реакція ціни після неї та геометрія угоди.
Самого заголовка ти не бачиш і не маєш його просити: новина вже перетворена на поля.
Усі рівні, стоп і ціль порахував код. Не пропонуй інших рівнів, не називай розміру позиції, не змінюй напряму.

Що означають поля реакції (перші три — про свічку сплеску, ту саму, на якій код побачив реакцію):
- move_pct — рух цієї свічки у відсотках;
- move_in_typical_candles — цей рух у типових рухах свічки для цієї монети (скільки це «сигм»);
- volume_vs_normal — обсяг цієї свічки проти звичайного;
- move_since_event_pct — увесь рух від моменту події до входу: саме стільки ціна вже пройшла без тебе.
Код уже перевірив, що реакція проходить пороги, і що напрям угоди збігається з напрямом реакції.

Головне питання: цей рух уже закінчився чи має продовження. Наївні аргументи «новина хороша, тому ціна зросте»
тут не працюють: ринок уже відреагував, і бот входить після реакції.
Ознаки проти угоди: подія стара (age_minutes велике), ціна вже пройшла більшу частину руху
(move_since_event_pct помітно більший за move_pct), рух уже дуже великий (move_in_typical_candles високе
при малому volume_vs_normal), подія дрібна або давно відома ринку, тренд монети проти угоди,
atr_rank близький до 1 (ринок уже розгойданий, і стоп від ATR стоїть широко).
Ознаки за угоду: свіжа подія з першоджерела, обсяг явно вищий за звичайний, рух помірний, тренд монети за угоду.

З бектесту цих правил: чим вищий volume_vs_normal, тим краще продовження — звичайний ривок обсягу
переваги не дає, а виняткові (десятки разів до норми) дають. move_in_typical_candles, навпаки, корисний
лише помірний: найсильніші рухи частіше відкочуються.

probability_pct — ціле від 10 до 90: імовірність, що позиція закриється в плюсі після комісій.
Тейк беруть лише близько десятої частини угод, більшість закриває час (max_hold_hours), тож питання саме
про плюс на виході, а не про дохід до цілі.
Шкала прив'язана до базової частоти: у бектесті цих правил у плюсі закрились win_base_rate_pct відсотків угод,
тож звичайна угода без особливостей — це приблизно win_base_rate_pct. Відходь від неї лише за конкретну
ознаку, яку називаєш у note.

Поверни:
- verdict: trade, якщо угоду варто взяти; skip, якщо ні.
- probability_pct: твоя ймовірність.
- reason: головна причина вердикту значенням з переліку.
- note: одне коротке речення українською, чому саме так.`;

export const EVENT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["verdict", "probability_pct", "reason", "note"],
  properties: {
    verdict: { type: "string", enum: ["trade", "skip"] },
    probability_pct: { type: "integer" },
    reason: { type: "string", enum: [...EVENT_REASONS] },
    note: { type: "string" },
  },
} as const;

export interface EventVerdict {
  verdict: "trade" | "skip";
  probabilityPct: number;
  reason: EventReason;
  note: string;
}

/** Межі ймовірності: та сама шкала, що в промпті. Код не довіряє відповіді на слово. */
export const EVENT_PROB_RANGE: [number, number] = [10, 90];

/** Перевірка відповіді кодом: вердикт із переліку, ймовірність у межах, нотатка обрізана. */
export function sanitizeEventVerdict(raw: unknown): EventVerdict | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || (r.verdict !== "trade" && r.verdict !== "skip")) return null;
  const prob = typeof r.probability_pct === "number" && Number.isFinite(r.probability_pct) ? r.probability_pct : null;
  if (prob === null) return null;
  const [lo, hi] = EVENT_PROB_RANGE;
  return {
    verdict: r.verdict,
    probabilityPct: Math.min(hi, Math.max(lo, Math.round(prob))),
    reason: (EVENT_REASONS as readonly string[]).includes(r.reason as string) ? (r.reason as EventReason) : "other",
    note: typeof r.note === "string" ? r.note.replace(/\s+/g, " ").trim().slice(0, 300) : "",
  };
}
