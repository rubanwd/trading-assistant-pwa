import type { Desk } from "./desk";

/**
 * Боти: стратегії, що самі «виставляють» ордери за правилами коду й ведуть облік кожного.
 * Поки це паперова торгівля на публічних даних Bybit: ордери не йдуть на біржу, виконання рахує код за свічками.
 */

export const BOT_IDS = ["hvt", "hvb", "c2010", "cm5", "cm10", "carry", "trend", "vp", "ctr", "ctb", "cts", "csr", "ctd", "cdr", "cte", "evt", "spk", "rts"] as const;
export type BotId = (typeof BOT_IDS)[number];
export const isBotId = (v: unknown): v is BotId => typeof v === "string" && (BOT_IDS as readonly string[]).includes(v);

/** Боти «труби» (High Value Tube і High Value Breakout): щогодинні ордери на найрухливіших монетах топ-20. */
export const TUBE_BOT_IDS = ["hvt", "hvb"] as const;
export type TubeBotId = (typeof TUBE_BOT_IDS)[number];
export const isTubeBot = (v: unknown): v is TubeBotId => typeof v === "string" && (TUBE_BOT_IDS as readonly string[]).includes(v);

/**
 * fade — лімітки на відстані від ціни ловлять різкий рух і виходять на відкаті (High Value Tube);
 * breakout — стоп-ордери на тій самій відстані входять у бік руху, коли ціна її проходить (High Value Breakout);
 * channel — денний пробій каналу з підтягуванням стопа за коротшим каналом, без тейка
 *   (Channel 20/10 на BTC, Channel Multi 5 і Channel Multi 10 на кількох монетах);
 * carry — спот у лонг і шорт контракту на той самий обсяг, дохід — фандинг (Funding Carry);
 * trend — лонг монет вище денної середньої з частками за волатильністю (Trend Basket);
 * profile — рівні з горизонтального профілю обсягу: краї зони вартості й POC (Volume Profile);
 * counter — лімітки проти тренду на рівнях обсягу, одна позиція з плечем, добір на просадці
 *   (Counter Trend — лише лонги, Counter Trend Short — лише шорти, Counter Trend Dual — обидва боки);
 * event — подія з надійного джерела плюс цінове підтвердження плюс згода моделі (Event Driven);
 * spike — стрибок обсягу на свічці 5m по широкому списку монет, без новини й без моделі (Volume Spike);
 * retest — пробій попереднього максимуму на 15m, лімітка на відкаті під ним і тейк на самому максимумі
 *   (Breakout Retest).
 */
export type BotMode = "fade" | "breakout" | "channel" | "carry" | "trend" | "profile" | "counter" | "event" | "spike" | "retest";

export interface BotInfo {
  id: BotId;
  name: string;
  desk: Desk;
  mode: BotMode;
  /** Одне речення для списку ботів. */
  summary: string;
  /**
   * Коли бота додали — номер міграції, якою він з'явився. Число не має іншого сенсу, крім порядку:
   * воно лише дає списку сортування «спершу нові». Боти однієї міграції лишаються в порядку `BOTS`.
   */
  since: number;
}

export const BOTS: BotInfo[] = [
  {
    id: "hvt",
    since: 13,
    name: "High Value Tube",
    desk: "crypto",
    mode: "fade",
    summary: "Щогодини бере 3 найрухливіші з топ-20 монет Bybit і ставить лімітки на краях «труби» навколо ціни: ловить різкий рух і виходить на відкаті.",
  },
  {
    id: "hvb",
    since: 14,
    name: "High Value Breakout",
    desk: "crypto",
    mode: "breakout",
    summary: "Ті самі 3 найрухливіші монети, але навпаки: стоп-ордери над і під ціною входять у бік різкого руху, коли ціна проходить край «труби», і забирають продовження.",
  },
  {
    id: "c2010",
    since: 16,
    name: "Channel 20/10",
    desk: "crypto",
    mode: "channel",
    summary:
      "BTC на денних свічках: вхід за ринком, коли доба закрилась вище максимуму чи нижче мінімуму попередніх 20 днів; стоп за 10-денним каналом щодня підтягується, тейка немає. Кожен наступний пробій того самого тренду додає позицію — до 3 разом, у кожної свій стоп і свій R.",
  },
  {
    id: "cm5",
    since: 36,
    name: "Channel Multi 5",
    desk: "crypto",
    mode: "channel",
    summary:
      "Ті самі правила 20/10, що в Channel 20/10, але на п'яти найбільших монетах: BTC, ETH, BNB, SOL і XRP. Кожна монета веде до 2 позицій (другу додає наступний пробій того самого тренду), разом до 5. Одна монета дає пробій раз на кілька тижнів, тож п'ять монет — це п'ять незалежних черг і приблизно вп'ятеро більше угод.",
  },
  {
    id: "cm10",
    since: 36,
    name: "Channel Multi 10",
    desk: "crypto",
    mode: "channel",
    summary:
      "Той самий Channel Multi, але на наступній десятці за капіталізацією — DOGE, ADA, TRX, AVAX, LINK, DOT, BCH, LTC, ATOM, ETC. Жодна монета не збігається з Channel Multi 5, тож два боти показують, чи варта ширина втрати якості: у бектесті монети поза першою п'ятіркою дають і найкращі угоди, і найгірші.",
  },
  {
    id: "carry",
    since: 17,
    name: "Funding Carry",
    desk: "crypto",
    mode: "carry",
    summary: "Купує монету на споті й шортить контракт на той самий обсяг: ціна гаситься, а бот отримує фандинг. Раз на добу входить у монети топ-20 з фандингом від 20% річних і виходить, коли він падає нижче 5%. До 5 позицій.",
  },
  {
    id: "trend",
    since: 18,
    name: "Trend Basket",
    desk: "crypto",
    mode: "trend",
    summary: "Десять найбільших монет: раз на добу лонг тих, що закрились вище 50-денної середньої, решта без позиції. Частка кожної — за її волатильністю, щоб усі ризикували порівну; разом не більше капіталу, без плеча.",
  },
  {
    id: "vp",
    since: 20,
    name: "Volume Profile",
    desk: "crypto",
    mode: "profile",
    summary: "Горизонтальний профіль обсягу за 10 діб: межі зони, де наторгували 70% обсягу. Щогодини стоп-ордери за цими межами входять у бік виходу з зони — за нею торгували мало, і ціна проходить її швидко. Стоп 2 ATR, тейк 3R.",
  },
  {
    id: "ctr",
    since: 21,
    name: "Counter Trend",
    desk: "crypto",
    mode: "counter",
    summary:
      "Капітал ділиться на 8 частин. Щогодини 8 найрухливіших монет з топ-80 отримують по лімітці проти тренду — на рівні, де наторгували найбільше обсягу, не ближче 3 ATR від ціни й тим далі, чим сильніше ціна відійшла від EMA20; монета, якій це дає більше ніж 10% від ціни, пропускається, бо така лімітка не наливається. Стартово бот бере лише лонги: купує падіння, а ривки вгору не продає. Перша лімітка, що виконалась, скасовує решту: позиція одна, з плечем, тейк 10% і стоп 25% від суми позиції. У плюсі виходить за ринком через добу.",
  },
  {
    id: "ctb",
    since: 33,
    name: "Counter Trend Bull",
    desk: "crypto",
    mode: "counter",
    summary:
      "Той самий контртренд, що в Counter Trend, з тими самими рівнями, тейком і стопом, але з одним ситом: бот докуповує падіння лише тоді, коли настрій ринку бичачий або нейтральний, а у ведмежому не ставить ліміток зовсім. У бектесті це єдина зміна, яка вивела стратегію в плюс: +19.3% капіталу на рік замість −19.5%, бо у ведмежому ринку падіння не відкочуються. Counter Trend лишився без сита, щоб було з чим порівняти на живому ринку.",
  },
  {
    id: "cts",
    since: 32,
    name: "Counter Trend Short",
    desk: "crypto",
    mode: "counter",
    summary:
      "Та сама механіка, що в Counter Trend, але дзеркальна: бот продає ривки вгору й не купує падінь. Лімітка в шорт ставиться над ціною на рівні, де наторгували найбільше обсягу. Щоб шорти не працювали проти зростаючого ринку, бот мовчить, поки настрій ринку бичачий, і торгує лише в нейтральному та ведмежому. Решта правил і розмір позиції — як у Counter Trend: тейк 10% і стоп 25% від суми позиції. Горизонт довший, 48 год: шортам він за бектестом допомагає.",
  },
  {
    id: "csr",
    since: 34,
    name: "Counter Trend Short Raw",
    desk: "crypto",
    mode: "counter",
    summary:
      "Counter Trend Short без сита настрою ринку: продає ривки вгору в будь-якому ринку, зокрема бичачому. Усе інше — рівні, частки капіталу, плече, тейк, стоп, добір, горизонт 48 год — таке саме. Бот існує для порівняння: він показує, скільки коштує сито, на тому самому живому ринку й у ті самі години. У бектесті без сита +1.9% капіталу на рік проти +2.4% із ситом при вдвічі більшому обігу: угод 1345 замість 813, просадка 118% замість 92%.",
  },
  {
    id: "ctd",
    since: 32,
    name: "Counter Trend Dual",
    desk: "crypto",
    mode: "counter",
    summary:
      "Контртренд в обидва боки: у бичачому ринку бот купує падіння, у ведмежому продає ривки, у нейтральному бере обидва боки. Сито настрою тут головне — без нього шортових ліміток удвічі більше, вони першими займають єдине місце й витісняють лонги. Решта правил і розмір позиції — як у Counter Trend: тейк 10% і стоп 25% від суми позиції.",
  },
  {
    id: "cdr",
    since: 34,
    name: "Counter Trend Dual Raw",
    desk: "crypto",
    mode: "counter",
    summary:
      "Counter Trend Dual без сита настрою ринку: бере обидва боки будь-коли, лише за положенням ціни відносно EMA20 1h. Це найгірший варіант усієї родини за бектестом (−82% капіталу на рік проти +11.6% із ситом), і саме тому він увімкнений: шортових ліміток удвічі більше, вони першими займають єдине місце під позицію й витісняють лонги, а живий ринок має показати, чи справді це так.",
  },
  {
    id: "cte",
    since: 38,
    name: "Counter Trend Real",
    desk: "crypto",
    mode: "counter",
    summary:
      "Той самий Counter Trend — ті самі монети, рівні, тейк, стоп і добір, — але його паперове виконання рахує те, що рахував би реальний рахунок. Монети з обігом менше 25 млн $ за добу лімітки не отримують: на них ціна Bybit ходить осторонь інших бірж, і паперовий результат там нічим не повторити. Ринкові виходи коштують 0.05% проковзування. Лімітка зараховується, лише коли ціна пройшла її на 0.05%, а не торкнулась: на біржі ордер стоїть у черзі, і дотик-з-розворотом частіше не наливається — а це саме найкращі входи. Бот існує, щоб показати на живому ринку, скільки з результату Counter Trend зроблено паперовим виконанням.",
  },
  {
    id: "evt",
    since: 24,
    name: "Event Driven",
    desk: "crypto",
    mode: "event",
    summary:
      "Торгує подіями: лістинги й делістинги з оголошень самої Bybit (окремий Cron опитує їх раз на 2 хвилини) і новини високого впливу зі стрічок. Напрям лістингу й делістингу задає тип оголошення, напрям новини — її тон від сортувальника. Жодна подія не стає угодою без цінового підтвердження: ринок має вже рухатись у той самий бік на підвищеному обсязі. Останнє слово — за агентом «Підтвердження події». Вхід за ринком, стоп від ATR 1h, тейк у R.",
  },
  {
    id: "spk",
    since: 29,
    name: "Volume Spike",
    desk: "crypto",
    mode: "spike",
    summary:
      "Та сама геометрія, що в бота подій, але без новини: бот щопівгодини перебирає весь свій список монет і шукає свічку 5m, де обсяг у 20 разів вище звичайного, а рух виразний, але ще не відпрацьований. Такий стрибок і є подією — хтось уже знає новину й торгує. Частота набирається шириною списку, а не слабшими порогами: саме ці пороги й перевіряв бектест. Вхід за ринком у бік стрибка, стоп від ATR 1h, тейк у R, без моделі.",
  },
  {
    id: "rts",
    since: 42,
    name: "Breakout Retest",
    desk: "crypto",
    mode: "retest",
    summary:
      "Щопівгодини бере 20 найгарячіших монет Bybit — не за капіталізацією, а за обігом за добу — і шукає на 15m свічку, що закрилась вище максимуму попередніх годин. Під цим новим максимумом ставиться лімітка: бот не женеться за пробоєм, а чекає відкату. Тейк — на самому максимумі, тобто рівно та відстань, яку ціна щойно пройшла вгору. Одночасно тільки одна монета.",
  },
];

