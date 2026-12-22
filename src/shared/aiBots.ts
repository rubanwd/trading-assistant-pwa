/**
 * Родина «AI-ботів»: той самий конвеєр ідеї скану (бал коду → вибір агента → облік за свічками),
 * але з різними правилами й різним промптом. Перший із них — AI Analyst (`ai`), той, що працює з листопада;
 * три нові додано на прохання користувача після розбору першого місяця форвард-тесту.
 *
 * Чому саме такі троє — коротко (повні числа в AI_BACKTEST і в коментарях до AI_DEFAULTS):
 * живий місяць показав, що ціль 2R беруть лише 14% ідей, а 56R з 67R принесли закриття за часом —
 * тобто гроші робить не влучання в ціль, а дрейф ціни за горизонт. Бектест 2023-11 — 2026-11 це підтвердив:
 * далека ціль і довший горизонт піднімають середнє в рази, а всі спроби «вгадувати краще» (бал 90+,
 * лімітка на відкаті, сито настрою ринку) на тестовому періоді нічого не дали.
 */

import type { PickEntryMode, PickNeutral, PickRegime, PickStyle } from "../worker/pick";

/** Ідентифікатори. `ai` — наявний AI Analyst, його правила й ключі (`pick_*`) не чіпаються. */
export const AI_BOT_IDS = ["ai", "aim", "ais", "aiw"] as const;
export type AiBotId = (typeof AI_BOT_IDS)[number];
export const isAiBot = (v: unknown): v is AiBotId => typeof v === "string" && (AI_BOT_IDS as readonly string[]).includes(v);

/** Нові боти родини: ті, у кого є власний набір ключів і власний агент. */
export const AI_EXTRA_IDS = ["aim", "ais", "aiw"] as const;
export type AiExtraId = (typeof AI_EXTRA_IDS)[number];
export const isAiExtra = (v: unknown): v is AiExtraId => typeof v === "string" && (AI_EXTRA_IDS as readonly string[]).includes(v);

/** Правила ідеї: усе, чим боти родини відрізняються один від одного. */
export interface AiBotConfig {
  /** Стиль балу: short — напрямок «на зараз» (1h/15m), swing — за трендом 1d і 4h. */
  style: PickStyle;
  /** Фільтр імпульсу: RSI 1h у бік угоди не нижче цього; 0 — вимкнено. */
  minRsi1h: number;
  /** Ціль у R від входу. */
  targetR: number;
  /** Стоп: кількість ATR і таймфрейм ATR. */
  stopAtr: number;
  stopTf: "1h" | "4h";
  /** Скільки годин ідея живе: після цього код закриває її за ціною ринку. */
  horizonHours: number;
  /** Як входити: market — за ринком, pullback — лише лімітка на відкаті, auto — лімітка, якщо є опора. */
  entry: PickEntryMode;
  /** Сито настрою ринку й бік, дозволений у змішаному ринку. */
  regime: PickRegime;
  neutral: PickNeutral;
  /** Нижня межа балу технічного аналізу; 0 — вимкнено. */
  minScore: number;
}

export const AI_STYLES = ["short", "swing"] as const;
export const AI_ENTRIES = ["market", "pullback", "auto"] as const;
export const AI_REGIMES = ["off", "market"] as const;
export const AI_NEUTRALS = ["long", "short", "both", "none"] as const;
export const AI_STOP_TFS = ["1h", "4h"] as const;

/** Межі числових полів: перевіряються і в API налаштувань, і при читанні з бази. */
export const AI_LIMITS: Record<"minRsi1h" | "targetR" | "stopAtr" | "horizonHours" | "minScore", { min: number; max: number; integer?: boolean }> = {
  minRsi1h: { min: 0, max: 90 },
  targetR: { min: 0.5, max: 6 },
  stopAtr: { min: 0.5, max: 4 },
  horizonHours: { min: 4, max: 168 },
  minScore: { min: 0, max: 100, integer: true },
};

/** Ключі налаштувань одного бота родини: той самий набір полів із власним префіксом. */
export const aiBotKeys = (prefix: string): Record<keyof AiBotConfig | "enabled", string> => ({
  enabled: `${prefix}_enabled`,
  style: `${prefix}_style`,
  minRsi1h: `${prefix}_min_rsi_1h`,
  targetR: `${prefix}_target_r`,
  stopAtr: `${prefix}_stop_atr`,
  stopTf: `${prefix}_stop_tf`,
  horizonHours: `${prefix}_horizon_hours`,
  entry: `${prefix}_entry`,
  regime: `${prefix}_regime`,
  neutral: `${prefix}_neutral`,
  minScore: `${prefix}_min_score`,
});

