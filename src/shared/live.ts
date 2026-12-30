import { BOT_IDS, BOT_PREFIX, type BotId, isCounterBot, isChannelBot } from "./bots";

/**
 * Реальна торгівля: той самий бот, але його ордери йдуть на біржу, а не лише в базу.
 *
 * Головне правило шару — він НЕ приймає торгових рішень. Стратегія лишається там, де була: бот
 * щогодини (чи щоциклу) рахує свій намір і пише його у свої паперові таблиці, а цей шар лише
 * повторює намір на рахунку біржі: ставить ті самі ордери, тримає ті самі стопи й тейки, знімає
 * те, чого в намірі вже немає. Тому «все інше працює точно по стратегії бота»: якщо змінити
 * правила бота, реальна торгівля зміниться разом з ними, без жодного рядка тут.
 *
 * Чого шар навмисно не робить:
 *   * не «наздоганяє» пропущений вхід. Паперовий вхід рахується за свічкою, а на біржі лімітка
 *     стоїть у черзі й може не налитись. Якщо папір уже в позиції, а біржа ні, намір позначається
 *     пропущеним (`missed`) — догоняти ціну ринком означало б іншу стратегію;
 *   * не додає своїх виходів. Стоп і тейк ставляться на біржі разом із входом (нативні TP/SL), щоб
 *     вони спрацювали навіть тоді, коли воркер спить або впав;
 *   * не торгує тим, чого бот не торгує: список монет, боки, ліміти позицій — усе з налаштувань бота.
 *
 * Ризик тут реальний, тому в шарі три незалежні запобіжники: головний вимикач (`live_enabled`),
 * стан кожного бота (off / paused / running) і стеля на один ордер у доларах.
 */

// ── Біржі ───────────────────────────────────────────────────────────────────

export const LIVE_EXCHANGES = ["bybit", "binance"] as const;
export type LiveExchange = (typeof LIVE_EXCHANGES)[number];
export const isLiveExchange = (v: unknown): v is LiveExchange => typeof v === "string" && (LIVE_EXCHANGES as readonly string[]).includes(v);

/** Назви для застосунку. */
export const EXCHANGE_NAME: Record<LiveExchange, string> = { bybit: "Bybit", binance: "Binance" };

/**
 * Імена секретів з ключами рахунку. Секрет лишається найбезпечнішим місцем для ключа: Cloudflare
 * тримає його зашифрованим і прочитати назад не дає навіть власникові.
 *
 * Другий шлях — додати ключ на сторінці (таблиця `exchange_keys`, міграція 0041). Він зручніший,
 * бо не потребує термінала, але слабший: рядок бази видно в будь-якому дампі й бекапі. Тому
 * значення ключа не віддається з API НІКОЛИ, ні цілком, ні в тексті помилки — назовні йдуть лише
 * «задано/не задано», останні 4 символи й джерело.
 */
export const EXCHANGE_SECRETS: Record<LiveExchange, { key: string; secret: string }> = {
  bybit: { key: "BYBIT_API_KEY", secret: "BYBIT_API_SECRET" },
  binance: { key: "BINANCE_API_KEY", secret: "BINANCE_API_SECRET" },
};

/**
 * Адреси API. `demo` — рахунок на справжніх ринкових даних, але з несправжніми грошима: у Bybit
 * це «Demo Trading», у Binance — ф'ючерсний testnet. Ключ потрібен окремий: бойовий ключ на
 * демо-адресі не працює, і навпаки. Це єдиний спосіб перевірити весь шлях ордера нічим не ризикуючи.
 */
export const EXCHANGE_HOSTS: Record<LiveExchange, { live: string; demo: string }> = {
  bybit: { live: "https://api.bybit.com", demo: "https://api-demo.bybit.com" },
  binance: { live: "https://fapi.binance.com", demo: "https://testnet.binancefuture.com" },
};

export const exchangeHost = (exchange: LiveExchange, demo: boolean): string => EXCHANGE_HOSTS[exchange][demo ? "demo" : "live"];

/** Межі довжини ключа: щоб у базу не поїхало випадково вставлене щось зовсім інше. */
export const KEY_LIMITS = { min: 8, max: 128 } as const;

