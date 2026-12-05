import type { Desk } from "./desk";

/**
 * Боти: стратегії, що самі «виставляють» ордери за правилами коду й ведуть облік кожного.
 * Поки це паперова торгівля на публічних даних Bybit: ордери не йдуть на біржу, виконання рахує код за свічками.
 */

export const BOT_IDS = ["hvt", "hvb", "c2010", "carry", "trend", "vp", "ctr"] as const;
export type BotId = (typeof BOT_IDS)[number];
export const isBotId = (v: unknown): v is BotId => typeof v === "string" && (BOT_IDS as readonly string[]).includes(v);

/** Боти «труби» (High Value Tube і High Value Breakout): щогодинні ордери на найрухливіших монетах топ-20. */
export const TUBE_BOT_IDS = ["hvt", "hvb"] as const;
export type TubeBotId = (typeof TUBE_BOT_IDS)[number];
export const isTubeBot = (v: unknown): v is TubeBotId => typeof v === "string" && (TUBE_BOT_IDS as readonly string[]).includes(v);

/**
 * fade — лімітки на відстані від ціни ловлять різкий рух і виходять на відкаті (High Value Tube);
 * breakout — стоп-ордери на тій самій відстані входять у бік руху, коли ціна її проходить (High Value Breakout);
 * channel — денний пробій каналу з підтягуванням стопа за коротшим каналом, без тейка (Channel 20/10);
 * carry — спот у лонг і шорт контракту на той самий обсяг, дохід — фандинг (Funding Carry);
 * trend — лонг монет вище денної середньої з частками за волатильністю (Trend Basket);
 * profile — рівні з горизонтального профілю обсягу: краї зони вартості й POC (Volume Profile);
 * counter — лімітки проти тренду на рівнях обсягу, одна позиція з плечем, добір на просадці (Counter Trend).
 */
export type BotMode = "fade" | "breakout" | "channel" | "carry" | "trend" | "profile" | "counter";

export interface BotInfo {
  id: BotId;
  name: string;
  desk: Desk;
  mode: BotMode;
  /** Одне речення для списку ботів. */
  summary: string;
}

export const BOTS: BotInfo[] = [
  {
    id: "hvt",
    name: "High Value Tube",
    desk: "crypto",
    mode: "fade",
    summary: "Щогодини бере 3 найрухливіші з топ-20 монет Bybit і ставить лімітки на краях «труби» навколо ціни: ловить різкий рух і виходить на відкаті.",
  },
  {
    id: "hvb",
    name: "High Value Breakout",
    desk: "crypto",
    mode: "breakout",
    summary: "Ті самі 3 найрухливіші монети, але навпаки: стоп-ордери над і під ціною входять у бік різкого руху, коли ціна проходить край «труби», і забирають продовження.",
  },
  {
    id: "c2010",
    name: "Channel 20/10",
    desk: "crypto",
    mode: "channel",
    summary: "BTC на денних свічках: вхід за ринком, коли доба закрилась вище максимуму чи нижче мінімуму попередніх 20 днів; стоп за 10-денним каналом щодня підтягується, тейка немає. Одна позиція.",
  },
  {
    id: "carry",
    name: "Funding Carry",
    desk: "crypto",
    mode: "carry",
    summary: "Купує монету на споті й шортить контракт на той самий обсяг: ціна гаситься, а бот отримує фандинг. Раз на добу входить у монети топ-20 з фандингом від 20% річних і виходить, коли він падає нижче 5%. До 5 позицій.",
  },
  {
    id: "trend",
    name: "Trend Basket",
    desk: "crypto",
    mode: "trend",
    summary: "Десять найбільших монет: раз на добу лонг тих, що закрились вище 50-денної середньої, решта без позиції. Частка кожної — за її волатильністю, щоб усі ризикували порівну; разом не більше капіталу, без плеча.",
  },
  {
    id: "vp",
    name: "Volume Profile",
    desk: "crypto",
    mode: "profile",
    summary: "Горизонтальний профіль обсягу за 10 діб: межі зони, де наторгували 70% обсягу. Щогодини стоп-ордери за цими межами входять у бік виходу з зони — за нею торгували мало, і ціна проходить її швидко. Стоп 2 ATR, тейк 3R.",
  },
  {
    id: "ctr",
    name: "Counter Trend",
    desk: "crypto",
    mode: "counter",
    summary:
      "Капітал ділиться на 4 частини. Щогодини 4 найрухливіші монети з топ-50 отримують по лімітці проти тренду — на рівні, де наторгували найбільше обсягу. Стартово бот бере лише лонги: купує падіння, а ривки вгору не продає. Перша лімітка, що виконалась, скасовує решту: позиція одна, з плечем, тейк 10% і стоп 25% від суми позиції. На просадці бот один раз добирає, щоб вийти майже в нуль; у плюсі виходить за ринком через добу.",
  },
];