export const AI_KEYS_BY_BOT: Record<AiExtraId, Record<keyof AiBotConfig | "enabled", string>> = {
  aim: aiBotKeys("aim"),
  ais: aiBotKeys("ais"),
  aiw: aiBotKeys("aiw"),
};

/**
 * Правила AI Analyst у тих самих полях: він читає власні ключі (`pick_style`, `pick_min_rsi_1h`,
 * `pick_horizon_hours`), а решта в нього стартова. Тут вони зібрані, щоб усі чотири боти йшли одним кодом.
 */
export const AI_ANALYST_KEYS: Record<keyof AiBotConfig | "enabled", string> = {
  enabled: "pick_enabled",
  style: "pick_style",
  minRsi1h: "pick_min_rsi_1h",
  targetR: "pick_target_r",
  stopAtr: "pick_stop_atr",
  stopTf: "pick_stop_tf",
  horizonHours: "pick_horizon_hours",
  entry: "pick_entry",
  regime: "pick_regime",
  neutral: "pick_neutral",
  minScore: "pick_min_score",
};

export const aiKeys = (id: AiBotId): Record<keyof AiBotConfig | "enabled", string> => (id === "ai" ? AI_ANALYST_KEYS : AI_KEYS_BY_BOT[id]);

/** Правила AI Analyst: те, з чим він працює з 17.11.2026. Нові боти від них відштовхуються. */
export const AI_ANALYST_RULES: AiBotConfig = {
  style: "swing",
  minRsi1h: 65,
  targetR: 2,
  stopAtr: 1.5,
  stopTf: "4h",
  horizonHours: 24,
  entry: "auto",
  regime: "off",
  neutral: "both",
  minScore: 0,
};

/**
 * Стартові правила трьох нових ботів. Усі троє — та сама база (бал коду, вибір агента, облік за свічками 1h)
 * і одна й та сама зміна геометрії, яку показав бектест 2023-11 — 2026-11: ціль 3R замість 2R і горизонт 48 год
 * замість 24. Решта — те, чим вони відрізняються один від одного.
 *
 * Чому ціль далі, а горизонт довший. Живий місяць: ціль 2R узяли 14% ідей, тейки дали +95R, стопи −84R,
 * тобто з «влучань» вийшло +11R, а решту +56R принесли закриття за часом. Гроші робить дрейф ціни за горизонт,
 * а не влучання в ціль, тож ціль має стояти там, куди дрейф доносить, а горизонт — давати йому час.
 * Бектест це підтвердив на всіх 15 монетах за три роки (середнє R на ідею, усе / навчання до 2025-07 / тест):
 *   горизонт 24 → 48 год при тій самій цілі 2R: +0.030 / +0.042 / +0.017 → +0.046 / +0.072 / +0.017;
 *   ціль 2R → 3R при горизонті 48:              +0.046 → +0.098 (з RSI 70), і +0.054 з широким стопом.
 * Сито настрою ринку (те, що врятувало контртрендових ботів) тут майже нічого не дає: +0.126 проти +0.135
 * у ais, бо бал уже враховує настрій. Лімітка на відкаті в бектесті гірша за вхід за ринком (−0.013 без фільтра
 * імпульсу), хоча на живому місяці була найкращою — місяць замалий, тож беремо бектест.
 */
export const AI_DEFAULTS: Record<AiExtraId, AiBotConfig> = {
  /**
   * AI Momentum: головний варіант сітки. Поріг імпульсу 70 замість 65, ціль 3R, горизонт 48 год.
   * Бектест: 3.8 ідеї на добу, +0.098R (навчання +0.146, тест +0.042), разом 423R, просадка 130R,
   * ціль беруть 14%, +1R проходять 48%. Поріг на плато, не на вершині: 68 / 70 / 72 → +0.079 / +0.098 / +0.134,
   * але 80 вже −0.048 на тесті. Ціль теж на плато: 2.5 / 3 / 4 → +0.084 / +0.098 / +0.098.
   */
  aim: { ...AI_ANALYST_RULES, minRsi1h: 70, targetR: 3, horizonHours: 48, entry: "market" },
  /**
   * AI Select: той самий набір, але бере лише найсильніший імпульс (RSI 1h ≥ 75) — 2.2 ідеї на добу замість 3.8.
   * Бектест: +0.135R (навчання +0.224, тест +0.033), разом 327R, просадка 88R — найменша з трьох.
   * Різниця з aim не в геометрії, а в кількості: це перевірка, чи варта вибірковість утраченої частоти.
   * Поріг 80 перевірено й відкинуто: 0.9 ідеї на добу й −0.048R на тесті.
   */
  ais: { ...AI_ANALYST_RULES, minRsi1h: 75, targetR: 3, horizonHours: 48, entry: "market" },
  /**
   * AI Wide: протилежний хід — поріг імпульсу лишається 65, зате стоп широкий (2.5 ATR 4h замість 1.5),
   * тож випадкові коливання його не чіпають. Ціль 3R від ширшого стопа стоїть за 7.5 ATR, тож її беруть лише 4%
   * ідей: майже все закриває час, і саме цього від бота й чекають. Бектест: 4.9 ідеї на добу, +0.054R
   * (навчання +0.074, тест +0.030), разом 299R, просадка 113R; за місяцями це найрівніший із трьох
   * (найгірший місяць −0.41R проти −0.56R в aim і −0.61R в ais). Стоп на плато: 2 / 2.5 / 3 ATR → +0.062 / +0.054 / +0.046.
   */
  aiw: { ...AI_ANALYST_RULES, minRsi1h: 65, stopAtr: 2.5, targetR: 3, horizonHours: 48, entry: "market" },
};