/**
 * Перевірка пари ключів перед збереженням. Перевіряється форма, а не правильність: чи приймає
 * ключ біржа, показує лише пробний запит. У тексті помилки самого ключа немає й бути не може.
 */
export function checkKeyPair(apiKey: string, apiSecret: string): string | null {
  for (const [name, value] of [
    ["Ключ", apiKey],
    ["Секрет", apiSecret],
  ] as const) {
    if (!value) return `${name} порожній`;
    if (value.length < KEY_LIMITS.min) return `${name} закороткий: менше ${KEY_LIMITS.min} символів`;
    if (value.length > KEY_LIMITS.max) return `${name} задовгий: більше ${KEY_LIMITS.max} символів`;
    if (/\s/.test(value)) return `${name} містить пробіл — схоже, скопійовано зайве`;
    if (!/^[A-Za-z0-9_.:/+=-]+$/.test(value)) return `${name} містить символи, яких у ключі біржі не буває`;
  }
  return null;
}

/** Останні 4 символи — єдине про збережений ключ, що можна показати. */
export const keyTail = (value: string): string => value.slice(-4);

/**
 * Стан ключів біржі для застосунку. Значень тут немає: лише чи задано, звідки взято й хвіст.
 * `source`: secret — із `wrangler secret put`, page — додано на сторінці, null — ключів немає.
 * Коли є обидва, працює той, що зі сторінки (його задали пізніше й свідомо), а `secretToo`
 * каже застосунку це пояснити, щоб не було враження, ніби секрет мовчки зник.
 */
export interface ExchangeKeyState {
  set: boolean;
  source: "secret" | "page" | null;
  tail: string | null;
  demo: boolean;
  updatedAt: string | null;
  secretToo: boolean;
}

// ── Стан бота в розділі «Трейдінг» ──────────────────────────────────────────

/**
 * off — бота в розділі «Трейдінг» немає, на біржу не йде нічого.
 * running — намір бота повторюється на біржі повністю: нові ордери, стопи, тейки, виходи.
 * paused — бот лишається в розділі й далі веде те, що вже відкрите (стоп підтягується, вихід
 *   виконується), але нових входів не ставить. Це стан «не нарощувати», а не «кинути позицію»:
 *   кинути відкриту позицію без стопа було б небезпечніше за будь-яку угоду.
 */
export const LIVE_STATUSES = ["off", "running", "paused"] as const;
export type LiveStatus = (typeof LIVE_STATUSES)[number];
export const isLiveStatus = (v: unknown): v is LiveStatus => typeof v === "string" && (LIVE_STATUSES as readonly string[]).includes(v);

export const STATUS_NAME: Record<LiveStatus, string> = { off: "вимкнено", running: "працює", paused: "на паузі" };

/**
 * Звідки береться капітал бота.
 *
 * fixed — число з налаштувань: скільки грошей рахунку виділено боту. Передбачуване, але людина
 *   мусить міняти його руками, коли рахунок виріс або просів.
 * account — кошти рахунку на момент кроку: баланс разом із відкритим результатом (equity). Розмір
 *   сам іде за рахунком у обидва боки — заробив, і наступна позиція більша; просів, і менша.
 *   Зайвого запиту не коштує: шар питає гроші рахунку щокроку.
 *
 * Чому equity, а не вільна маржа, хоч просили «доступний капітал»: вільне падає, щойно відкрито
 * позицію, бо частина грошей пішла в маржу. Рахувати від нього означало б, що друга позиція
 * менша за першу, третя — за другу, і розмір залежав би від того, скільки зараз відкрито, а не
 * від того, скільки грошей на рахунку. Equity міняється саме від прибутку й збитку, тобто від
 * того, про що й була вимога.
 *
 * Чого все-таки чекати: на спільному рахунку боти бачать ту саму суму й про наміри сусіда не
 * знають, тож разом можуть задіяти більше, ніж є вільного (від цього лишаються стеля обсягу
 * ордера й відмова біржі). Якщо біржа грошей не віддала, капіталом вважається нуль і бот не
 * входить — краще пропустити вхід, ніж порахувати розмір від невідомого.
 */