export const botInfo = (id: BotId): BotInfo => BOTS.find((b) => b.id === id)!;

/**
 * Стартовий список бота, якщо CoinGecko недоступний: топ-20 за капіталізацією на листопад 2026
 * без стейблкоїнів, золота й обгорток, з контрактом на Bybit і Binance. Ним же користується бектест.
 */
export const TUBE_FALLBACK = [
  "BTCUSDT", "ETHUSDT", "BNBUSDT", "XRPUSDT", "SOLUSDT", "TRXUSDT", "HYPEUSDT", "ZECUSDT", "XMRUSDT", "DOGEUSDT",
  "LINKUSDT", "ADAUSDT", "XLMUSDT", "BCHUSDT", "NEARUSDT", "LTCUSDT", "AVAXUSDT", "UNIUSDT", "SUIUSDT", "HBARUSDT",
];

/**
 * Ще 30 відомих монет з безстроковим USDT-контрактом на Bybit — продовження стартового списку для ботів,
 * яким потрібно більше ніж топ-20 (Counter Trend бере топ-50). Порядок приблизний: це запасний список на випадок,
 * коли CoinGecko недоступний, а не рейтинг капіталізації.
 */
export const BOT_FALLBACK_EXTRA = [
  "DOTUSDT", "AAVEUSDT", "TAOUSDT", "APTUSDT", "ARBUSDT", "OPUSDT", "ETCUSDT", "ATOMUSDT", "FILUSDT", "ICPUSDT",
  "INJUSDT", "TIAUSDT", "SEIUSDT", "STXUSDT", "IMXUSDT", "GRTUSDT", "ALGOUSDT", "VETUSDT", "FETUSDT", "LDOUSDT",
  "CRVUSDT", "SANDUSDT", "THETAUSDT", "WLDUSDT", "KASUSDT", "ONDOUSDT", "PYTHUSDT", "JUPUSDT", "DYDXUSDT", "ENAUSDT",
];

/** Стартовий список ботів на всю глибину, яку вони можуть попросити (до 50 монет). */
export const BOT_FALLBACK = [...TUBE_FALLBACK, ...BOT_FALLBACK_EXTRA];

/** Що з двох ордерів ставиться ближче до ціни, коли ринок має напрямок. */
export type TubeBiasSide = "counter" | "trend" | "off";
export const TUBE_BIAS_SIDES: TubeBiasSide[] = ["counter", "trend", "off"];

/** Налаштування бота High Value Tube. Однакові для рушія й бектесту. */
export interface TubeConfig {
  /** Скільки монет з найбільшою капіталізацією в списку бота. */
  topN: number;
  /** Скільки найрухливіших монет бере кожна година. */
  pickN: number;
  /** Відстань дальнього ордера від ціни, ATR(14) 1h. */
  entryAtr: number;
  /** У скільки разів ближчий ордер ближче за дальній, коли ринок має напрямок. */
  biasRatio: number;
  /**
   * counter: ближче ордер проти ринку (бичачий ринок — шорт удвічі ближче за лонг, ведмежий — навпаки), як задано;
   * trend: ближче ордер за ринком; off: обидва на однаковій відстані.
   */
  biasSide: TubeBiasSide;
  /** Стоп за входом, ATR(14) 1h. */
  stopAtr: number;
  /** Тейк-профіт, R (частки ризику до стопа). */
  targetR: number;
  /** Стоп не ближче, % від входу: на ближчому комісії з'їдають надто велику частку R. */
  minStopPct: number;
  /** Позиція закривається за ринком, якщо за цей час не дійшла ні до тейка, ні до стопа. */
  maxHoldHours: number;
  /** Відкритих позицій разом із новими ордерами не більше. */
  maxPositions: number;
  /**
   * Лише ордер у бік руху монети: ціна вище EMA20 1h — лише лонг, нижче — лише шорт.
   * Для ліміток це купівля відкату в русі, для стоп-ордерів — вхід у продовження.
   */
  trendOnly: boolean;
  /** Без нових ордерів, коли ринок без напрямку (не бичачий і не ведмежий). */
  skipNeutral: boolean;
}