/**
 * Асистент — єдиний «бот», який не торгує навіть на папері: він сканує ринок, дає ідею скану й
 * публікує сигнали, коли згодні код, аналітик і скептик, а рішення лишає користувачеві.
 * Живе лише в застосунку (екран `Today.tsx`), тож у `BOT_IDS` не входить: у нього немає ні
 * налаштувань ордерів, ні власної таблиці угод, і рахує його не крок `bot:*`, а весь цикл.
 * Працює в обох режимах (крипто й акції), на відміну від паперових ботів.
 */
export const AI_BOT = {
  id: "ai",
  name: "AI Analyst",
  summary:
    "Радар асистента: щопівгодини сканує список інструментів, шукає пробій 4h у бік тренду й дає одну ідею скану — її показують, лише коли агент вибрав один із варіантів коду. Це не ордер, а пропозиція: угоду відкриваєш ти сам.",
} as const;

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
export const BOT_PREFIX: Record<BotId, string> = { hvt: "tube", hvb: "brk", c2010: "chn", cm5: "cm5", cm10: "cm10", carry: "cry", trend: "trb", vp: "vp", ctr: "ctr", ctb: "ctb", cts: "cts", csr: "csr", ctd: "ctd", cdr: "cdr", cte: "cte", evt: "evt", spk: "spk", rts: "rts" };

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

// ── Channel 20/10 і родина Channel Multi ───────────────────────────────────

/**
 * Боти денного пробою каналу: правила ті самі (вхід за ринком після закриття доби за каналом entryDays,
 * стоп за каналом exitDays лише в бік зменшення ризику, без тейка), різні списки монет і стелі позицій.
 * c2010 — BTC; cm5 і cm10 — по кілька монет, списки не перетинаються, щоб боти не торгували те саме.
 */
export const CHANNEL_BOT_IDS = ["c2010", "cm5", "cm10"] as const;
export type ChannelBotId = (typeof CHANNEL_BOT_IDS)[number];
export const isChannelBot = (v: unknown): v is ChannelBotId => typeof v === "string" && (CHANNEL_BOT_IDS as readonly string[]).includes(v);

/** Налаштування бота родини Channel. Однакові для рушія й бектесту. */
export interface ChannelConfig {
  /** Безстрокові USDT-контракти Bybit, які бот веде. У c2010 один. */
  symbols: string[];
  /** Канал входу: найбільший High / найменший Low попередніх N завершених діб, без свічки сигналу. */
  entryDays: number;
  /** Канал стопа: найменший Low / найбільший High останніх N завершених діб, разом зі свічкою сигналу. */
  exitDays: number;
  /**
   * Скільки годин від початку доби UTC сигнал ще можна виконати. Рушій прокидається о :03 і :33;
   * якщо перший цикл нової доби запізнився більше, сигнал прострочений — заднім числом бот не входить.
   */
  entryWindowHours: number;
  /**
   * Скільки позицій бот тримає в одній монеті. 1 — як було: новий пробій ігнорується, поки позиція відкрита.
   * Більше — пірамідинг: кожен наступний пробій того самого тренду додає позицію зі своїм стопом і своїм R.
   */
  maxUnits: number;
  /** Скільки позицій бот тримає разом по всіх монетах. */
  maxPositions: number;
}

/**
 * Монети Channel Multi: за капіталізацією, списки не перетинаються (cm5 — перша п'ятірка, cm10 — наступна десятка),
 * щоб два боти торгували різні монети й їх можна було порівнювати на тому самому ринку.
 */
export const CHANNEL_MULTI_5 = ["BTCUSDT", "ETHUSDT", "BNBUSDT", "SOLUSDT", "XRPUSDT"];
export const CHANNEL_MULTI_10 = ["DOGEUSDT", "ADAUSDT", "TRXUSDT", "AVAXUSDT", "LINKUSDT", "DOTUSDT", "BCHUSDT", "LTCUSDT", "ATOMUSDT", "ETCUSDT"];

/**
 * Стартові значення. Канали 20/10 — правила стратегії, за бектестом їх не підбирали.
 * maxUnits і maxPositions узято з плато сітки, не з її вершини (див. README і картки бектесту).
 */
export const CHANNEL_DEFAULTS: Record<ChannelBotId, ChannelConfig> = {
  c2010: { symbols: ["BTCUSDT"], entryDays: 20, exitDays: 10, entryWindowHours: 2, maxUnits: 3, maxPositions: 3 },
  cm5: { symbols: CHANNEL_MULTI_5, entryDays: 20, exitDays: 10, entryWindowHours: 2, maxUnits: 2, maxPositions: 5 },
  cm10: { symbols: CHANNEL_MULTI_10, entryDays: 20, exitDays: 10, entryWindowHours: 2, maxUnits: 2, maxPositions: 10 },
};

type ChannelNum = Exclude<keyof ChannelConfig, "symbols">;
export const CHANNEL_LIMITS: Record<ChannelNum, { min: number; max: number; integer?: boolean }> = {
  entryDays: { min: 5, max: 100, integer: true },
  exitDays: { min: 2, max: 100, integer: true },
  entryWindowHours: { min: 1, max: 12 },
  maxUnits: { min: 1, max: 5, integer: true },
  maxPositions: { min: 1, max: 20, integer: true },
};

/** Префікс ключів у settings. У c2010 історичний chn_, щоб не переносити його налаштування. */
export const CHANNEL_PREFIX: Record<ChannelBotId, string> = { c2010: "chn", cm5: "cm5", cm10: "cm10" };

export const channelKeys = (id: ChannelBotId): Record<keyof ChannelConfig, string> => {
  const p = CHANNEL_PREFIX[id];
  return {
    symbols: `${p}_symbols`,
    entryDays: `${p}_entry_days`,
    exitDays: `${p}_exit_days`,
    entryWindowHours: `${p}_entry_window_hours`,
    maxUnits: `${p}_max_units`,
    maxPositions: `${p}_max_positions`,
  };
};