export const LIVE_CAPITAL_MODES = ["fixed", "account"] as const;
export type LiveCapitalMode = (typeof LIVE_CAPITAL_MODES)[number];
export const isLiveCapitalMode = (v: unknown): v is LiveCapitalMode => typeof v === "string" && (LIVE_CAPITAL_MODES as readonly string[]).includes(v);

export const CAPITAL_MODE_NAME: Record<LiveCapitalMode, string> = { fixed: "фіксований", account: "кошти рахунку" };

/** Режим маржі на біржі. Ізольована: збиток позиції обмежений її маржею. */
export const MARGIN_MODES = ["isolated", "cross"] as const;
export type MarginMode = (typeof MARGIN_MODES)[number];
export const isMarginMode = (v: unknown): v is MarginMode => typeof v === "string" && (MARGIN_MODES as readonly string[]).includes(v);

// ── Які боти вміють у реальну торгівлю ──────────────────────────────────────

/**
 * Funding Carry лишається поза розділом: його позиція — це спот плюс шорт контракту на той самий
 * обсяг, тобто дві ноги на двох різних ринках рахунку. Повторити її ф'ючерсним конектором
 * неможливо, а повторити лише шортову ногу означало б голий шорт замість нейтральної позиції —
 * іншу стратегію з іншим ризиком.
 */
export const LIVE_BOT_IDS = BOT_IDS.filter((id) => id !== "carry");
export type LiveBotId = Exclude<BotId, "carry">;
export const isLiveBot = (v: unknown): v is LiveBotId => typeof v === "string" && (LIVE_BOT_IDS as readonly string[]).includes(v);

/** Чому бота немає в розділі. */
export const LIVE_BOT_BLOCKED: Partial<Record<BotId, string>> = {
  carry: "Позиція бота — спот плюс шорт контракту на той самий обсяг. Ф'ючерсний рахунок повторює лише шортову ногу, а це вже не нейтральна позиція, а голий шорт: інша стратегія з іншим ризиком.",
};

// ── Налаштування ────────────────────────────────────────────────────────────

/** Головний вимикач усієї реальної торгівлі: off зупиняє мирроринг усіх ботів одразу. */
export const LIVE_ENABLED_KEY = "live_enabled";

export interface LiveConfig {
  status: LiveStatus;
  exchange: LiveExchange;
  /** Плече на біржі. Для контртрендової родини стартує зі значення самої стратегії. */
  leverage: number;
  margin: MarginMode;
  /** Звідки брати капітал: фіксоване число чи вільні кошти рахунку. */
  capitalMode: LiveCapitalMode;
  /** Капітал рахунку, виділений цьому боту, $. Від нього рахується розмір кожної позиції. */
  capitalUsd: number;
  /**
   * Ризик на угоду, % виділеного капіталу — для ботів, чий облік в R (стоп відомий, розмір
   * позиції з відстані до стопа). Для ботів у % капіталу (контртрендові, Trend Basket) не
   * використовується: там частку капіталу задає сама стратегія.
   */
  riskPct: number;
  /** Стеля обсягу одного ордера, $ (ціна × кількість). Запобіжник від помилки в розрахунку. */
  maxOrderUsd: number;
  /**
   * Скільки хвилин після паперового входу за ринком ще можна увійти на біржі. Стосується лише
   * ботів, які входять ринком (подія, стрибок, канал): лімітку наздоганяти не можна ніколи.
   */
  entryGraceMin: number;
}

export const LIVE_LIMITS = {
  leverage: { min: 1, max: 25, integer: false },
  capitalUsd: { min: 10, max: 1_000_000, integer: false },
  riskPct: { min: 0.05, max: 5, integer: false },
  maxOrderUsd: { min: 10, max: 1_000_000, integer: false },
  entryGraceMin: { min: 0, max: 60, integer: true },
} as const;

/** Ключі налаштувань бота: `live_<префікс бота>_<поле>`. */
export function liveKeys(id: LiveBotId): Record<keyof LiveConfig, string> {
  const p = `live_${BOT_PREFIX[id]}`;
  return {
    status: `${p}_status`,
    exchange: `${p}_exchange`,
    leverage: `${p}_leverage`,
    margin: `${p}_margin`,
    capitalMode: `${p}_capital_mode`,
    capitalUsd: `${p}_capital_usd`,
    riskPct: `${p}_risk_pct`,
    maxOrderUsd: `${p}_max_order_usd`,
    entryGraceMin: `${p}_entry_grace_min`,
  };
}