/** Стартові значення: підібрані бектестом на 2023-11 — 2025-10 і перевірені на 2025-11 — 2026-10 (див. README). */
export const BOT_DEFAULTS: Record<TubeBotId, TubeConfig> = {
  hvt: {
    topN: 20,
    pickN: 3,
    entryAtr: 1,
    biasRatio: 2,
    biasSide: "counter",
    stopAtr: 3,
    targetR: 0.5,
    minStopPct: 0.5,
    maxHoldHours: 12,
    maxPositions: 6,
    trendOnly: true,
    skipNeutral: true,
  },
  hvb: {
    topN: 20,
    pickN: 3,
    entryAtr: 2,
    biasRatio: 2,
    biasSide: "off",
    stopAtr: 3,
    targetR: 3,
    minStopPct: 0.5,
    maxHoldHours: 12,
    maxPositions: 6,
    trendOnly: false,
    skipNeutral: false,
  },
};
export const TUBE_DEFAULTS = BOT_DEFAULTS.hvt;

/** Префікс налаштувань бота: tube_* для High Value Tube, brk_* для High Value Breakout. */
export const BOT_PREFIX: Record<BotId, string> = { hvt: "tube", hvb: "brk", c2010: "chn", carry: "cry", trend: "trb", vp: "vp", ctr: "ctr" };

const FIELD_KEY: Record<keyof TubeConfig, string> = {
  topN: "top_n",
  pickN: "pick_n",
  entryAtr: "entry_atr",
  biasRatio: "bias_ratio",
  biasSide: "bias_side",
  stopAtr: "stop_atr",
  targetR: "target_r",
  minStopPct: "min_stop_pct",
  maxHoldHours: "max_hold_hours",
  maxPositions: "max_positions",
  trendOnly: "trend_only",
  skipNeutral: "skip_neutral",
};

/** Ключі налаштувань бота для кожного поля. */
export const botKeys = (id: TubeBotId): Record<keyof TubeConfig, string> =>
  Object.fromEntries(Object.entries(FIELD_KEY).map(([f, k]) => [f, `${BOT_PREFIX[id]}_${k}`])) as Record<keyof TubeConfig, string>;
/** Ключ «бот увімкнено»: on | off. */
export const botEnabledKey = (id: BotId) => `${BOT_PREFIX[id]}_enabled`;
export const TUBE_KEYS = botKeys("hvt");

/** Межі числових полів: те саме перевіряє схема налаштувань. */
type NumField = Exclude<keyof TubeConfig, "biasSide" | "trendOnly" | "skipNeutral">;
export const TUBE_LIMITS: Record<NumField, { min: number; max: number; integer?: boolean }> = {
  topN: { min: 5, max: 30, integer: true },
  pickN: { min: 1, max: 5, integer: true },
  entryAtr: { min: 0.5, max: 6 },
  biasRatio: { min: 1, max: 4 },
  stopAtr: { min: 0.5, max: 6 },
  targetR: { min: 0.3, max: 4 },
  minStopPct: { min: 0, max: 5 },
  maxHoldHours: { min: 1, max: 96 },
  maxPositions: { min: 1, max: 15, integer: true },
};

/** Налаштування бота з таблиці settings; непридатне значення замінюється стартовим. */
export function tubeConfig(values: Record<string, unknown>, id: TubeBotId = "hvt"): TubeConfig {
  const out = { ...BOT_DEFAULTS[id] };
  const keys = botKeys(id);
  for (const [field, limits] of Object.entries(TUBE_LIMITS) as [NumField, (typeof TUBE_LIMITS)[NumField]][]) {
    const v = values[keys[field]];
    if (typeof v === "number" && Number.isFinite(v) && v >= limits.min && v <= limits.max && (!limits.integer || Number.isInteger(v))) out[field] = v;
  }
  const side = values[keys.biasSide];
  if (TUBE_BIAS_SIDES.includes(side as TubeBiasSide)) out.biasSide = side as TubeBiasSide;
  for (const field of ["trendOnly", "skipNeutral"] as const) {
    const v = values[keys[field]];
    if (v === "on" || v === "off") out[field] = v === "on";
  }
  return out;
}

// ── Channel 20/10 ──────────────────────────────────────────────────────────