/** Про що агент дає ймовірність: target — ціль раніше за стоп; hit — ціна пройде +1R раніше за стоп. */
export type AiAsk = "target" | "hit";

export interface AiBotInfo {
  id: AiBotId;
  name: string;
  /** Короткий опис для картки в застосунку. */
  summary: string;
  /** Одне речення про те, чим цей бот відрізняється від AI Analyst. */
  edge: string;
  /** Про що агент оцінює ймовірність і яка базова частота цієї події в бектесті (0..1). */
  ask: AiAsk;
  baseRate: number;
}

export const AI_BOTS: AiBotInfo[] = [
  {
    id: "ai",
    name: "AI Analyst",
    summary:
      "Радар асистента: щопівгодини сканує список інструментів, шукає пробій 4h у бік тренду й дає одну ідею скану — її показують, лише коли агент вибрав один із варіантів коду. Це не ордер, а пропозиція: угоду відкриваєш ти сам.",
    edge: "Перший і найстарший: ціль 2R, горизонт 24 год, поріг імпульсу RSI 1h ≥ 65.",
    ask: "target",
    baseRate: 0.15,
  },
  {
    id: "aim",
    name: "AI Momentum",
    summary:
      "Той самий радар, але бере лише сильний імпульс (RSI 1h ≥ 70), ставить ціль за 3R і дає ідеї дві доби замість однієї. Ідея — не вгадати розворот, а встигнути за рухом, який уже почався. Угоду відкриваєш ти сам.",
    edge: "Сильніший імпульс, ціль 3R і горизонт 48 год: у бектесті +0.098R на ідею проти +0.030R у AI Analyst.",
    ask: "target",
    baseRate: 0.14,
  },
  {
    id: "ais",
    name: "AI Select",
    summary:
      "Найвибагливіший із родини: та сама геометрія, що в AI Momentum, але поріг імпульсу RSI 1h ≥ 75, тож ідей удвічі менше — приблизно дві на добу. Перевіряє, чи варта вибірковість утраченої частоти. Угоду відкриваєш ти сам.",
    edge: "Лише найсильніший імпульс: 2.2 ідеї на добу, найменша просадка в бектесті (88R).",
    ask: "target",
    baseRate: 0.16,
  },
  {
    id: "aiw",
    name: "AI Wide",
    summary:
      "Протилежний підхід: звичайний поріг імпульсу, зате широкий стоп (2.5 ATR 4h), щоб випадкові коливання не вибивали з позиції. Ціль стоїть далеко й спрацьовує рідко — більшість ідей закриває час. Угоду відкриваєш ти сам.",
    edge: "Широкий стоп і ставка на дрейф за 48 год: найрівніший за місяцями, ціль беруть лише 4% ідей.",
    ask: "hit",
    baseRate: 0.32,
  },
];

export const aiBotInfo = (id: AiBotId): AiBotInfo => AI_BOTS.find((b) => b.id === id)!;

/** Правила бота з рядків settings; бракує чогось або значення поза межами — береться стартове. */
export function aiConfig(id: AiBotId, values: Record<string, unknown>): AiBotConfig {
  const keys = aiKeys(id);
  const out = { ...(id === "ai" ? AI_ANALYST_RULES : AI_DEFAULTS[id]) };
  for (const [field, l] of Object.entries(AI_LIMITS) as [keyof typeof AI_LIMITS, { min: number; max: number; integer?: boolean }][]) {
    const v = values[keys[field]];
    if (typeof v === "number" && Number.isFinite(v) && v >= l.min && v <= l.max && (!l.integer || Number.isInteger(v))) out[field] = v;
  }
  const pick = <T extends string>(field: keyof AiBotConfig, allowed: readonly T[]): T | null => {
    const v = values[keys[field]];
    return typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : null;
  };
  out.style = pick("style", AI_STYLES) ?? out.style;
  out.entry = pick("entry", AI_ENTRIES) ?? out.entry;
  out.regime = pick("regime", AI_REGIMES) ?? out.regime;
  out.neutral = pick("neutral", AI_NEUTRALS) ?? out.neutral;
  out.stopTf = pick("stopTf", AI_STOP_TFS) ?? out.stopTf;
  return out;
}