/**
 * Стартові значення. Вони свідомо дрібні: бот з'являється в розділі вимкненим, із капіталом $100
 * і стелею ордера $50, щоб перша ж помилка коштувала копійки. Плече 1 скрізь, крім контртрендової
 * родини, де плече — частина правил стратегії (вона рахує ліквідацію від нього).
 */
export function liveDefaults(id: LiveBotId): LiveConfig {
  return {
    status: "off",
    exchange: "bybit",
    leverage: isCounterBot(id) ? 5 : 1,
    margin: "isolated",
    capitalMode: "fixed",
    capitalUsd: 100,
    riskPct: 0.5,
    maxOrderUsd: 50,
    entryGraceMin: isChannelBot(id) ? 60 : 5,
  };
}

export function liveConfig(id: LiveBotId, values: Record<string, unknown>): LiveConfig {
  const k = liveKeys(id);
  const d = liveDefaults(id);
  const n = (key: string, fallback: number, field: keyof typeof LIVE_LIMITS) => {
    const v = values[key];
    const l = LIVE_LIMITS[field];
    return typeof v === "number" && Number.isFinite(v) && v >= l.min && v <= l.max ? v : fallback;
  };
  return {
    status: isLiveStatus(values[k.status]) ? (values[k.status] as LiveStatus) : d.status,
    exchange: isLiveExchange(values[k.exchange]) ? (values[k.exchange] as LiveExchange) : d.exchange,
    leverage: n(k.leverage, d.leverage, "leverage"),
    margin: isMarginMode(values[k.margin]) ? (values[k.margin] as MarginMode) : d.margin,
    capitalMode: isLiveCapitalMode(values[k.capitalMode]) ? (values[k.capitalMode] as LiveCapitalMode) : d.capitalMode,
    capitalUsd: n(k.capitalUsd, d.capitalUsd, "capitalUsd"),
    riskPct: n(k.riskPct, d.riskPct, "riskPct"),
    maxOrderUsd: n(k.maxOrderUsd, d.maxOrderUsd, "maxOrderUsd"),
    entryGraceMin: n(k.entryGraceMin, d.entryGraceMin, "entryGraceMin"),
  };
}

/**
 * Капітал, від якого рахується розмір на цьому кроці.
 *
 * У режимі `account` число живе, а не стоїть у налаштуваннях: беруться кошти рахунку разом із
 * відкритим результатом, які шар і так питає щокроку. `null` (біржа не відповіла) означає нуль, і
 * бот пропускає входи з причиною «капітал бота не задано»: рахувати розмір від невідомого балансу
 * гірше, ніж не входити. Стеля обсягу ордера діє так само в обох режимах — вона запобіжник, а не
 * розмір.
 */
export const liveCapital = (cfg: LiveConfig, equityUsd: number | null): number =>
  cfg.capitalMode === "account" ? Math.max(0, equityUsd ?? 0) : cfg.capitalUsd;

/** Чи шар узагалі щось робить для цього бота: головний вимикач плюс стан бота. */
export const liveActive = (master: boolean, cfg: LiveConfig): boolean => master && cfg.status !== "off";

// ── Намір бота ──────────────────────────────────────────────────────────────

/**
 * Як бот входить:
 *   limit — лімітка (боти «труби» в режимі fade, контртрендові: ордер стоїть і чекає);
 *   stop — стоп-ордер у бік руху (High Value Breakout, Volume Profile);
 *   market — вхід за ринком у момент рішення (подія, стрибок, пробій каналу, кошик).
 */
export type LiveEntryKind = "limit" | "stop" | "market";

/**
 * Один намір бота — рівно те, що на біржі має бути зараз. Намір складає читач паперових таблиць
 * (`src/worker/live/intents.ts`), а звірка з біржею не знає, з якого бота він прийшов.
 */