/** Налаштування бота Channel 20/10. Однакові для рушія й бектесту. */
export interface ChannelConfig {
  /** Контракт Bybit (linear USDT perpetual). Стратегія задумана для BTCUSDT. */
  symbol: string;
  /** Канал входу: найбільший High / найменший Low попередніх N завершених діб, без свічки сигналу. */
  entryDays: number;
  /** Канал стопа: найменший Low / найбільший High останніх N завершених діб, разом зі свічкою сигналу. */
  exitDays: number;
  /**
   * Скільки годин від початку доби UTC сигнал ще можна виконати. Рушій прокидається о :03 і :33;
   * якщо перший цикл нової доби запізнився більше, сигнал прострочений — заднім числом бот не входить.
   */
  entryWindowHours: number;
}

/** Стартові значення — правила стратегії 20/10. За бектестом їх не підбирали. */
export const CHANNEL_DEFAULTS: ChannelConfig = { symbol: "BTCUSDT", entryDays: 20, exitDays: 10, entryWindowHours: 2 };

type ChannelNum = Exclude<keyof ChannelConfig, "symbol">;
export const CHANNEL_LIMITS: Record<ChannelNum, { min: number; max: number; integer?: boolean }> = {
  entryDays: { min: 5, max: 100, integer: true },
  exitDays: { min: 2, max: 100, integer: true },
  entryWindowHours: { min: 1, max: 12 },
};

export const CHANNEL_KEYS: Record<keyof ChannelConfig, string> = {
  symbol: "chn_symbol",
  entryDays: "chn_entry_days",
  exitDays: "chn_exit_days",
  entryWindowHours: "chn_entry_window_hours",
};

const CHANNEL_SYMBOL = /^[A-Z0-9]{2,20}USDT$/;

/** Налаштування Channel 20/10 з таблиці settings; непридатне значення замінюється стартовим. */
export function channelConfig(values: Record<string, unknown>): ChannelConfig {
  const out = { ...CHANNEL_DEFAULTS };
  for (const [field, l] of Object.entries(CHANNEL_LIMITS) as [ChannelNum, (typeof CHANNEL_LIMITS)[ChannelNum]][]) {
    const v = values[CHANNEL_KEYS[field]];
    if (typeof v === "number" && Number.isFinite(v) && v >= l.min && v <= l.max && (!l.integer || Number.isInteger(v))) out[field] = v;
  }
  const sym = values[CHANNEL_KEYS.symbol];
  if (typeof sym === "string" && CHANNEL_SYMBOL.test(sym)) out.symbol = sym;
  return out;
}

// ── Імпульс між монетами ───────────────────────────────────────────────────

export type MomentumWeighting = "equal" | "vol";

/** Налаштування бота «Імпульс між монетами». Однакові для рушія й бектесту. */
export interface MomentumConfig {
  /** Скільки монет у списку (топ за капіталізацією в рушії, за обігом у бектесті). */
  topN: number;
  /** Доходність за скільки завершених діб ранжує монети. */
  lookbackDays: number;
  /** Монет у кожній стороні. */
  legs: number;
  /** equal — рівні частки; vol — частки обернено пропорційні волатильності за volDays діб. */
  weighting: MomentumWeighting;
  volDays: number;
}

/** Стартові значення вибрано до бектесту за дослідженнями крипто-імпульсу (1–4 тижні, щотижневе перебалансування). */
export const MOMENTUM_DEFAULTS: MomentumConfig = { topN: 20, lookbackDays: 28, legs: 4, weighting: "equal", volDays: 30 };

// ── Фандинг-кері ───────────────────────────────────────────────────────────

/** Налаштування бота «Фандинг-кері». Однакові для рушія й бектесту. */
export interface CarryConfig {
  /** Скільки монет у списку, з якого бот входить. */
  topN: number;
  /** Середня ставка за скільки діб вирішує вхід і вихід. */
  lookbackDays: number;
  /** Вхід, коли фандинг не нижче, % річних. */
  entryApr: number;
  /** Вихід, коли фандинг нижче, % річних. */
  exitApr: number;
  /** Позицій одночасно; кожна — 1/maxPositions капіталу. */
  maxPositions: number;
}

/** Стартові значення вибрано до бектесту: вхід від 20% річних, вихід нижче 5%, середнє за 3 доби, до 5 позицій. */
export const CARRY_DEFAULTS: CarryConfig = { topN: 20, lookbackDays: 3, entryApr: 20, exitApr: 5, maxPositions: 5 };

/** Комісія taker на споті Bybit, %: у налаштуваннях лише комісії ф'ючерсів. */
export const SPOT_TAKER_PCT = 0.1;