/** Чи ввімкнений бот родини: у AI Analyst це `pick_enabled`, у решти — власний ключ. */
export const aiEnabled = (id: AiBotId, values: Record<string, unknown>): boolean => values[aiKeys(id).enabled] !== "off";

/**
 * Підсумок бектесту 2023-11 — 2026-11 на 15 монетах стартового списку, без моделі (бере найкращий варіант коду),
 * після комісій, крок скану 30 хв, навчання до 2025-07, тест після. Показується на сторінці бота.
 * Модель у бектесті не брала участі: на живому місяці її вибір додавав приблизно +0.4R на ідею
 * (вибрані +0.37R проти −0.21R у відхилених), але це п'ять тижнів, тож у числа нижче це не закладено.
 *
 * Головне застереження до всіх трьох: за три роки довірчий інтервал середнього не накриває нуль,
 * але за останні 12 місяців окремо — накриває в кожного (aim +0.041R, ДІ −0.029…+0.111; ais +0.030R,
 * ДІ −0.064…+0.124; aiw +0.019R, ДІ −0.023…+0.062). Тобто перевага виміряна на всій вибірці, а не на
 * свіжому ринку, і чекати від них варто ближче до нуля, ніж до середнього за три роки.
 * Місяці в них спільні: усі троє програють в ті самі місяці (2024-03, 2026-04, 2026-07, 2026-10),
 * тож три боти поруч — це не три незалежні ставки, а одна й та сама з різною гучністю.
 */
export interface AiBacktest {
  /** Ідей на добу на 15 монетах. */
  perDay: number;
  /** Середнє R на ідею: усе, навчання (до 2025-07), тест (після). */
  avgR: number;
  trainR: number;
  testR: number;
  /** 95% довірчий інтервал середнього за весь період. */
  ci: [number, number];
  /** Середнє R і його ДІ за останні 12 місяців окремо (2025-11 — 2026-11): найсуворіша перевірка. */
  lastYearR: number;
  lastYearCi: [number, number];
  totalR: number;
  drawdownR: number;
  /** Частка ідей, що дійшли до цілі, і що пройшли +1R. */
  targetRate: number;
  hitRate: number;
  note: string;
}

export const AI_BACKTEST: Record<AiBotId, AiBacktest> = {
  ai: {
    perDay: 7.3, avgR: 0.03, trainR: 0.042, testR: 0.017, ci: [0.005, 0.055], lastYearR: 0.018, lastYearCi: [-0.021, 0.056],
    totalR: 249.5, drawdownR: 153.7, targetRate: 0.15, hitRate: 0.38,
    note: "Поточні правила: ціль 2R, горизонт 24 год. Решта родини — спроби зробити краще на тій самій базі.",
  },
  aim: {
    perDay: 3.8, avgR: 0.098, trainR: 0.146, testR: 0.042, ci: [0.055, 0.141], lastYearR: 0.041, lastYearCi: [-0.029, 0.111],
    totalR: 422.8, drawdownR: 129.8, targetRate: 0.14, hitRate: 0.48,
    note: "Найкраще середнє серед варіантів із пристойною частотою. Поріг RSI і ціль узято з середини плато, а не з вершини сітки.",
  },
  ais: {
    perDay: 2.2, avgR: 0.135, trainR: 0.224, testR: 0.033, ci: [0.075, 0.194], lastYearR: 0.03, lastYearCi: [-0.064, 0.124],
    totalR: 327.3, drawdownR: 88.3, targetRate: 0.16, hitRate: 0.51,
    note: "Найвище середнє й найменша просадка, але на тесті перевага вчетверо менша, ніж на навчанні: вибірковість легко переплутати з підгонкою.",
  },
  aiw: {
    perDay: 4.9, avgR: 0.054, trainR: 0.074, testR: 0.03, ci: [0.027, 0.08], lastYearR: 0.019, lastYearCi: [-0.023, 0.062],
    totalR: 298.9, drawdownR: 112.6, targetRate: 0.04, hitRate: 0.32,
    note: "Найменша різниця між навчанням і тестом із трьох і найрівніші місяці. Ціль спрацьовує рідко: 96% ідей закриває час.",
  },
};