export interface LiveIntent {
  /** Стабільний ключ наміру в межах бота: таблиця й id рядка, напр. "o1234" або "p57". */
  key: string;
  symbol: string;
  side: "long" | "short";
  kind: LiveEntryKind;
  /**
   * entry — відкрити позицію; add — долити до вже відкритої (добір контртрендових ботів);
   * position — тримати вже відкриту паперову позицію з її чинним стопом і тейком.
   */
  role: "entry" | "add" | "position";
  /**
   * Чи тримати розмір позиції в кроці зі стратегією. true лише в Trend Basket: він сам рахує
   * частку кожної монети й перебалансовує її в межах смуги. Решті ботів часткове виконання —
   * нормальний стан, і доливати до «правильної» кількості означало б торгувати не те, що бот вирішив.
   */
  resize: boolean;
  /** Коли намір виник: для лімітки — час постановки, для позиції — час паперового входу. */
  at: number;
  /** Ціна входу: лімітна / стопова, а для відкритої позиції — середній вхід. */
  entry: number;
  /** Стоп-лос. null лише там, де стратегія стопа не має. */
  stop: number | null;
  /** Тейк-профіт. null там, де стратегії тейка немає (родина каналу). */
  target: number | null;
  /**
   * Частка виділеного капіталу, яку намір займає як маржу. Задається лише ботами, що рахують у
   * % капіталу (контртрендові: 0.25 на вході плюс стільки ж за кожен добір; Trend Basket: вага
   * монети в кошику). У ботів в R це null: там розмір рахується з відстані до стопа.
   */
  share: number | null;
}

// ── Розмір позиції ──────────────────────────────────────────────────────────

/** Обмеження інструмента на біржі: крок ціни, крок кількості, мінімальна кількість і обсяг. */
export interface LiveInstrument {
  symbol: string;
  tick: number;
  step: number;
  minQty: number;
  /** Мінімальний обсяг ордера в котирувальній валюті ($). 0, якщо біржа такого не вимагає. */
  minNotional: number;
  /** Найбільше плече, яке біржа дає на цьому інструменті. */
  maxLeverage: number;
}

/** Округлення кількості вниз до кроку: зайва кількість — це зайвий ризик. */
export function roundStep(qty: number, step: number): number {
  if (!(step > 0)) return qty;
  const n = Math.floor(qty / step + 1e-9) * step;
  // Крок буває 0.001 — множення вище лишає хвіст подвійної точності, тож обрізаємо за кроком.
  const digits = Math.max(0, Math.ceil(-Math.log10(step) + 1e-9));
  return Number(n.toFixed(digits));
}

/**
 * Округлення ціни до кроку в безпечний бік: ордер не має стати агресивнішим за намір.
 * Вхід лонга округлюється вниз (купити не дорожче), вхід шорта вгору; стоп лонга вниз
 * (не ближче до ціни), стоп шорта вгору; тейк лонга вниз, тейк шорта вгору — тейк краще взяти
 * трохи раніше, ніж не взяти зовсім.
 */
export function roundTick(price: number, tick: number, down: boolean): number {
  if (!(tick > 0)) return price;
  const n = (down ? Math.floor(price / tick + 1e-9) : Math.ceil(price / tick - 1e-9)) * tick;
  const digits = Math.max(0, Math.ceil(-Math.log10(tick) + 1e-9));
  return Number(n.toFixed(digits));
}

export interface LiveSize {
  qty: number;
  /** Обсяг ордера, $. */
  notionalUsd: number;
  /** Чому кількість нульова: ордер не ставиться. */
  reason?: "min_qty" | "min_notional" | "no_stop" | "no_capital";
}

/**
 * Кількість контрактів на один намір.
 *
 * Бот в R (share = null): розмір з відстані до стопа — `ризик$ / |вхід − стоп|`, як у паперовому
 * обліку, тож 1R на біржі означає рівно стільки ж, скільки 1R на папері.
 * Бот у % капіталу (share задано): маржа — це частка капіталу, обсяг — маржа × плече.
 *
 * Далі кількість зрізається трьома стелями: стеля обсягу ордера, плече (обсяг не більший за
 * капітал × плече) і крок кількості інструмента. Якщо після округлення вийшло менше за мінімум
 * біржі, ордер не ставиться взагалі: добирати до мінімуму означало б торгувати іншим розміром.
 */