export const CARRY_LIMITS: Record<keyof CarryConfig, { min: number; max: number; integer?: boolean }> = {
  topN: { min: 5, max: 30, integer: true },
  lookbackDays: { min: 1, max: 14, integer: true },
  entryApr: { min: 5, max: 200 },
  exitApr: { min: -20, max: 100 },
  maxPositions: { min: 1, max: 10, integer: true },
};

export const CARRY_KEYS: Record<keyof CarryConfig, string> = {
  topN: "cry_top_n",
  lookbackDays: "cry_lookback_days",
  entryApr: "cry_entry_apr",
  exitApr: "cry_exit_apr",
  maxPositions: "cry_max_positions",
};

/** Налаштування Funding Carry з таблиці settings; непридатне значення замінюється стартовим. Вихід не вище входу. */
export function carryConfig(values: Record<string, unknown>): CarryConfig {
  const out = { ...CARRY_DEFAULTS };
  for (const [field, l] of Object.entries(CARRY_LIMITS) as [keyof CarryConfig, (typeof CARRY_LIMITS)[keyof CarryConfig]][]) {
    const v = values[CARRY_KEYS[field]];
    if (typeof v === "number" && Number.isFinite(v) && v >= l.min && v <= l.max && (!l.integer || Number.isInteger(v))) out[field] = v;
  }
  if (out.exitApr > out.entryApr) out.exitApr = out.entryApr;
  return out;
}

// ── Трендовий кошик ────────────────────────────────────────────────────────

/** Налаштування Trend Basket. Однакові для рушія й бектесту. */
export interface TrendBasketConfig {
  /** Монет у списку: найбільші за обігом. Монета, що вже в позиції, тримається, поки вона в топ-2N. */
  topN: number;
  /** Лонг, коли денне закриття вище простої середньої за smaDays; інакше без позиції. */
  smaDays: number;
  /** Волатильність — стандартне відхилення денних доходностей за volDays, у річному виразі. */
  volDays: number;
  /** Цільова річна волатильність кожної позиції: частка = (1/topN) × targetVol / волатильність монети, не більше 2/topN. */
  targetVol: number;
  /** Позиція перераховується, лише коли ціль відходить від поточної більше ніж на цю частку (зменшує обіг). */
  band: number;
  /** long — лише лонги; both — нижче середньої шорт. */
  sides: "long" | "both";
}

/** Стартові значення вибрано до бектесту за дослідженнями часового моментуму в крипті. */
export const TREND_BASKET_DEFAULTS: TrendBasketConfig = { topN: 10, smaDays: 50, volDays: 30, targetVol: 0.5, band: 0.25, sides: "long" };

type TrendNum = Exclude<keyof TrendBasketConfig, "sides">;
export const TREND_LIMITS: Record<TrendNum, { min: number; max: number; integer?: boolean }> = {
  topN: { min: 3, max: 15, integer: true },
  smaDays: { min: 10, max: 150, integer: true },
  volDays: { min: 10, max: 90, integer: true },
  targetVol: { min: 0.1, max: 2 },
  band: { min: 0, max: 1 },
};

export const TREND_KEYS: Record<keyof TrendBasketConfig, string> = {
  topN: "trb_top_n",
  smaDays: "trb_sma_days",
  volDays: "trb_vol_days",
  targetVol: "trb_target_vol",
  band: "trb_band",
  sides: "trb_sides",
};

/** Налаштування Trend Basket з таблиці settings; непридатне значення замінюється стартовим. */
export function trendConfig(values: Record<string, unknown>): TrendBasketConfig {
  const out = { ...TREND_BASKET_DEFAULTS };
  for (const [field, l] of Object.entries(TREND_LIMITS) as [TrendNum, (typeof TREND_LIMITS)[TrendNum]][]) {
    const v = values[TREND_KEYS[field]];
    if (typeof v === "number" && Number.isFinite(v) && v >= l.min && v <= l.max && (!l.integer || Number.isInteger(v))) out[field] = v;
  }
  const sides = values[TREND_KEYS.sides];
  if (sides === "long" || sides === "both") out.sides = sides;
  return out;
}

// ── Профіль обсягу ─────────────────────────────────────────────────────────

/**
 * fade — лімітки на краях зони вартості з тейком на POC (оберт у балансі);
 * break — стоп-ордери за краями зони з тейком у R (вихід із балансу).
 */
export type ProfileEntryMode = "fade" | "break";
export const PROFILE_ENTRY_MODES: ProfileEntryMode[] = ["fade", "break"];