const CHANNEL_SYMBOL = /^[A-Z0-9]{2,20}USDT$/;

/** Налаштування бота родини Channel з таблиці settings; непридатне значення замінюється стартовим. */
export function channelCfg(id: ChannelBotId, values: Record<string, unknown>): ChannelConfig {
  const out = { ...CHANNEL_DEFAULTS[id] };
  const keys = channelKeys(id);
  for (const [field, l] of Object.entries(CHANNEL_LIMITS) as [ChannelNum, (typeof CHANNEL_LIMITS)[ChannelNum]][]) {
    const v = values[keys[field]];
    if (typeof v === "number" && Number.isFinite(v) && v >= l.min && v <= l.max && (!l.integer || Number.isInteger(v))) out[field] = v;
  }
  const list = values[keys.symbols];
  if (Array.isArray(list)) {
    const clean = [...new Set(list.map((x) => (typeof x === "string" ? x.trim().toUpperCase() : "")))].filter((x) => CHANNEL_SYMBOL.test(x));
    if (clean.length) out.symbols = clean;
  }
  // Місць не може бути менше, ніж позицій в одній монеті: інакше стеля монети ніколи не досягається.
  out.maxPositions = Math.max(out.maxPositions, out.maxUnits);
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
 * Він же робить ліквідацію недосяжною в паперовому обліку: вона на 19.5% руху ціни, стоп — на 5%, а щоб
 * дійти до дальшого рівня, ціна проходить ближчий (див. replayCounter).
 * Значення не підбиралося за бектестом: на сітці порядок варіантів між навчанням і тестом міняється.
 *
 * Два значення змінено за бектестом, і обидва — не вершина сітки, а плато:
 *   maxHoldHours 4 → 24. Корекція приходить, але не за 4 години, а примусовий вихід «у плюсі через 4 год»
 *     ріже саме переможців, тоді як стоп лишається повного розміру. Горизонт покращує підсумок у кожній
 *     конфігурації, і всі значення від 16 до 120 год дають той самий знак, тож це не підбір порога.
 *   sides both → long. Разом боки дають −82% капіталу на рік проти −19.5% у самих лонгів: угод удвічі більше,
 *     а очікування кожної від'ємне. Лонги лишаються, бо купівля падінь спирається на зростаючий дрейф ринку.
 *
 * Третя зміна — відстань лімітки, і вона найбільша за наслідками. Користувач побачив на живих угодах, що бот
 * «високо купляє», і попросив ставити лімітки нижче й сильніше залежно від сили тренду. Бектест це підтвердив:
 * minEntryAtr 1 → 3, maxEntryAtr 4 → 8, trendFactor 0.5 → 1 міняють ctr з −19.2% капіталу на рік на +23.4%
 * (навчання +19.6%, тест +31.4%), а просадку з 179% на 19%. Чому так багато: тейк — це рух ціни на 2%
 * (10% від суми позиції при плечі 5), стоп — на 5%, тож для беззбитковості потрібна влучність 71.4%, і все
 * вирішує ціна входу. Лімітка за 1 ATR від ціни — це середина відкату, а не його дно.
 *
 * Чому саме ці числа, а не вершина сітки. По minEntryAtr результат монотонний і широкий: 1 ATR дає −16%,
 * 1.5 −9%, 2.5 +7%, а ВСІ 15 комбінацій при 3 ATR і всі 15 при 4 ATR у плюсі — і на навчанні, і на тесті.
 * За 4 ATR вибірка тане (36 угод при 5 ATR, 22 при 6). По trendFactor плато 1…2 на списку з 20 монет і
 * 0.5…1 на широкому, тобто 1 — єдине значення, яке в середині обох. maxEntryAtr 4 → 8 потрібен самому
 * trendFactor: при мінімумі 3 ATR і множнику 1 сильний тренд відсуває лімітку за 4 ATR, і зі старою стелею
 * бот не ставив би ордер зовсім (`counterLevel` повертає null, коли смуга порожня). За 8 ATR результат
 * рівний (4/5/6/8/12 дають +18…+27%), тож це не підбір.
 *
 * Чого ця зміна КОШТУЄ: угод стає вшестеро менше (950 → 153 за три роки, 0.14 на добу), а капітал зайнятий
 * 6% годин замість 45%. Бот тепер чекає рідкісного глибокого проливу замість того, щоб торгувати щодня.
 * Добори при такій відстані не спрацьовують жодного разу, тож maxAdds лишився лише для старих правил.
 *
 * Прибуткового варіанта на бектесті не було до цієї зміни; детальні цифри — у COUNTER_BACKTEST
 * (src/shared/tubeBacktest.ts).
 */
export const COUNTER_DEFAULTS: CounterConfig = {
  topN: 50,
  // parts і pickN 12, а не 4 — на прохання користувача «майже не відбувається відкритих позицій, треба
  // частіше». Частоту задає саме pickN: щогодини бот ставить pickN ліміток, перша виконана скасовує решту,
  // тож квиток — це лотерейний білет, а не позиція. Зі своїми 4 квитками на список із 80 монет бот за
  // годину встигав оглянути лише 5–7 верхніх рядків рейтингу (решта 73 не перевірялись ніколи), тому
  // «додати монет» частоти не додавало — додає саме більше квитків.
  // parts піднято разом із pickN, бо зрізання `pickN ≤ parts` — це запобіжник реальної торгівлі: на біржі
  // стоять усі pickN ліміток, і якби їх було більше за частини капіталу, одночасні наливи не вклались би
  // в маржу. Отже 12 квитків означають маржу 1/12 капіталу на позицію замість 1/4.
  // Значення 8 — середина плато на ОБОХ списках бектесту (при сталому parts 5, щоб порівнювати сам набір
  // угод, 2023-11 — 2026-11, зі стелею відстані 10%):
  //   20 монет: pickN 4 → 157 угод і +12.0% капіталу на рік, 6 → 199 і +20.7%, 8 → 222 і +18.9%
  //     (навчання +16.7, тест +23.3, просадка 17%), 12 → 255 і +16.3%, але навчання лише +5.6% і
  //     просадка 41% — 12 квитків на список із 20 монет означає, що бот бере майже все, а не найкраще.
  //   83 монети: pickN 4 → 149 і +12.1%, 8 → 211 і +25.0% (навчання +20.8, тест +34.0), 12 → 265 і
  //     +36.7%; тут плато ширше, бо 8 квитків — це 10% списку, а не 40%.
  // Спільне в обох: угод удвічі більше, знак не міняється, просадка не росте. Плато на вузькому списку
  // 6–8, на широкому 8–12, тож 8 — єдине значення всередині обох.
  // parts піднято разом із pickN, бо зрізання `pickN ≤ parts` — це запобіжник реальної торгівлі: на біржі
  // стоять усі pickN ліміток, і якби їх було більше за частини капіталу, одночасні наливи не вклались би
  // в маржу. Отже 8 квитків означають маржу 1/8 капіталу на позицію замість 1/4 (у ctr було 1/5).
  parts: 8,
  pickN: 8,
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
  minEntryAtr: 3,
  maxEntryAtr: 8,
  trendFactor: 1,
  sides: "long",
};

/** Числові поля налаштувань: `sides` перевіряється окремо, бо це перелік, а не число. */
type CounterNumeric = Exclude<keyof CounterConfig, "sides">;

export const COUNTER_LIMITS: Record<CounterNumeric, { min: number; max: number; integer?: boolean }> = {
  // Стеля 80 (а не 50) — на прохання користувача: «треба розширити кількість монет з 50 до 80».
  // Спільний список будує `topUniverse` з рядків CoinGecko, і для 80 монет рядків треба просити більше,
  // ніж звичну сотню (контракт на Bybit є приблизно в половини) — цим опікується `capRowsNeeded`.
  topN: { min: 10, max: 80, integer: true },
  // Стеля 20 (5% капіталу на позицію) замість 8 — на прохання користувача, щоб можна було
  // поставити 10 частин, тобто рівно 10% капіталу на позицію. Правил це не міняє: більше частин —
  // менша маржа кожної, а `pickN` і `maxAdds` і далі зрізаються до parts.
  parts: { min: 2, max: 20, integer: true },
  pickN: { min: 1, max: 20, integer: true },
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

// ── Контртренд в обидва боки й лише в шорт ─────────────────────────────────

/**
 * Сито режиму для контртрендових ботів, що беруть шорти: з яким трендом має збігатися бік угоди.
 *   off — сита немає, як у Counter Trend;
 *   market — настрій ринку (тренд BTC 4h і частка монет вище EMA200 4h): ризик-он дозволяє лише лонги, ризик-оф лише шорти;
 *   coin — тренд самої монети: лонг лише вище EMA200 4h, шорт лише нижче;
 *   both — обидві умови разом.
 */
export const DUAL_REGIMES = ["off", "market", "coin", "both"] as const;
export type DualRegime = (typeof DUAL_REGIMES)[number];

/** Що бот робить у нейтральному ринку (настрій «mixed»), коли сито режиму дивиться на ринок. */
export const DUAL_NEUTRALS = ["both", "long", "short", "none"] as const;
export type DualNeutral = (typeof DUAL_NEUTRALS)[number];

/** Налаштування контртрендового бота з шортами: усе, що в Counter Trend, плюс власні сита й виходи. */
export interface DualExtras {
  /** З яким трендом має збігатися бік угоди. */
  regime: DualRegime;
  /** Який бік дозволено в нейтральному ринку (лише для regime = market | both). */
  neutral: DualNeutral;
  /**
   * Жорсткий горизонт: позиція закривається за ринком через стільки годин навіть у мінусі.
   * 0 — як у Counter Trend: за часом виходять лише позиції в плюсі, решту тримає стоп.
   */
  hardHoldHours: number;
  /**
   * Сито обігу: монета бере лімітку, лише якщо за добу перед циклом на ній наторгували стільки мільйонів
   * доларів. 0 — сита немає.
   *
   * Навіщо: список бота — топ-50 за капіталізацією, і в його хвості трапляються контракти, чия ціна на Bybit
   * ходить осторонь інших бірж. Перевірка виконання за свічками Gate.io і MEXC показала саме це: 10 з 25 угод
   * першого місяця припали на монету, перп якої на Bybit відхилявся на 2–7%. Паперовий результат на такій
   * монеті реальним ордером не повторити.
   */
  minTurnoverM: number;
  /**
   * Проковзування на ринкових виконаннях (стоп, вихід за часом, ліквідація), % від ціни. 0 — не рахується.
   *
   * Лімітки (вхід, добір, тейк) проковзування не мають: там виконання за своєю ціною або краще.
   * Бектест це завжди рахував (стартово 0.02%), а паперовий рушій — ні, тож його крива була оптимістичнішою
   * за бектестову на ту саму величину.
   */
  slippagePct: number;
  /**
   * Наскільки ціна має пройти ЗА лімітку, щоб та вважалась виконаною, % від ціни лімітки. 0 — досить дотику
   * з проходом (як у решти ботів).
   *
   * Навіщо: у паперовому виконанні лімітка наливається повністю, щойно свічка 15m пройшла її рівень хоч на
   * тік. На біржі ордер стоїть у черзі, і дотик-з-розворотом частіше не наливається зовсім, тоді як прохід
   * наскрізь наливається завжди. Для контртренду це зсув саме в бік переможців: вхід на самому екстремумі
   * відкату — це найкращі угоди, і в реальності частина з них не відбулась би. Те саме з тейком: він теж
   * лімітка, тож вимога проходу застосовується й до нього.
   */
  fillDepthPct: number;
  /**
   * Стеля відстані лімітки від ціни, % від ціни. Монета, якій глибина в ATR дає більшу відстань,
   * ПРОПУСКАЄТЬСЯ (причина `far`), а квиток дістається наступній у рейтингу. 0 — стелі немає.
   *
   * Навіщо: глибина задана в ATR 1h, а бот вибирає найрухливіші монети, тож у них ATR буває 6–11% ціни —
   * і 3 ATR перетворюються на 20–70% від ціни. Такий ордер не наливається ніколи. Живі дані першої доби
   * після переходу на глибоку лімітку: зі 190 ордерів `ctr` 96 (51%) стояли далі ніж за 10% від ціни, і з
   * них НЕ НАЛИВСЯ ЖОДЕН; усі 4 наливи прийшли з відстані до 10% (до 3% — 1 з 10, 3–6% — 2 з 43, 6–10% —
   * 1 з 41). Тобто половина квитків була мертва ще на постановці.
   *
   * Чому пропуск, а не обрізання відстані: обрізати означало б поставити лімітку ближче ніж за 3 ATR, тобто
   * повернути той самий неглибокий вхід, через який бот і втрачав гроші. Пропуск лишає правило глибини
   * недоторканим і лише віддає квиток монеті, де 3 ATR — це досяжна відстань.
   */
  maxEntryPct: number;
}

export interface DualConfig extends CounterConfig, DualExtras {}

/** Контртрендові боти: ті самі правила й той самий код, різні боки й сита. */
export const COUNTER_BOT_IDS = ["ctr", "ctb", "cts", "csr", "ctd", "cdr", "cte"] as const;
export type CounterBotId = (typeof COUNTER_BOT_IDS)[number];
export const isCounterBot = (v: unknown): v is CounterBotId => typeof v === "string" && (COUNTER_BOT_IDS as readonly string[]).includes(v);

/** Ключі налаштувань бота сімейства: той самий набір полів із власним префіксом. */
export const dualKeys = (prefix: string): Record<keyof DualConfig, string> => ({
  topN: `${prefix}_top_n`,
  parts: `${prefix}_parts`,
  pickN: `${prefix}_pick_n`,
  leverage: `${prefix}_leverage`,
  takePct: `${prefix}_take_pct`,
  stopPct: `${prefix}_stop_pct`,
  addLossPct: `${prefix}_add_loss_pct`,
  addAfterHours: `${prefix}_add_after_hours`,
  addTakePct: `${prefix}_add_take_pct`,
  maxAdds: `${prefix}_max_adds`,
  maxHoldHours: `${prefix}_max_hold_hours`,
  profileHours: `${prefix}_profile_hours`,
  bins: `${prefix}_bins`,
  minEntryAtr: `${prefix}_min_entry_atr`,
  maxEntryAtr: `${prefix}_max_entry_atr`,
  trendFactor: `${prefix}_trend_factor`,
  sides: `${prefix}_sides`,
  regime: `${prefix}_regime`,
  neutral: `${prefix}_neutral`,
  hardHoldHours: `${prefix}_hard_hold_hours`,
  minTurnoverM: `${prefix}_min_turnover_m`,
  slippagePct: `${prefix}_slippage_pct`,
  fillDepthPct: `${prefix}_fill_depth_pct`,
  maxEntryPct: `${prefix}_max_entry_pct`,
});

/**
 * Ключі всіх контртрендових ботів: схема полів у них спільна, префікс у кожного свій.
 * У Counter Trend три нові поля теж є, але сито в нього вимкнене (`ctr_regime` = off): бот лишився
 * рівно таким, яким його запустили у форвард-тест, а версія із ситом — це окремий бот ctb.
 */
export const DUAL_KEYS: Record<CounterBotId, Record<keyof DualConfig, string>> = {
  ctr: dualKeys("ctr"),
  ctb: dualKeys("ctb"),
  cts: dualKeys("cts"),
  csr: dualKeys("csr"),
  ctd: dualKeys("ctd"),
  cdr: dualKeys("cdr"),
  cte: dualKeys("cte"),
};

/** Межі числових полів: спільні з Counter Trend плюс жорсткий горизонт. */
export const DUAL_LIMITS: Record<Exclude<keyof DualConfig, "sides" | "regime" | "neutral">, { min: number; max: number; integer?: boolean }> = {
  ...COUNTER_LIMITS,
  hardHoldHours: { min: 0, max: 168 },
  minTurnoverM: { min: 0, max: 5000 },
  slippagePct: { min: 0, max: 1 },
  fillDepthPct: { min: 0, max: 1 },
  maxEntryPct: { min: 0, max: 100 },
};

/**
 * Стартові значення решти контртрендових ботів. Відрізняються лише тим, що бектест 2023-11 — 2026-11
 * показав інакшим (докладні числа — у DUAL_BACKTEST):
 *
 *   regime = market — головна зміна. Контртрендовий вхід береться лише в бік настрою ринку: падіння
 *     докуповуються, поки ринок бичачий, ривки продаються, поки ведмежий. Без сита «обидва боки» дають
 *     −82% капіталу на рік і гірші за кожен бік окремо: ціна частіше вище EMA20 1h, тож шортових ліміток
 *     удвічі більше, вони першими займають єдине місце й витісняють лонги. Сито прибирає саме це витіснення.
 *   neutral — що робити в нейтральному ринку. У Dual це long: докупівля падінь спирається на зростаючий
 *     дрейф, а продаж ривків — ні, тож шорт лишається тільки на підтвердженому ведмежому ринку
 *     (+11.6% річних проти +7.3% у варіанті «у нейтральному не торгувати» і −51% у варіанті «обидва боки»).
 *     У Short сито просто мовчить у бичачому ринку: для одностороннього бота both і short — те саме.
 *   maxHoldHours у Short 48 замість 24: шортам довший горизонт допомагає (+2.4% річних проти −7.7% за
 *     24 год, а 48, 72 і 96 год дають той самий знак: +2.4, +1.5, +2.2%, тож це не підібраний поріг).
 *     У Dual лишилось 24: лонгам довший горизонт шкодить (24 → 48 → 72 → 96 год це +11.6, +3.3, −4.9,
 *     −16.3% річних).
 *
 * Чого НЕ змінено, хоч на сітці воно й виглядало краще: тейк 25% і стоп 62% від суми позиції давали
 * Dual +45.7% річних, а Short +35.4%, але сітка стопа при тому самому тейку йде без порядку — у Dual
 * 40/50/75/85% дають +5, +11, +9 і +80%, а в Short результат просто росте з шириною стопа (−36, −17,
 * +43, +64%). Це відстань до стопа по ціні, а не кращий вхід, тож геометрія виходу лишилась
 * материнською: тейк 10%, стоп 25%.
 * Жорсткий горизонт (hardHoldHours) перевірено й вимкнено: у ботах із ситом закриття в мінусі псує
 * підсумок (Dual −24.4% проти +11.6%, Short +1.9% проти +2.4%), бо ріже саме ті позиції, які система
 * виводить у плюс відкатом; у «сирих» парах він трохи кращий, але різниця в межах шуму.
 */
const EXEC_OFF = { minTurnoverM: 0, slippagePct: 0, fillDepthPct: 0 } as const;

/**
 * Стеля відстані лімітки, спільна на всю родину: монета, якій 3 ATR дають більше ніж стільки відсотків
 * ціни, пропускається, а квиток дістається наступній у рейтингу. Стоїть в усіх семи ботів, бо причина
 * спільна — глибина вимірюється в ATR, а бот вибирає найрухливіші монети.
 */
const FAR_OFF = { maxEntryPct: 10 } as const;

export const DUAL_DEFAULTS: Record<CounterBotId, DualConfig> = {
  /**
   * Counter Trend лишається без сита режиму: він уже місяць на паперовому форвард-тесті, і міняти правила
   * під ним означало б порізати історію надвоє. Версія із ситом — окремий бот ctb, щоб обидві
   * конфігурації йшли поруч на тому самому живому ринку.
   *
   * Два значення в нього власні, обидва на прохання користувача й обидва лише в нього, бо саме він торгує
   * реальними грошима:
   *   topN 80 замість 50 — ширший список за капіталізацією. Спільний список монет від цього теж росте до
   *     80 (`botUniverseSize` бере максимум по ботах), тож крок `bot:data` ріжеться не на 10 частин, а на 16.
   *   minTurnoverM 25 — монета з обігом менше 25 млн $ за добу лімітки не отримує. Без нього топ-80 затягує
   *     хвіст на 4–20 млн $ за добу, а саме там жива перевірка знайшла перп, що ходив на 2–7% осторонь
   *     Gate.io і MEXC: паперову ціну такої монети реальним ордером не повторити. На бектесті сито нічого
   *     не вирішує (на широкому списку 117 угод без нього і 115 з ним — різниця в межах шуму), і це не
   *     аргумент проти: воно захищає від того, чого в бектесті видно немає, рівно як у cte.
   */
  ctr: { ...COUNTER_DEFAULTS, ...EXEC_OFF, ...FAR_OFF, topN: 80, minTurnoverM: 25, regime: "off", neutral: "long", hardHoldHours: 0 },
  /**
   * Counter Trend Bull: Counter Trend плюс сито режиму, більше нічого. На тій самій геометрії воно
   * міняє −19.5% капіталу на рік на +19.3% і тримає знак на обох половинах
   * вибірки (навчання +21.2%, тест +15.5%). neutral = long для одностороннього бота те саме, що both:
   * шорти однаково відсікає sides.
   */
  ctb: { ...COUNTER_DEFAULTS, ...EXEC_OFF, ...FAR_OFF, regime: "market", neutral: "long", hardHoldHours: 0 },
  cts: { ...COUNTER_DEFAULTS, ...EXEC_OFF, ...FAR_OFF, sides: "short", regime: "market", neutral: "both", hardHoldHours: 0, maxHoldHours: 48 },
  ctd: { ...COUNTER_DEFAULTS, ...EXEC_OFF, ...FAR_OFF, sides: "both", regime: "market", neutral: "long", hardHoldHours: 0 },
  /**
   * Два «сирих» боти — ті самі cts і ctd з вимкненим ситом, на прохання користувача: без них ціну сита
   * на живому ринку нема з чим порівняти, бо бектест бачив лише один цикл ринку. Усі інші значення
   * збігаються з материнськими до останнього, інакше порівняння нічого не означає. Пара для ctb — це ctr,
   * який і так іде без сита, тож третього «сирого» бота немає: він був би точною копією ctr.
   */
  csr: { ...COUNTER_DEFAULTS, ...EXEC_OFF, ...FAR_OFF, sides: "short", regime: "off", neutral: "both", hardHoldHours: 0, maxHoldHours: 48 },
  cdr: { ...COUNTER_DEFAULTS, ...EXEC_OFF, ...FAR_OFF, sides: "both", regime: "off", neutral: "long", hardHoldHours: 0 },
  /**
   * Counter Trend Real: той самий Counter Trend, але його паперове виконання рахує те, що рахував би
   * реальний рахунок. Три відмінності, і жодна з них не міняє правил входу:
   *
   *   minTurnoverM — монета з обігом менше 25 млн $ за добу лімітки не отримує. Це єдина зміна, яка
   *     міняє набір угод, і зроблена вона не за бектестом (у його списку з 20 монет неліквідних немає),
   *     а за перевіркою живого місяця: 10 з 25 угод припали на монету, перп якої на Bybit ходив
   *     на 2–7% осторонь інших бірж. Сам поріг — питання ліквідності, а не підбір: на бектесті 0, 10
   *     і 25 млн дають одне й те саме (−50, −49 і −43% річних), а 50 і вище помітно гірше, тож узято
   *     найменш інвазивне значення, яке все одно зрізає хвіст списку (у топ-50 це монети на 4–20 млн $
   *     за добу — саме той рівень, де ціна перпа може жити окремо від решти ринку).
   *   slippagePct — ринкові виходи (стоп, вихід за часом, ліквідація) коштують 0.05% ціни. Бектест це
   *     рахував завжди, рушій не рахував нічого, тож жива крива була кращою за бектестову «безкоштовно».
   *   fillDepthPct — лімітка зараховується, лише коли ціна пройшла її на 0.05%. Це найважливіше:
   *     дотик-з-розворотом у реальності часто не наливається, а саме такі входи дають найкращі угоди.
   *
   * Решта збігається з ctr до останнього значення, інакше порівняння двох кривих нічого не означає —
   * зокрема topN 80 і сито обігу, які ctr отримав пізніше (сито тепер стоїть в обох, тож відмінностей
   * лишилось дві: прохід лімітки й проковзування).
   */
  cte: { ...COUNTER_DEFAULTS, ...FAR_OFF, topN: 80, regime: "off", neutral: "long", hardHoldHours: 0, minTurnoverM: 25, slippagePct: 0.05, fillDepthPct: 0.05 },
};

/** Налаштування контртрендового бота з таблиці settings; непридатне значення замінюється стартовим. */
export function dualConfig(id: CounterBotId, values: Record<string, unknown>): DualConfig {
  const keys = DUAL_KEYS[id];
  const out = { ...DUAL_DEFAULTS[id] };
  for (const [field, l] of Object.entries(DUAL_LIMITS) as [keyof typeof DUAL_LIMITS, { min: number; max: number; integer?: boolean }][]) {
    const v = values[keys[field]];
    if (typeof v === "number" && Number.isFinite(v) && v >= l.min && v <= l.max && (!l.integer || Number.isInteger(v))) out[field] = v;
  }
  const pick = <T extends string>(field: keyof DualConfig, allowed: readonly T[]) => {
    const v = values[keys[field]];
    return typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : null;
  };
  out.sides = pick("sides", COUNTER_SIDES) ?? out.sides;
  out.regime = pick("regime", DUAL_REGIMES) ?? out.regime;
  out.neutral = pick("neutral", DUAL_NEUTRALS) ?? out.neutral;
  out.pickN = Math.min(out.pickN, out.parts);
  out.maxAdds = Math.min(out.maxAdds, out.parts - 1);
  out.maxEntryAtr = Math.max(out.maxEntryAtr, out.minEntryAtr);
  return out;
}

/** Налаштування будь-якого контртрендового бота: схема в них спільна. */
export const counterCfg = (id: CounterBotId, values: Record<string, unknown>): DualConfig => dualConfig(id, values);

/**
 * Ключ вікна профілю обсягу: ознаки з однаковим вікном і числом смуг однакові, тож крок bot:data рахує їх
 * один раз на ключ, а боти беруть свої. Стартово в усіх 240h/50, тож набір ознак один.
 */
export const counterWindowKey = (cfg: Pick<CounterConfig, "profileHours" | "bins">) => `${cfg.profileHours}:${cfg.bins}`;

// ── Event Driven ────────────────────────────────────────────────────────────

/** Боки, які бот подій може брати: ті самі значення, що й у Counter Trend. */
export const EVENT_SIDES = COUNTER_SIDES;
export type EventSides = CounterSides;

/** Напрям угоди щодо руху, яким ринок відповів на подію. */
export const EVENT_DIRECTIONS = ["momentum", "fade"] as const;
export type EventDirection = (typeof EVENT_DIRECTIONS)[number];

/** Найменший рівень впливу новини (поле сортувальника), з якого бот її розглядає. */
export const EVENT_IMPACTS = ["high", "medium", "low"] as const;
export type EventImpact = (typeof EVENT_IMPACTS)[number];

/**
 * Event Driven: подія з надійного джерела плюс цінове підтвердження плюс згода моделі.
 * Поля до `sides` включно потрібні й чистим функціям (EventRules у src/worker/bots/event.ts),
 * решта стосується лише живого бота: свіжість події, пороги сортувальника й моделі.
 */
export interface EventConfig {
  /** Скільки монет з найбільшою капіталізацією бот стежить (подія поза списком ігнорується). */
  topN: number;
  /** Скільки позицій бот тримає разом. */
  maxPositions: number;
  /** Скільки свічок 5m іде в основу порівняння обсягу й руху (288 = доба). */
  volWindow: number;
  /** Обсяг після події, разів до середнього у вікні. */
  minVolMult: number;
  /** Рух після події, разів до типового руху у вікні (з поправкою на довжину відрізка). */
  minMoveMult: number;
  /** Верхня межа того самого руху; 0 — без межі. Рух понад неї бот пропускає як уже відпрацьований. */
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
  /** momentum — у бік руху на подію, fade — проти нього. */
  direction: EventDirection;
  /** Які боки бот бере. */
  sides: EventSides;
  /** Подія старша за це в угоду не йде, хв: пізній вхід купує вже відпрацьований рух. */
  maxAgeMin: number;
  /** Найменша релевантність новини від сортувальника, 0..1. Оголошення біржі порога не проходять — вони з першоджерела. */
  minRelevance: number;
  /** Найменший рівень впливу новини. */
  minImpact: EventImpact;
  /** Чи потрібна згода агента `event`. off робить бота суто кодовим. */
  requireAi: boolean;
  /** Поріг імовірності від агента, %. */
  minProb: number;
  /** Скільки викликів моделі бот може зробити за добу: стеля витрат спільна з усім конвеєром. */
  maxAiPerDay: number;
}

/**
 * Стартові значення — з бектесту цінового відпечатка події (npm run backtest:event, 2023-11 — 2026-10,
 * 30 монет, 990 угод): +0.072R на угоду після комісій, 95% ДІ 0.010…0.130, просадка 20R, 0.9 події на добу;
 * навчання +0.066R, тест +0.082R. Самої новини бектест не міряє — історичного архіву заголовків немає, —
 * тож це межа можливого для геометрії входу, а новина й модель можуть лише відсіяти частину подій.
 *
 * Звідки саме ці числа:
 *   minVolMult 20 — обсяг після події проти звичайного. Залежність монотонна й не має вершини на сітці:
 *     10× дає −0.014R, 20× +0.025R, 30× +0.037R, 50× +0.087R. Узято 20×, бо далі подій стає надто мало
 *     (0.6 і 0.19 на добу), а живий бот і без того обмежений самими подіями, не порогом.
 *   maxMoveMult 10 — верхня межа руху, і саме вона дає більшу частину переваги: без неї +0.025R і просадка 52R,
 *     з нею +0.072R і просадка 20R. Помірний рух продовжується, найсильніший частіше відкочується
 *     (до 5σ +0.097R, понад 10σ ≈ 0). Значення — плато: 7σ дає +0.083R на 578 угодах, 15σ +0.038R.
 *   stopAtr 3 і targetR 2 — із сітки; стоп вужчий за 3 ATR різко гірший, бо подія сама собою розгойдує ціну.
 *   maxHoldHours 12 — медіана тримання теж 12 год: більшість позицій закриває саме час, а не тейк (643 з 990).
 *   direction momentum — fade перевірено й відкинуто: усі найгірші комбінації сітки саме проти руху.
 *   sides both — лонги кращі (+0.103R проти +0.050R), але ділити боки на такому ДІ було б підбором.
 * Затримка входу в межах години майже нічого не змінює (0 хв +0.051R, 15 хв +0.072R, 60 хв +0.022R,
 * без монотонності), тож швидкий шлях виправданий лише оголошеннями, яких бектест не бачить.
 */
export const EVENT_DEFAULTS: EventConfig = {
  topN: 30,
  maxPositions: 4,
  volWindow: 288,
  // Пороги підтвердження на мінімумі схеми: користувач просив 3–4 угоди на добу, а живих подій
  // 8.9 на добу і 85% з них про BTC, у якого свічок 5m з обсягом 20× і рухом 3σ буває 0.00 на добу.
  // Ціною цього є перевага: бектест дає +0.028R на угоду при 20× і від -0.04R до 0 у цій зоні
  // (див. міграцію 0026 — там уся таблиця).
  minVolMult: 1,
  minMoveMult: 1,
  maxMoveMult: 0,
  minMovePct: 0,
  stopAtr: 3,
  minStopPct: 1,
  targetR: 2,
  maxHoldHours: 12,
  cooldownHours: 3,
  direction: "momentum",
  sides: "both",
  maxAgeMin: 45,
  // 0 — «усе, що сортувальник розібрав»: на вихідних новин з релевантністю ≥ 0.3 буває нуль
  // (субота 12.12: єдина крипто-новина мала 0.2), а рішення про дрібні новини лишається агентові.
  minRelevance: 0,
  minImpact: "low",
  requireAi: true,
  minProb: 45,
  maxAiPerDay: 25,
};

/**
 * Пороги, на яких бот перевірявся бектестом, до переходу на 3–4 угоди на добу (міграція 0026).
 * Бектест стартує саме з них, а не з бойових: на бойових потік «подій» — це сотні тисяч свічок,
 * і міряти на ньому нічого, бо цінового підтвердження там уже немає.
 */
export const EVENT_TESTED = {
  minVolMult: 20,
  minMoveMult: 3,
  maxMoveMult: 10,
  minMovePct: 1,
  cooldownHours: 12,
  maxPositions: 3,
} as const;

/** Числові поля: `direction`, `sides`, `minImpact` і `requireAi` перевіряються окремо. */
type EventNumeric = Exclude<keyof EventConfig, "direction" | "sides" | "minImpact" | "requireAi">;

export const EVENT_LIMITS: Record<EventNumeric, { min: number; max: number; integer?: boolean }> = {
  topN: { min: 5, max: 100, integer: true },
  maxPositions: { min: 1, max: 10, integer: true },
  volWindow: { min: 24, max: 2016, integer: true },
  minVolMult: { min: 1, max: 100 },
  minMoveMult: { min: 1, max: 30 },
  maxMoveMult: { min: 0, max: 60 },
  minMovePct: { min: 0, max: 20 },
  stopAtr: { min: 0.25, max: 8 },
  minStopPct: { min: 0, max: 10 },
  targetR: { min: 0.5, max: 10 },
  maxHoldHours: { min: 1, max: 168 },
  cooldownHours: { min: 0, max: 168 },
  maxAgeMin: { min: 1, max: 1440, integer: true },
  minRelevance: { min: 0, max: 1 },
  minProb: { min: 0, max: 100 },
  maxAiPerDay: { min: 0, max: 200, integer: true },
};

export const EVENT_KEYS: Record<keyof EventConfig, string> = {
  topN: "evt_top_n",
  maxPositions: "evt_max_positions",
  volWindow: "evt_vol_window",
  minVolMult: "evt_min_vol_mult",
  minMoveMult: "evt_min_move_mult",
  maxMoveMult: "evt_max_move_mult",
  minMovePct: "evt_min_move_pct",
  stopAtr: "evt_stop_atr",
  minStopPct: "evt_min_stop_pct",
  targetR: "evt_target_r",
  maxHoldHours: "evt_max_hold_hours",
  cooldownHours: "evt_cooldown_hours",
  direction: "evt_direction",
  sides: "evt_sides",
  maxAgeMin: "evt_max_age_min",
  minRelevance: "evt_min_relevance",
  minImpact: "evt_min_impact",
  requireAi: "evt_require_ai",
  minProb: "evt_min_prob",
  maxAiPerDay: "evt_max_ai_per_day",
};

/** Налаштування Event Driven з таблиці settings; непридатне значення замінюється стартовим. */
export function eventConfig(values: Record<string, unknown>): EventConfig {
  const out = { ...EVENT_DEFAULTS };
  for (const [field, l] of Object.entries(EVENT_LIMITS) as [EventNumeric, (typeof EVENT_LIMITS)[EventNumeric]][]) {
    const v = values[EVENT_KEYS[field]];
    if (typeof v === "number" && Number.isFinite(v) && v >= l.min && v <= l.max && (!l.integer || Number.isInteger(v))) out[field] = v;
  }
  const direction = values[EVENT_KEYS.direction];
  if (typeof direction === "string" && (EVENT_DIRECTIONS as readonly string[]).includes(direction)) out.direction = direction as EventDirection;
  const sides = values[EVENT_KEYS.sides];
  if (typeof sides === "string" && (EVENT_SIDES as readonly string[]).includes(sides)) out.sides = sides as EventSides;
  const impact = values[EVENT_KEYS.minImpact];
  if (typeof impact === "string" && (EVENT_IMPACTS as readonly string[]).includes(impact)) out.minImpact = impact as EventImpact;
  const requireAi = values[EVENT_KEYS.requireAi];
  if (requireAi === "on" || requireAi === "off") out.requireAi = requireAi === "on";
  return out;
}

// ── Volume Spike ────────────────────────────────────────────────────────────

/**
 * Volume Spike: стрибок обсягу на свічці 5m як тригер, широкий список монет, без новини й без моделі.
 *
 * Чому цей бот узагалі є. Бот подій чекає на новину, а новини приходять нерівно: 9–18 придатних за добу
 * в будні й 0–6 на вихідних, 85% з них про BTC. Щоб дати йому 3–4 угоди на добу, довелось зняти цінове
 * підтвердження — тобто саме ту частину правил, яку перевіряв бектест. Цей бот іде іншим шляхом: пороги
 * лишаються перевіреними, а частота набирається шириною списку. Стрибок обсягу в 20 разів — це вже сам
 * собою слід події: хтось знає новину й торгує, і бот бачить це без заголовка.
 *
 * Правила рахують ті самі чисті функції, що й у бота подій (`src/worker/bots/event.ts`): різниця лише в
 * тому, звідки береться подія. Тому й бектест у них спільний по коду, але не по чесності: цей міряє бота
 * повністю, бо його тригер — ціна, а не недоступний архів заголовків.
 */
export interface SpikeConfig {
  /** Скільки монет бот сканує: топ за капіталізацією (CoinGecko) з контрактом на Bybit. */
  topN: number;
  /** Скільки монет перебирає один крок циклу: кожен крок має власні ліміти запитів і процесора. */
  chunk: number;
  /** Скільки позицій бот тримає разом. */
  maxPositions: number;
  /** Скільки свічок 5m іде в основу порівняння обсягу й руху (288 = доба). */
  volWindow: number;
  /** Обсяг свічки стрибка, разів до середнього у вікні. */
  minVolMult: number;
  /** Рух свічки стрибка, разів до типового руху у вікні. */
  minMoveMult: number;
  /** Верхня межа того самого руху; 0 — без межі. Рух понад неї бот пропускає як уже відпрацьований. */
  maxMoveMult: number;
  /** Нижня межа руху в абсолютних відсотках: відсікає шум на спокійних монетах. */
  minMovePct: number;
  /**
   * Обіг монети за вікно порівняння, не менше, млн USDT. 0 — без порога.
   *
   * Головне сито цього бота, і єдине, що відділяє його перевагу від нуля. Перевага росте з обігом
   * монотонно (бектест, 83 монети: без порога +0.001R на угоду, ≥50 млн +0.034R, ≥250 млн +0.086R),
   * а частота падає так само (2.65 / 1.35 / 0.45 угоди на добу). Поріг саме в обігу, а не в рейтингу
   * капіталізації, бо обіг бот може перевірити наперед, а «топ-30 на листопад 2026» — це вибір
   * заднім числом, якого в проді не існує.
   */
  minTurnoverM: number;
  /** Стоп за входом, ATR(14) 1h. */
  stopAtr: number;
  /** Стоп не ближче, % від входу. */
  minStopPct: number;
  /** Тейк, R. */
  targetR: number;
  /** Найдовше тримати позицію, год. */
  maxHoldHours: number;
  /** Пауза для тієї самої монети після угоди, год. Частоти не додає: стрибки по одній монеті рідко йдуть поспіль. */
  cooldownHours: number;
  /** momentum — у бік стрибка, fade — проти нього. */
  direction: EventDirection;
  /** Які боки бот бере. */
  sides: EventSides;
  /** Стрибок, старший за це, в угоду не йде, хв: пізній вхід купує вже відпрацьований рух. */
  maxAgeMin: number;
}

/**
 * Стартові значення: пороги детектора й геометрія — перевірені значення бота подій (`EVENT_TESTED`),
 * бо саме їх міряв бектест цінового відпечатка; поріг обігу — з бектесту вже цього бота.
 *
 * Чого ці значення НЕ дають: 3–4 угод на добу. Такої частоти бот досягає лише без порога обігу
 * (2.65 угоди на добу), а там перевага дорівнює нулю (+0.001R, 95% ДІ −0.030…0.030) і тестовий рік
 * у мінусі (−0.014R). Компроміс монотонний і вибір тут — за користувачем:
 *   без порога   2.65 угоди/добу   +0.001R   навчання +0.012R   тест −0.014R   просадка 45R
 *   ≥ 50 млн     1.35              +0.034R            +0.044R        +0.011R           28R
 *   ≥ 250 млн    0.45              +0.086R            +0.105R        +0.031R           23R
 * Стартово взято 50 млн: це єдина точка, де на добу є більше ніж одна угода, а тестовий рік ще не
 * в мінусі. Числа повністю — у SPIKE_BACKTEST (shared/tubeBacktest).
 */
export const SPIKE_DEFAULTS: SpikeConfig = {
  topN: 100,
  chunk: 8,
  maxPositions: 4,
  volWindow: 288,
  minVolMult: 20,
  minMoveMult: 3,
  maxMoveMult: 10,
  minMovePct: 1,
  minTurnoverM: 50,
  stopAtr: 3,
  minStopPct: 1,
  targetR: 2,
  maxHoldHours: 12,
  cooldownHours: 12,
  direction: "momentum",
  sides: "both",
  maxAgeMin: 45,
};

type SpikeNumeric = Exclude<keyof SpikeConfig, "direction" | "sides">;

export const SPIKE_LIMITS: Record<SpikeNumeric, { min: number; max: number; integer?: boolean }> = {
  topN: { min: 5, max: 100, integer: true },
  chunk: { min: 1, max: 25, integer: true },
  maxPositions: { min: 1, max: 15, integer: true },
  volWindow: { min: 24, max: 2016, integer: true },
  minVolMult: { min: 1, max: 100 },
  minMoveMult: { min: 1, max: 30 },
  maxMoveMult: { min: 0, max: 60 },
  minMovePct: { min: 0, max: 20 },
  minTurnoverM: { min: 0, max: 100_000 },
  stopAtr: { min: 0.25, max: 8 },
  minStopPct: { min: 0, max: 10 },
  targetR: { min: 0.5, max: 10 },
  maxHoldHours: { min: 1, max: 168 },
  cooldownHours: { min: 0, max: 168 },
  maxAgeMin: { min: 5, max: 1440, integer: true },
};

export const SPIKE_KEYS: Record<keyof SpikeConfig, string> = {
  topN: "spk_top_n",
  chunk: "spk_chunk",
  maxPositions: "spk_max_positions",
  volWindow: "spk_vol_window",
  minVolMult: "spk_min_vol_mult",
  minMoveMult: "spk_min_move_mult",
  maxMoveMult: "spk_max_move_mult",
  minMovePct: "spk_min_move_pct",
  minTurnoverM: "spk_min_turnover_m",
  stopAtr: "spk_stop_atr",
  minStopPct: "spk_min_stop_pct",
  targetR: "spk_target_r",
  maxHoldHours: "spk_max_hold_hours",
  cooldownHours: "spk_cooldown_hours",
  direction: "spk_direction",
  sides: "spk_sides",
  maxAgeMin: "spk_max_age_min",
};

/** Налаштування Volume Spike з таблиці settings; непридатне значення замінюється стартовим. */
export function spikeConfig(values: Record<string, unknown>): SpikeConfig {
  const out = { ...SPIKE_DEFAULTS };
  for (const [field, l] of Object.entries(SPIKE_LIMITS) as [SpikeNumeric, (typeof SPIKE_LIMITS)[SpikeNumeric]][]) {
    const v = values[SPIKE_KEYS[field]];
    if (typeof v === "number" && Number.isFinite(v) && v >= l.min && v <= l.max && (!l.integer || Number.isInteger(v))) out[field] = v;
  }
  const direction = values[SPIKE_KEYS.direction];
  if (typeof direction === "string" && (EVENT_DIRECTIONS as readonly string[]).includes(direction)) out.direction = direction as EventDirection;
  const sides = values[SPIKE_KEYS.sides];
  if (typeof sides === "string" && (EVENT_SIDES as readonly string[]).includes(sides)) out.sides = sides as EventSides;
  return out;
}

// ── Breakout Retest ─────────────────────────────────────────────────────────

/** Які боки бере бот родини. Той самий перелік, що в бота подій. */
export type RetestSides = "both" | "long" | "short";

/**
 * Breakout Retest: пробій попереднього максимуму на 15m, лімітка на відкаті під ним, тейк на самому максимумі.
 *
 * Правила задав користувач: «кожні пів години шукати топ-20 монет з найбільшими обсягами, найбільш
 * розігрітих, і шукати пробій попереднього максимуму на 15-хвилинці; ставити лімітку на лонг трішки
 * нижче, щоб узяти на відкаті, тейк на рівні попереднього максимуму; якщо за 2 години тейк не
 * спрацював, а PnL у плюсі — закривати за часом; одночасно тільки одна монета».
 *
 * Що з цього рахує код:
 *   `prevHigh` — максимум `lookback` свічок 15m ДО свічки пробою (рівень, який пробили);
 *   `peak`     — максимум від свічки пробою до зараз (новий максимум; саме на ньому тейк);
 *   `range`    — висота пробою, peak − prevHigh: рівно та відстань, яку ціна щойно пройшла вгору;
 *   вхід       — лімітка на `entryPullback` цієї висоти нижче максимуму (0.5 — половина відкату);
 *   тейк       — `peak` (мінус `targetGap` висоти, якщо лімітку треба налити трішки раніше за рівень);
 *   стоп       — `stopAtr` ATR(14) 15m за входом, не ближче `minStopPct`.
 *
 * Стоп у правилах користувача не згаданий, але тут він є: без нього позиція не має ні визначеного
 * ризику, ні R, у якому порахований кожен бектест проєкту, а правило «стоп-лоси не прибирати»
 * перевірене на боті «труби». Що справді зроблено за словами користувача — вихід за часом: через
 * `maxHoldHours` бот закриває позицію, ЛИШЕ якщо вона в плюсі; у мінусі вона лишається до стопа
 * (або до `hardHoldHours`, якщо його ввімкнути).
 */
export interface RetestConfig {
  /** Скільки монет у списку: топ за обігом за добу (тікери Bybit), а не за капіталізацією. */
  topN: number;
  /** Скільки монет перебирає один крок циклу: кожен крок має власні ліміти запитів і процесора. */
  chunk: number;
  /** Скільки позицій і ліміток бот тримає разом. За правилами користувача — одна. */
  maxPositions: number;
  /** Скільки свічок 15m перед пробоєм дають «попередній максимум» (20 свічок — 5 годин). */
  lookback: number;
  /** Закриття свічки пробою має бути вище максимуму хоча б на стільки %. */
  minBreakPct: number;
  /** Пробій не старший за стільки свічок 15m: пізній відкат — це вже не та сама подія. */
  maxAgeBars: number;
  /** Висота пробою (peak − prevHigh) не менша за стільки ATR(14) 15m: з крихітної немає чого брати. */
  minRangeAtr: number;
  /** Лімітка нижче максимуму на цю частку висоти пробою: 0.5 — половина відкату, 1 — рівень, який пробили. */
  entryPullback: number;
  /** Тейк нижче максимуму на цю частку висоти пробою; 0 — рівно на максимумі. */
  targetGap: number;
  /** Стоп за входом, ATR(14) 15m. */
  stopAtr: number;
  /** Стоп не ближче, % від входу: на ближчому комісії з'їдають надто велику частку R. */
  minStopPct: number;
  /** Невиконана лімітка живе стільки хвилин; наступний цикл ставить нову за свіжими рівнями. */
  orderTtlMin: number;
  /** Через стільки годин позиція В ПЛЮСІ закривається за ринком. */
  maxHoldHours: number;
  /** Через стільки годин закривається й позиція в мінусі; 0 — тільки за стопом. */
  hardHoldHours: number;
  /** Пауза для тієї самої монети після взятої угоди, год. */
  cooldownHours: number;
  /** Обіг монети за добу не менше, млн $; 0 — без порога (список і так за обігом). */
  minTurnoverM: number;
  /** Які боки бот бере: за правилами користувача — лише лонг (пробій максимуму). */
  sides: RetestSides;
}

/**
 * Стартові значення. Геометрія — за правилами користувача, числа — з бектесту
 * (`npm run backtest:retest`, 2023-11 — 2026-11; повні числа в RETEST_BACKTEST).
 */
export const RETEST_DEFAULTS: RetestConfig = {
  topN: 20,
  chunk: 10,
  maxPositions: 1,
  lookback: 20,
  minBreakPct: 0.1,
  maxAgeBars: 4,
  minRangeAtr: 0.5,
  entryPullback: 0.5,
  targetGap: 0,
  stopAtr: 1.5,
  minStopPct: 0.5,
  orderTtlMin: 30,
  maxHoldHours: 2,
  hardHoldHours: 0,
  cooldownHours: 4,
  minTurnoverM: 0,
  sides: "long",
};

type RetestNumeric = Exclude<keyof RetestConfig, "sides">;

export const RETEST_LIMITS: Record<RetestNumeric, { min: number; max: number; integer?: boolean }> = {
  topN: { min: 5, max: 50, integer: true },
  chunk: { min: 1, max: 25, integer: true },
  maxPositions: { min: 1, max: 10, integer: true },
  lookback: { min: 4, max: 200, integer: true },
  minBreakPct: { min: 0, max: 5 },
  maxAgeBars: { min: 1, max: 24, integer: true },
  minRangeAtr: { min: 0, max: 10 },
  entryPullback: { min: 0.05, max: 1.5 },
  targetGap: { min: 0, max: 0.5 },
  stopAtr: { min: 0.25, max: 8 },
  minStopPct: { min: 0, max: 5 },
  orderTtlMin: { min: 15, max: 1440, integer: true },
  maxHoldHours: { min: 0.5, max: 72 },
  hardHoldHours: { min: 0, max: 168 },
  cooldownHours: { min: 0, max: 168 },
  minTurnoverM: { min: 0, max: 100_000 },
};

export const RETEST_KEYS: Record<keyof RetestConfig, string> = {
  topN: "rts_top_n",
  chunk: "rts_chunk",
  maxPositions: "rts_max_positions",
  lookback: "rts_lookback",
  minBreakPct: "rts_min_break_pct",
  maxAgeBars: "rts_max_age_bars",
  minRangeAtr: "rts_min_range_atr",
  entryPullback: "rts_entry_pullback",
  targetGap: "rts_target_gap",
  stopAtr: "rts_stop_atr",
  minStopPct: "rts_min_stop_pct",
  orderTtlMin: "rts_order_ttl_min",
  maxHoldHours: "rts_max_hold_hours",
  hardHoldHours: "rts_hard_hold_hours",
  cooldownHours: "rts_cooldown_hours",
  minTurnoverM: "rts_min_turnover_m",
  sides: "rts_sides",
};

export const RETEST_SIDES = ["both", "long", "short"] as const;

/** Налаштування Breakout Retest з таблиці settings; непридатне значення замінюється стартовим. */
export function retestConfig(values: Record<string, unknown>): RetestConfig {
  const out = { ...RETEST_DEFAULTS };
  for (const [field, l] of Object.entries(RETEST_LIMITS) as [RetestNumeric, (typeof RETEST_LIMITS)[RetestNumeric]][]) {
    const v = values[RETEST_KEYS[field]];
    if (typeof v === "number" && Number.isFinite(v) && v >= l.min && v <= l.max && (!l.integer || Number.isInteger(v))) out[field] = v;
  }
  const sides = values[RETEST_KEYS.sides];
  if (typeof sides === "string" && (RETEST_SIDES as readonly string[]).includes(sides)) out.sides = sides as RetestSides;
  return out;
}

// ── Порядок ботів у списку ──────────────────────────────────────────────────

/**
 * Числа картки бота, потрібні для порядку в списку. Форма збігається з відповіддю `/api/bots`:
 * у ботів в R це `stats30` (або `event` / `spike`), у ботів у % капіталу — `carry`, `trend`, `counter`.
 */
export interface BotRankInput {
  enabled: boolean;
  /** Тип стратегії й час появи: потрібні сортуванням «за типом» і «спершу нові». `ai` — родина асистента. */
  mode?: BotMode | "ai";
  since?: number;
  stats30?: { closed: number; totalR: number };
  carry?: { days: number; netPct: number };
  counter?: { days: number; netPct: number };
  trend?: { days: number; netPct: number };
  event?: { trades: number; netR: number };
  spike?: { trades: number; netR: number };
}

/**
 * Результат бота за 30 днів в одному вимірнику — % капіталу, щоб ботів у R можна було
 * поставити поруч із ботами у відсотках. R переводиться ризиком на угоду (`riskPct`):
 * 1R — це рівно стільки відсотків депозиту. `null` — результату ще немає (жодної закритої угоди
 * чи жодного дня обліку), такий бот іде після тих, у кого число вже є.
 */
export function botResultPct(b: BotRankInput, riskPct: number): number | null {
  if (b.stats30) return b.stats30.closed ? b.stats30.totalR * riskPct : null;
  if (b.event) return b.event.trades ? b.event.netR * riskPct : null;
  if (b.spike) return b.spike.trades ? b.spike.netR * riskPct : null;
  if (b.carry) return b.carry.days ? b.carry.netPct : null;
  if (b.counter) return b.counter.days ? b.counter.netPct : null;
  if (b.trend) return b.trend.days ? b.trend.netPct : null;
  return null;
}

/** Чим сортувати список ботів: прибутковістю, типом стратегії або часом появи. */
export const BOT_SORTS = ["result", "strategy", "new"] as const;
export type BotSort = (typeof BOT_SORTS)[number];
export const isBotSort = (v: unknown): v is BotSort => typeof v === "string" && (BOT_SORTS as readonly string[]).includes(v);

/** Порядок типів стратегій у сортуванні «за типом»: споріднені боти стоять поруч. */
export const MODE_ORDER: (BotMode | "ai")[] = ["ai", "channel", "trend", "breakout", "retest", "fade", "counter", "profile", "event", "spike", "carry"];

/**
 * Порядок списку. У `result` і `strategy` вимкнені боти внизу: вони нічого не ставлять, і тримати їх
 * серед робочих лише заважає. Усередині кожної групи:
 * `result` — від найприбутковішого до найзбитковішого, боти без результату після тих, у кого він є;
 * `strategy` — за типом стратегії (`MODE_ORDER`), усередині типу знову за результатом.
 *
 * `new` — спершу ті, кого додали останніми (`since` — номер міграції, якою бот з'явився), **і вимкнені
 * тут не опускаються вниз**: новий бот часто стартує вимкненим (бектест у мінусі), і саме його шукають
 * у цьому порядку. Коли вимкнені йшли вниз і в `new`, останній доданий бот опинявся останньою карткою
 * списку — тобто порядок «Нові» не відповідав на єдине питання, заради якого його вибирають.
 * Сортування стабільне: `sort` в JS зберігає порядок рівних, тож боти однієї міграції лишаються в порядку `BOTS`.
 */
export function sortBots<T extends BotRankInput>(bots: T[], riskPct: number, sort: BotSort = "result"): T[] {
  const pct = new Map<T, number | null>(bots.map((b) => [b, botResultPct(b, riskPct)]));
  const byResult = (a: T, b: T) => {
    const x = pct.get(a) ?? null;
    const y = pct.get(b) ?? null;
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return y - x;
  };
  return [...bots].sort((a, b) => {
    if (sort === "new") {
      const since = (b.since ?? 0) - (a.since ?? 0);
      if (since !== 0) return since;
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      return byResult(a, b);
    }
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    if (sort === "strategy") {
      const ia = a.mode ? MODE_ORDER.indexOf(a.mode) : -1;
      const ib = b.mode ? MODE_ORDER.indexOf(b.mode) : -1;
      if (ia !== ib) return (ia < 0 ? MODE_ORDER.length : ia) - (ib < 0 ? MODE_ORDER.length : ib);
    }
    return byResult(a, b);
  });
}