export function liveSize(intent: LiveIntent, cfg: LiveConfig, inst: LiveInstrument): LiveSize {
  if (cfg.capitalUsd <= 0) return { qty: 0, notionalUsd: 0, reason: "no_capital" };
  const leverage = Math.min(cfg.leverage, inst.maxLeverage || cfg.leverage);
  let notional: number;
  if (intent.share !== null) {
    notional = cfg.capitalUsd * intent.share * leverage;
  } else {
    if (intent.stop === null) return { qty: 0, notionalUsd: 0, reason: "no_stop" };
    const distance = Math.abs(intent.entry - intent.stop);
    if (!(distance > 0)) return { qty: 0, notionalUsd: 0, reason: "no_stop" };
    notional = ((cfg.capitalUsd * cfg.riskPct) / 100 / distance) * intent.entry;
  }
  notional = Math.min(notional, cfg.maxOrderUsd, cfg.capitalUsd * leverage);
  const qty = roundStep(notional / intent.entry, inst.step);
  if (qty < inst.minQty || qty <= 0) return { qty: 0, notionalUsd: 0, reason: "min_qty" };
  const got = qty * intent.entry;
  if (inst.minNotional > 0 && got < inst.minNotional) return { qty: 0, notionalUsd: 0, reason: "min_notional" };
  return { qty, notionalUsd: Number(got.toFixed(2)) };
}

/** Підпис причини нульового розміру для застосунку. */
export const SIZE_REASON: Record<NonNullable<LiveSize["reason"]>, string> = {
  min_qty: "менше за мінімальний лот біржі",
  min_notional: "менше за мінімальний обсяг ордера",
  no_stop: "стратегія не дала стопа, а розмір рахується від нього",
  no_capital: "капітал бота не задано (у режимі коштів рахунку — рахунок порожній або не відповів)",
};

// ── Ідентифікатор ордера на біржі ───────────────────────────────────────────

/**
 * Ордери впізнаються за власним ідентифікатором, а не за ціною: `<бот>-<ключ наміру>_<мітка>` плюс
 * роль. Обидві біржі дозволяють до 36 символів, найдовший варіант тут — `cm10-p123456_zabcde-sl`
 * (23). Завдяки цьому мирроринг не чіпає ордери, які користувач поставив на тому самому рахунку
 * руками.
 *
 * Мітка — секунди постановки в 36-й системі, і вона тут не для краси. Bybit не дозволяє
 * повторно використати `orderLinkId`: ордер, який ми зняли й тут-таки ставимо заново з тією самою
 * ціною чи кількістю (`moved` у звірці), отримував `110072 OrderLinkedID is duplicate` і не
 * ставився взагалі. Ключ наміру незмінний, поки живий рядок бота, тож унікальність дає мітка.
 * Розбір її відкидає: ордер упізнається за ботом, ключем і роллю, а не за повним рядком.
 */
export type LiveOrderRole = "entry" | "sl" | "tp";

/** Мітка спроби: та сама лімітка, поставлена заново, дістає інший ідентифікатор. */
export const orderStamp = (now: number): string => Math.floor(now / 1000).toString(36);

export const clientId = (bot: LiveBotId, key: string, role: LiveOrderRole, stamp = ""): string => {
  const head = stamp ? `${bot}-${key}_${stamp}` : `${bot}-${key}`;
  return role === "entry" ? head : `${head}-${role === "sl" ? "sl" : "tp"}`;
};

/** Розбір ідентифікатора назад (мітка спроби відкидається). null — ордер не наш. */
export function parseClientId(id: string): { bot: LiveBotId; key: string; role: LiveOrderRole } | null {
  const parts = id.split("-");
  if (parts.length < 2 || parts.length > 3) return null;
  const [bot, tagged, suffix] = parts;
  const key = tagged.split("_")[0];
  if (!isLiveBot(bot) || !key) return null;
  if (parts.length === 2) return { bot, key, role: "entry" };
  if (suffix === "sl") return { bot, key, role: "sl" };
  if (suffix === "tp") return { bot, key, role: "tp" };
  return null;
}