/** Налаштування бота Volume Profile. Однакові для рушія й бектесту. */
export interface ProfileConfig {
  /** Скільки монет з найбільшою капіталізацією в списку бота. */
  topN: number;
  /** Скільки монет бере кожна година. */
  pickN: number;
  /** Вікно профілю: скільки останніх свічок 1h у нього входить (240 = 10 діб). */
  profileHours: number;
  /** На скільки смуг діляться ціни вікна. */
  bins: number;
  /** Зона вартості: скільки відсотків обсягу в неї входить. */
  valueAreaPct: number;
  entryMode: ProfileEntryMode;
  /** Стоп за входом, ATR(14) 1h. */
  stopAtr: number;
  /** Тейк у режимі break, R. У режимі fade тейк — POC, тож R залежить від профілю. */
  targetR: number;
  /** У режимі fade ордер не ставиться, якщо POC дає менше ніж стільки R. */
  minTargetR: number;
  /** Стоп не ближче, % від входу: на ближчому комісії з'їдають надто велику частку R. */
  minStopPct: number;
  /** Ордер не ставиться, якщо край зони далі від ціни, ніж стільки ATR: за годину ціна до нього не дійде. */
  maxEdgeAtr: number;
  /**
   * Монета пропускається, якщо зона вартості ширша за цю частку діапазону профілю: обсяг розмазано,
   * одного центру немає. 0 вимикає фільтр.
   */
  balanceMax: number;
  /** Позиція закривається за ринком, якщо за цей час не дійшла ні до тейка, ні до стопа. */
  maxHoldHours: number;
  /** Відкритих позицій разом із новими ордерами не більше. */
  maxPositions: number;
  /** Лише ордер у бік руху монети: ціна вище EMA20 1h — лише лонг, нижче — лише шорт. */
  trendOnly: boolean;
  /** Без нових ордерів, коли ринок без напрямку. */
  skipNeutral: boolean;
}

/** Стартові значення: підібрані бектестом на 2023-11 — 2025-10 і перевірені на 2025-11 — 2026-10 (див. README). */
export const PROFILE_DEFAULTS: ProfileConfig = {
  topN: 20,
  pickN: 3,
  profileHours: 240,
  bins: 50,
  valueAreaPct: 70,
  entryMode: "break",
  stopAtr: 2,
  targetR: 3,
  minTargetR: 0.5,
  minStopPct: 0.5,
  maxEdgeAtr: 1.5,
  balanceMax: 0,
  maxHoldHours: 24,
  maxPositions: 6,
  trendOnly: false,
  skipNeutral: false,
};

type ProfileNum = Exclude<keyof ProfileConfig, "entryMode" | "trendOnly" | "skipNeutral">;
export const PROFILE_LIMITS: Record<ProfileNum, { min: number; max: number; integer?: boolean }> = {
  topN: { min: 5, max: 30, integer: true },
  pickN: { min: 1, max: 5, integer: true },
  profileHours: { min: 48, max: 288, integer: true },
  bins: { min: 10, max: 120, integer: true },
  valueAreaPct: { min: 40, max: 95 },
  stopAtr: { min: 0.3, max: 6 },
  targetR: { min: 0.3, max: 6 },
  minTargetR: { min: 0, max: 4 },
  minStopPct: { min: 0, max: 5 },
  maxEdgeAtr: { min: 0.25, max: 6 },
  balanceMax: { min: 0, max: 1 },
  maxHoldHours: { min: 1, max: 96 },
  maxPositions: { min: 1, max: 15, integer: true },
};

export const PROFILE_KEYS: Record<keyof ProfileConfig, string> = {
  topN: "vp_top_n",
  pickN: "vp_pick_n",
  profileHours: "vp_profile_hours",
  bins: "vp_bins",
  valueAreaPct: "vp_value_area_pct",
  entryMode: "vp_entry_mode",
  stopAtr: "vp_stop_atr",
  targetR: "vp_target_r",
  minTargetR: "vp_min_target_r",
  minStopPct: "vp_min_stop_pct",
  maxEdgeAtr: "vp_max_edge_atr",
  balanceMax: "vp_balance_max",
  maxHoldHours: "vp_max_hold_hours",
  maxPositions: "vp_max_positions",
  trendOnly: "vp_trend_only",
  skipNeutral: "vp_skip_neutral",
};

/** Налаштування Volume Profile з таблиці settings; непридатне значення замінюється стартовим. */
export function profileConfig(values: Record<string, unknown>): ProfileConfig {
  const out = { ...PROFILE_DEFAULTS };
  for (const [field, l] of Object.entries(PROFILE_LIMITS) as [ProfileNum, (typeof PROFILE_LIMITS)[ProfileNum]][]) {
    const v = values[PROFILE_KEYS[field]];
    if (typeof v === "number" && Number.isFinite(v) && v >= l.min && v <= l.max && (!l.integer || Number.isInteger(v))) out[field] = v;
  }
  const mode = values[PROFILE_KEYS.entryMode];
  if (PROFILE_ENTRY_MODES.includes(mode as ProfileEntryMode)) out.entryMode = mode as ProfileEntryMode;
  for (const field of ["trendOnly", "skipNeutral"] as const) {
    const v = values[PROFILE_KEYS[field]];
    if (v === "on" || v === "off") out[field] = v === "on";
  }
  return out;
}

// ── Контртренд з добором ───────────────────────────────────────────────────

/**
 * Налаштування бота Counter Trend. Однакові для рушія й бектесту.
 *
 * Капітал бота ділиться на parts рівних частин; маржа однієї частини — 1/parts капіталу, обсяг позиції —
 * маржа × leverage. Усі відсотки прибутку й збитку (takePct, addLossPct, addTakePct) — від суми позиції,
 * тобто від маржі, як їх показує біржа: рух ціни на 1% при плечі 5 дає 5% від суми позиції.
 */
export interface CounterConfig {
  /** Скільки монет з найбільшою капіталізацією в списку бота. */
  topN: number;
  /** На скільки частин ділиться капітал бота: маржа однієї частини — 1/parts капіталу. */
  parts: number;
  /** Скільки монет отримує лімітку щогодини, коли позиції немає. */
  pickN: number;
  /** Плече позиції. */
  leverage: number;
  /** Тейк-профіт першої частини, % від суми позиції (рух ціни = takePct / leverage %). */
  takePct: number;
  /**
   * Стоп-лос, % від суми позиції (рух ціни = stopPct / leverage %); 0 — без стопа, як у перших правилах.
   * Стоп ставиться далі за поріг добору, інакше добір не встигає спрацювати. Значення, більше за втрату
   * на ліквідації (100 − підтримуюча маржа × плече), не спрацює ніколи: позицію раніше закриє біржа.
   */
  stopPct: number;
  /** Добір, коли збиток позиції дійшов до цього, % від суми позиції. */
  addLossPct: number;
  /** Добір не раніше, ніж позиція прожила стільки годин. */
  addAfterHours: number;
  /** Тейк-профіт після добору, % від суми збільшеної позиції: вихід у беззбиток або дрібний плюс. */
  addTakePct: number;
  /** Скільки разів бот може добрати в одну позицію. Разом з першою частиною — не більше parts. */
  maxAdds: number;
  /** Позиція в плюсі, що не дійшла до тейка, закривається за ринком через стільки годин. */
  maxHoldHours: number;
  /** Вікно профілю обсягу: скільки останніх свічок 1h у нього входить (240 = 10 діб). */
  profileHours: number;
  /** На скільки смуг діляться ціни вікна профілю. */
  bins: number;
  /** Лімітка не ближче до ціни, ніж стільки ATR(14) 1h. */
  minEntryAtr: number;
  /** Лімітка не далі від ціни, ніж стільки ATR(14) 1h: далі ціна за годину не дійде. */
  maxEntryAtr: number;
  /**
   * Наскільки сила тренду відсуває лімітку: до мінімальної відстані додається
   * trendFactor × (відхилення ціни від EMA20 1h в ATR). 0 — відстань не залежить від тренду.
   */
  trendFactor: number;
  /** Які боки бот бере: both — як у перших правилах, long — лише купівля падінь, short — лише продаж ривків. */
  sides: CounterSides;
}

/** Боки, які бот може брати. */
export const COUNTER_SIDES = ["both", "long", "short"] as const;
export type CounterSides = (typeof COUNTER_SIDES)[number];

/**
 * Стартові значення — правила, які задав користувач: 4 частини, плече 5, тейк 10%, добір на −20% з тейком 1%.
 * Стоп 25% від суми позиції додано пізніше на прохання користувача. Він стоїть одразу за порогом добору (20%),
 * тож добір спрацьовує першим, а збиток угоди обмежений чвертю маржі замість усієї (−97.5% при плечі 5).
 * Значення не підбиралося за бектестом: на сітці порядок варіантів між навчанням і тестом міняється.
 *
 * Два значення змінено за бектестом, і обидва — не вершина сітки, а плато:
 *   maxHoldHours 4 → 24. Корекція приходить, але не за 4 години, а примусовий вихід «у плюсі через 4 год»
 *     ріже саме переможців, тоді як стоп лишається повного розміру. Горизонт покращує підсумок у кожній
 *     конфігурації, і всі значення від 16 до 120 год дають той самий знак, тож це не підбір порога.
 *   sides both → long. Разом боки дають −92% капіталу на рік, кожен окремо ≈ −12%: угод удвічі більше,
 *     а очікування кожної від'ємне. Лонги лишаються, бо купівля падінь спирається на зростаючий дрейф ринку.
 * Прибуткового варіанта на бектесті немає; детальні цифри — у COUNTER_BACKTEST (src/shared/tubeBacktest.ts).
 */
export const COUNTER_DEFAULTS: CounterConfig = {
  topN: 50,
  parts: 4,
  pickN: 4,
  leverage: 5,
  takePct: 10,
  stopPct: 25,
  addLossPct: 20,
  addAfterHours: 1,
  addTakePct: 1,
  maxAdds: 1,
  maxHoldHours: 24,
  profileHours: 240,
  bins: 50,
  minEntryAtr: 1,
  maxEntryAtr: 4,
  trendFactor: 0.5,
  sides: "long",
};

/** Числові поля налаштувань: `sides` перевіряється окремо, бо це перелік, а не число. */
type CounterNumeric = Exclude<keyof CounterConfig, "sides">;

export const COUNTER_LIMITS: Record<CounterNumeric, { min: number; max: number; integer?: boolean }> = {
  topN: { min: 10, max: 50, integer: true },
  parts: { min: 2, max: 8, integer: true },
  pickN: { min: 1, max: 8, integer: true },
  leverage: { min: 1, max: 20 },
  takePct: { min: 1, max: 100 },
  stopPct: { min: 0, max: 95 },
  addLossPct: { min: 5, max: 90 },
  addAfterHours: { min: 0, max: 24 },
  addTakePct: { min: 0.1, max: 50 },
  maxAdds: { min: 0, max: 7, integer: true },
  maxHoldHours: { min: 1, max: 96 },
  profileHours: { min: 48, max: 288, integer: true },
  bins: { min: 10, max: 120, integer: true },
  minEntryAtr: { min: 0.25, max: 6 },
  maxEntryAtr: { min: 0.5, max: 12 },
  trendFactor: { min: 0, max: 3 },
};

export const COUNTER_KEYS: Record<keyof CounterConfig, string> = {
  topN: "ctr_top_n",
  parts: "ctr_parts",
  pickN: "ctr_pick_n",
  leverage: "ctr_leverage",
  takePct: "ctr_take_pct",
  stopPct: "ctr_stop_pct",
  addLossPct: "ctr_add_loss_pct",
  addAfterHours: "ctr_add_after_hours",
  addTakePct: "ctr_add_take_pct",
  maxAdds: "ctr_max_adds",
  maxHoldHours: "ctr_max_hold_hours",
  profileHours: "ctr_profile_hours",
  bins: "ctr_bins",
  minEntryAtr: "ctr_min_entry_atr",
  maxEntryAtr: "ctr_max_entry_atr",
  trendFactor: "ctr_trend_factor",
  sides: "ctr_sides",
};

/**
 * Налаштування Counter Trend з таблиці settings; непридатне значення замінюється стартовим.
 * Ордерів за цикл не більше, ніж частин капіталу, доборів — не більше, ніж вільних частин,
 * а дальня межа лімітки не ближча за ближню.
 */
export function counterConfig(values: Record<string, unknown>): CounterConfig {
  const out = { ...COUNTER_DEFAULTS };
  for (const [field, l] of Object.entries(COUNTER_LIMITS) as [CounterNumeric, (typeof COUNTER_LIMITS)[CounterNumeric]][]) {
    const v = values[COUNTER_KEYS[field]];
    if (typeof v === "number" && Number.isFinite(v) && v >= l.min && v <= l.max && (!l.integer || Number.isInteger(v))) out[field] = v;
  }
  const sides = values[COUNTER_KEYS.sides];
  if (typeof sides === "string" && (COUNTER_SIDES as readonly string[]).includes(sides)) out.sides = sides as CounterSides;
  out.pickN = Math.min(out.pickN, out.parts);
  out.maxAdds = Math.min(out.maxAdds, out.parts - 1);
  out.maxEntryAtr = Math.max(out.maxEntryAtr, out.minEntryAtr);
  return out;
}
