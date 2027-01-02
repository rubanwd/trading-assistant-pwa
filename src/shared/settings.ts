import {
  type DualConfig,
  type CounterBotId,
  DUAL_REGIMES,
  DUAL_NEUTRALS,
  DUAL_LIMITS,
  DUAL_KEYS,
  COUNTER_BOT_IDS,
  botEnabledKey,
  AI_BOT,
  botInfo,
  botKeys,
  CARRY_KEYS,
  CARRY_LIMITS,
  CHANNEL_BOT_IDS,
  CHANNEL_DEFAULTS,
  CHANNEL_LIMITS,
  channelKeys,
  type ChannelBotId,
  COUNTER_LIMITS,
  COUNTER_SIDES,
  EVENT_DIRECTIONS,
  EVENT_IMPACTS,
  EVENT_KEYS,
  EVENT_LIMITS,
  SPIKE_KEYS,
  SPIKE_LIMITS,
  RETEST_KEYS,
  RETEST_LIMITS,
  RETEST_SIDES,
  EVENT_SIDES,
  PROFILE_ENTRY_MODES,
  PROFILE_KEYS,
  PROFILE_LIMITS,
  TREND_KEYS,
  TREND_LIMITS,
  TUBE_BIAS_SIDES,
  TUBE_LIMITS,
  type TubeBotId,
} from "./bots";
import { AI_BACKTEST, AI_DEFAULTS, AI_ENTRIES, AI_EXTRA_IDS, AI_LIMITS, AI_NEUTRALS, AI_REGIMES, AI_STOP_TFS, AI_STYLES, aiBotInfo, aiKeys, type AiExtraId } from "./aiBots";
import {
  LIVE_BOT_IDS,
  LIVE_CAPITAL_MODES,
  LIVE_ENABLED_KEY,
  LIVE_EXCHANGES,
  LIVE_LIMITS,
  LIVE_STATUSES,
  MARGIN_MODES,
  liveDefaults,
  liveKeys,
  type LiveBotId,
} from "./live";

/**
 * Схема налаштувань: перевірка значень для API і підписи для екрана «Налаштування».
 * Значення лежать у таблиці settings як JSON; рушій читає їх на кожному запуску, тож зміни діють без деплою.
 */

export type Check = (v: unknown) => { ok: true; value: unknown } | { ok: false; error: string };

export interface SettingSpec {
  key: string;
  group: "Ризик" | "Сигнали" | "Боти" | "Трейдінг" | "Сповіщення" | "Ринок" | "Акції" | "Модель і дані";
  label: string;
  help?: string;
  kind: "number" | "nullable-number" | "clock" | "quiet" | "symbols" | "symbol" | "macro" | "feeds" | "enum" | "timezone";
  options?: string[];
  check: Check;
  /**
   * Налаштування є в схемі (отже, його перевіряє `PUT /api/settings`), але на екрані
   * «Налаштування» його немає: у нього є власний екран. Так зроблено з полями реальної торгівлі —
   * їх по вісім на кожного з шістнадцяти ботів, і списком вони б зробили екран нечитабельним;
   * редагуються вони на сторінці бота в розділі «Трейдінг».
   */
  hidden?: boolean;
  /**
   * Чий це бот. Поле з цим значенням показується на сторінці самого бота, а не на спільному
   * екрані «Налаштування»: інакше там один список зі 128 полів усіх ботів, у якому «на скільки
   * частин ділиться капітал» для Counter Trend треба шукати прокруткою серед однойменних полів
   * шести сусідів. Поля реальної торгівлі сюди не входять — вони `hidden` і живуть у «Трейдінгу».
   */
  bot?: string;
}

/** Позначає групу полів як такі, що належать сторінці одного бота. */
const forBot = (bot: string, specs: SettingSpec[]): SettingSpec[] => specs.map((s) => ({ ...s, bot }));

const ok = (value: unknown) => ({ ok: true as const, value });
const fail = (error: string) => ({ ok: false as const, error });

function num(min: number, max: number, integer = false): Check {
  return (v) => {
    if (typeof v !== "number" || !Number.isFinite(v)) return fail("має бути числом");
    if (integer && !Number.isInteger(v)) return fail("має бути цілим");
    if (v < min || v > max) return fail(`від ${min} до ${max}`);
    return ok(v);
  };
}

/** Числове поле бота з межами з TUBE_LIMITS. */
const tubeNum = (field: keyof typeof TUBE_LIMITS): Check => {
  const l = TUBE_LIMITS[field];
  return num(l.min, l.max, l.integer);
};

/** Налаштування одного бота: однаковий набір полів, назва бота в підписі, свій префікс ключів. */
function botSettings(id: TubeBotId): SettingSpec[] {
  const { name, mode } = botInfo(id);
  const k = botKeys(id);
  const order = mode === "breakout" ? "стоп-ордер" : "лімітка";
  const orders = mode === "breakout" ? "стоп-ордери" : "лімітки";
  const g = "Боти" as const;
  return [
    {
      key: botEnabledKey(id),
      group: g,
      label: name,
      help:
        (mode === "breakout"
          ? "Паперова торгівля: щогодини найрухливіші монети з топ-20 за капіталізацією, стоп-ордери над і під ціною входять у бік руху, з тейком і стопом."
          : "Паперова торгівля: щогодини найрухливіші монети з топ-20 за капіталізацією, лімітки під і над ціною ловлять різкий рух і виходять на відкаті, з тейком і стопом.") +
        ` Ордери на біржу не йдуть. Вимкнений бот знімає ${orders}, а відкриті позиції веде до закриття.`,
      kind: "enum",
      options: ["on", "off"],
      check: onOff,
    },
    { key: k.topN, group: g, label: `${name}: монет у списку`, help: "Топ за капіталізацією (CoinGecko) з контрактом на Bybit, без стейблкоїнів і золота.", kind: "number", check: tubeNum("topN") },
    { key: k.pickN, group: g, label: `${name}: найрухливіших монет щогодини`, kind: "number", check: tubeNum("pickN") },
    { key: k.entryAtr, group: g, label: `${name}: відстань ордера, ATR 1h`, help: `На скільки ATR(14) 1h від ціни стоїть дальня ${order}.`, kind: "number", check: tubeNum("entryAtr") },
    { key: k.biasRatio, group: g, label: `${name}: у скільки разів ближчий ордер ближче`, help: "Коли ринок бичачий або ведмежий, один із двох ордерів стоїть ближче до ціни. 2 — удвічі ближче, 1 — однаково.", kind: "number", check: tubeNum("biasRatio") },
    {
      key: k.biasSide,
      group: g,
      label: `${name}: який ордер ближче`,
      help: "counter — проти ринку: у бичачому ринку шорт удвічі ближче за лонг, у ведмежому лонг удвічі ближче за шорт. trend — навпаки, за ринком. off — обидва однаково.",
      kind: "enum",
      options: TUBE_BIAS_SIDES,
      check: (v) => (TUBE_BIAS_SIDES.includes(v as never) ? ok(v) : fail(TUBE_BIAS_SIDES.join(", "))),
    },
    { key: k.stopAtr, group: g, label: `${name}: стоп, ATR 1h від входу`, kind: "number", check: tubeNum("stopAtr") },
    { key: k.targetR, group: g, label: `${name}: тейк-профіт, R`, help: "Частки відстані до стопа: 1 — тейк на тій самій відстані, що й стоп.", kind: "number", check: tubeNum("targetR") },
    { key: k.minStopPct, group: g, label: `${name}: стоп не ближче, % від входу`, kind: "number", check: tubeNum("minStopPct") },
    { key: k.maxHoldHours, group: g, label: `${name}: найдовше тримати позицію, год`, help: "Позиція, що не дійшла ні до тейка, ні до стопа, закривається за ринком.", kind: "number", check: tubeNum("maxHoldHours") },
    { key: k.maxPositions, group: g, label: `${name}: позицій не більше`, help: "Відкриті позиції разом із новими ордерами. Ризик кожної — ризик на угоду з групи «Ризик».", kind: "number", check: tubeNum("maxPositions") },
    {
      key: k.trendOnly,
      group: g,
      label: `${name}: лише в бік руху монети`,
      help:
        mode === "breakout"
          ? "on: ціна вище EMA20 1h — лише стоп-ордер у лонг, нижче — лише в шорт. Так бот не входить проти руху монети."
          : "on: ціна вище EMA20 1h — лише лімітка в лонг (купівля відкату в русі), нижче — лише в шорт. У бектесті найгірші угоди були саме проти руху.",
      kind: "enum",
      options: ["on", "off"],
      check: onOff,
    },
    { key: k.skipNeutral, group: g, label: `${name}: без ордерів у ринку без напрямку`, help: "on: коли ринок не бичачий і не ведмежий, нові ордери не ставляться. У бектесті це найгірший режим.", kind: "enum", options: ["on", "off"], check: onOff },
  ];
}

/** Налаштування бота родини Channel: ті самі поля в кожного, ключі з власним префіксом. */
function channelSettings(id: ChannelBotId): SettingSpec[] {
  const g = "Боти" as const;
  const name = botInfo(id).name;
  const k = channelKeys(id);
  const d = CHANNEL_DEFAULTS[id];
  const n = (field: keyof typeof CHANNEL_LIMITS) => num(CHANNEL_LIMITS[field].min, CHANNEL_LIMITS[field].max, CHANNEL_LIMITS[field].integer);
  const one = d.symbols.length === 1;
  return [
    {
      key: botEnabledKey(id),
      group: g,
      label: name,
      help: `Паперова торгівля на денних свічках: вхід за ринком після закриття доби за межею ${d.entryDays}-денного каналу, стоп за ${d.exitDays}-денним каналом підтягується щодня, без тейка. Ордери на біржу не йдуть. Вимкнений бот не входить, а відкриті позиції веде до стопа.`,
      kind: "enum",
      options: ["on", "off"],
      check: onOff,
    },
    {
      key: k.symbols,
      group: g,
      label: `${name}: монети`,
      help: one
        ? "Безстрокові USDT-контракти Bybit через кому. Стратегію перевірено бектестом на BTCUSDT; решта монет — у ботів Channel Multi."
        : "Безстрокові USDT-контракти Bybit через кому. Кожна монета веде свою чергу позицій. Списки Channel Multi 5 і Channel Multi 10 навмисно не перетинаються: боти порівнюються на різних монетах.",
      kind: "symbols",
      check: symbols("монет"),
    },
    { key: k.entryDays, group: g, label: `${name}: канал входу, діб`, help: "Вхід, коли доба закрилась вище найбільшого High (лонг) або нижче найменшого Low (шорт) стількох попередніх діб.", kind: "number", check: n("entryDays") },
    { key: k.exitDays, group: g, label: `${name}: канал стопа, діб`, help: "Стоп — найменший Low (лонг) або найбільший High (шорт) стількох останніх діб; після кожного закриття доби рухається лише в бік зменшення ризику.", kind: "number", check: n("exitDays") },
    {
      key: k.maxUnits,
      group: g,
      label: `${name}: позицій на монету`,
      help:
        "1 — нового входу немає, поки позиція відкрита. Більше — пірамідинг: кожен наступний пробій того самого тренду додає позицію зі своїм стопом і своїм R. У бектесті BTC це єдина зміна, що підняла і частоту, і середнє: 1 → 3 позиції це 78 → 158 угод і +0.250R → +0.363R на угоду. Ціна — ризик: 3 позиції це потрійний ризик на одній монеті, бо стопи спрацьовують разом.",
      kind: "number",
      check: n("maxUnits"),
    },
    {
      key: k.maxPositions,
      group: g,
      label: `${name}: позицій разом`,
      help: "Скільки позицій бот тримає по всіх монетах. Сигнал без вільного місця пропускається. Не менше, ніж позицій на монету.",
      kind: "number",
      check: n("maxPositions"),
    },
    {
      key: k.entryWindowHours,
      group: g,
      label: `${name}: вікно входу, год`,
      help: "Скільки годин після закриття доби сигнал ще виконується. Якщо рушій прокинувся пізніше, сигнал прострочений: заднім числом бот не входить.",
      kind: "number",
      check: n("entryWindowHours"),
    },
  ];
}

/** Налаштування Volume Profile. */
function profileSettings(): SettingSpec[] {
  const g = "Боти" as const;
  const name = botInfo("vp").name;
  const n = (field: keyof typeof PROFILE_LIMITS) => num(PROFILE_LIMITS[field].min, PROFILE_LIMITS[field].max, PROFILE_LIMITS[field].integer);
  return [
    {
      key: botEnabledKey("vp"),
      group: g,
      label: name,
      help: "Паперова торгівля: щогодини горизонтальний профіль обсягу кожної монети топ-20, ордери на краях зони вартості або за ними. Ордери на біржу не йдуть. Вимкнений бот знімає ордери, а відкриті позиції веде до закриття.",
      kind: "enum",
      options: ["on", "off"],
      check: onOff,
    },
    {
      key: PROFILE_KEYS.entryMode,
      group: g,
      label: `${name}: як входити`,
      help: "fade — лімітки на краях зони вартості (лонг на VAL, шорт на VAH) з тейком на POC: ставка на оберт у балансі (у бектесті на тестовому періоді в мінусі). break — стоп-ордери за краями з тейком у R: ставка на вихід із балансу. Ордери минулої години доводяться за старим режимом, нові ставляться за новим.",
      kind: "enum",
      options: PROFILE_ENTRY_MODES,
      check: (v) => (PROFILE_ENTRY_MODES.includes(v as never) ? ok(v) : fail(PROFILE_ENTRY_MODES.join(", "))),
    },
    { key: PROFILE_KEYS.topN, group: g, label: `${name}: монет у списку`, help: "Топ за капіталізацією (CoinGecko) з контрактом на Bybit. Список спільний з іншими ботами.", kind: "number", check: n("topN") },
    { key: PROFILE_KEYS.pickN, group: g, label: `${name}: монет щогодини`, help: "Беруться монети, у яких ціна найближче до краю зони вартості.", kind: "number", check: n("pickN") },
    { key: PROFILE_KEYS.profileHours, group: g, label: `${name}: вікно профілю, свічок 1h`, help: "За скільки останніх годин будується профіль: 240 — 10 діб. Коротше вікно — ближчі рівні, які частіше оновлюються.", kind: "number", check: n("profileHours") },
    { key: PROFILE_KEYS.bins, group: g, label: `${name}: смуг у профілі`, help: "На скільки смуг діляться ціни вікна. Більше смуг — точніші рівні, але більше шуму.", kind: "number", check: n("bins") },
    { key: PROFILE_KEYS.valueAreaPct, group: g, label: `${name}: зона вартості, % обсягу`, help: "Скільки відсотків обсягу вікна входить у зону вартості: від смуги POC щоразу додається сусідня з більшим обсягом. 70% — класичне значення.", kind: "number", check: n("valueAreaPct") },
    { key: PROFILE_KEYS.stopAtr, group: g, label: `${name}: стоп, ATR 1h від входу`, kind: "number", check: n("stopAtr") },
    { key: PROFILE_KEYS.targetR, group: g, label: `${name}: тейк у режимі break, R`, help: "У режимі fade тейк — завжди POC, тож це поле на нього не впливає.", kind: "number", check: n("targetR") },
    { key: PROFILE_KEYS.minTargetR, group: g, label: `${name}: у режимі fade тейк не менше, R`, help: "Коли POC близько до краю зони, тейк дає мало R і комісії з'їдають угоду: такий ордер не ставиться.", kind: "number", check: n("minTargetR") },
    { key: PROFILE_KEYS.minStopPct, group: g, label: `${name}: стоп не ближче, % від входу`, kind: "number", check: n("minStopPct") },
    { key: PROFILE_KEYS.maxEdgeAtr, group: g, label: `${name}: край не далі від ціни, ATR`, help: "Ордер живе годину: якщо край зони далі, ціна до нього не дійде, а рівні за цей час зміняться.", kind: "number", check: n("maxEdgeAtr") },
    {
      key: PROFILE_KEYS.balanceMax,
      group: g,
      label: `${name}: зона не ширша за частку діапазону`,
      help: "Коли зона вартості займає майже весь діапазон профілю, обсяг розмазано й одного центру немає — монета пропускається. 0 вимикає фільтр.",
      kind: "number",
      check: n("balanceMax"),
    },
    { key: PROFILE_KEYS.maxHoldHours, group: g, label: `${name}: найдовше тримати позицію, год`, help: "Позиція, що не дійшла ні до тейка, ні до стопа, закривається за ринком.", kind: "number", check: n("maxHoldHours") },
    { key: PROFILE_KEYS.maxPositions, group: g, label: `${name}: позицій не більше`, help: "Відкриті позиції разом із новими ордерами. Ризик кожної — ризик на угоду з групи «Ризик».", kind: "number", check: n("maxPositions") },
    { key: PROFILE_KEYS.trendOnly, group: g, label: `${name}: лише в бік руху монети`, help: "on: ціна вище EMA20 1h — лише ордер у лонг, нижче — лише в шорт.", kind: "enum", options: ["on", "off"], check: onOff },
    { key: PROFILE_KEYS.skipNeutral, group: g, label: `${name}: без ордерів у ринку без напрямку`, help: "on: коли ринок не бичачий і не ведмежий, нові ордери не ставляться.", kind: "enum", options: ["on", "off"], check: onOff },
  ];
}

/**
 * Налаштування контртрендового бота: ті самі поля в усіх трьох (ctr, cts, ctd), з власним префіксом ключів,
 * сито режиму, бік нейтрального ринку й жорсткий горизонт включно.
 */
function counterSettings(id: CounterBotId): SettingSpec[] {
  const g = "Боти" as const;
  const name = botInfo(id).name;
  const KEYS: Record<keyof DualConfig, string> = DUAL_KEYS[id];
  const n = (field: keyof typeof DUAL_LIMITS) => num(DUAL_LIMITS[field].min, DUAL_LIMITS[field].max, DUAL_LIMITS[field].integer);
  const dual: SettingSpec[] = [
    {
      key: KEYS.regime,
      group: g,
      label: `${name}: сито режиму`,
      help:
        "З яким трендом має збігатися бік угоди. market: падіння докуповуються лише в бичачому ринку, ривки продаються лише у ведмежому (настрій — тренд BTC 4h і частка монет вище EMA200 4h). " +
        "coin: те саме, але за трендом самої монети (у бектесті гірше за market). both: обидві умови разом. off: сита немає — у бектесті це −88% капіталу на рік на обох боках.",
      kind: "enum",
      options: [...DUAL_REGIMES],
      check: (v) => ((DUAL_REGIMES as readonly unknown[]).includes(v) ? ok(v) : fail(DUAL_REGIMES.join(", "))),
    },
    {
      key: KEYS.neutral,
      group: g,
      label: `${name}: нейтральний ринок`,
      help:
        "Який бік дозволено, поки ринок не бичачий і не ведмежий. long: лише докупівля падінь — вона спирається на зростаючий дрейф, а продаж ривків ні. both: обидва боки. none: не торгувати зовсім.",
      kind: "enum",
      options: [...DUAL_NEUTRALS],
      check: (v) => ((DUAL_NEUTRALS as readonly unknown[]).includes(v) ? ok(v) : fail(DUAL_NEUTRALS.join(", "))),
    },
    {
      key: KEYS.minTurnoverM,
      group: g,
      label: `${name}: сито обігу, млн $ за добу`,
      help:
        "Монета отримує лімітку, лише якщо за добу перед циклом на ній наторгували стільки мільйонів доларів. 0 — сита немає. " +
        "Навіщо: список бота — топ за капіталізацією (у Counter Trend це 80 монет), і в його хвості трапляються контракти, чия ціна на Bybit ходить осторонь інших бірж (у першому живому місяці 10 угод із 25 припали на таку монету, перп якої відхилявся на 2–7%). Паперовий результат на такій монеті реальним ордером не повторити. Саме через розширення списку сито ввімкнене в Counter Trend, який торгує реальними грошима.",
      kind: "number",
      check: n("minTurnoverM"),
    },
    {
      key: KEYS.maxEntryPct,
      group: g,
      label: `${name}: лімітка не далі, % від ціни`,
      help:
        "Монета, якій глибина в ATR дає більшу відстань, пропускається, а її місце дістається наступній у рейтингу. 0 — стелі немає. " +
        "Навіщо: глибина задана в ATR 1h, а бот вибирає найрухливіші монети, тож у них ATR буває 6–11% ціни — і 3 ATR перетворюються на 20–70% від неї. Такий ордер за годину життя не наливається ніколи: у перші дві доби після переходу на глибоку лімітку зі 190 ордерів 96 стояли далі ніж за 10% від ціни, і з них не налився жоден, а всі 4 наливи прийшли з відстані до 10%. " +
        "Стеля не робить лімітку ближчою за 3 ATR — вона лише не витрачає місце на монету, де 3 ATR недосяжні.",
      kind: "number",
      check: n("maxEntryPct"),
    },
    {
      key: KEYS.slippagePct,
      group: g,
      label: `${name}: проковзування, % ціни`,
      help:
        "Скільки коштує ринкове виконання понад комісію: стоп, вихід за часом і ліквідація. Лімітки (вхід, добір, тейк) проковзування не мають. 0 — не рахується зовсім. " +
        "Бектест рахував його завжди (0.02%), а паперовий рушій ні, тож крива бота виходила кращою за бектестову саме на цю величину.",
      kind: "number",
      check: n("slippagePct"),
    },
    {
      key: KEYS.fillDepthPct,
      group: g,
      label: `${name}: прохід лімітки, % ціни`,
      help:
        "Наскільки ціна має зайти ЗА лімітку, щоб та вважалась виконаною. 0 — досить проходу на тік, як у решти ботів. " +
        "Навіщо: на біржі ордер стоїть у черзі, і дотик-з-розворотом частіше не наливається зовсім, тоді як прохід наскрізь наливається завжди. Для контртренду це зсув саме в бік переможців. Вимога стосується й тейка — він теж лімітка.",
      kind: "number",
      check: n("fillDepthPct"),
    },
    {
      key: KEYS.hardHoldHours,
      group: g,
      label: `${name}: жорсткий вихід, год`,
      help:
        "Закривати позицію за ринком через стільки годин навіть у мінусі. 0 — вимкнено, і тоді позицію в мінусі тримає лише стоп. " +
        "Бектест: будь-яке ненульове значення псує підсумок (−93…−7% річних), бо ріже саме ті позиції, які система виводить у плюс відкатом.",
      kind: "number",
      check: n("hardHoldHours"),
    },
  ];
  return [
    {
      key: botEnabledKey(id),
      group: g,
      label: name,
      help:
        "Паперова торгівля: щогодини лімітки проти тренду на найрухливіших монетах списку, одна позиція з плечем, тейк і стоп у відсотках від суми позиції. Лімітка стоїть не ближче 3 ATR 1h від ціни й тим далі, чим сильніше ціна відійшла від EMA20, тож наливається вона рідко — чекати варто однієї угоди на тиждень, а не щодня. " +
        "Ордери на біржу не йдуть. Вимкнений бот не ставить нових ліміток, але відкриту позицію веде до виходу (зокрема добирає, бо це її план виходу).",
      kind: "enum",
      options: ["on", "off"],
      check: onOff,
    },
    {
      key: KEYS.sides,
      group: g,
      label: `${name}: сторони`,
      help:
        "long: бот купує падіння, але ривки вгору не продає. short: лише продаж ривків. both: обидва боки — без сита режиму це −88% капіталу на рік проти −25% на самих лонгах, бо шортових ліміток удвічі більше й вони витісняють лонги.",
      kind: "enum",
      options: [...COUNTER_SIDES],
      check: (v) => ((COUNTER_SIDES as readonly unknown[]).includes(v) ? ok(v) : fail(COUNTER_SIDES.join(", "))),
    },
    { key: KEYS.topN, group: g, label: `${name}: монет у списку`, help: "Топ за капіталізацією (CoinGecko) з контрактом на Bybit. Список спільний з іншими ботами, але цей бот бере найглибшу його частину.", kind: "number", check: n("topN") },
    { key: KEYS.parts, group: g, label: `${name}: на скільки частин ділиться капітал`, help: "Маржа однієї позиції — 1/частин капіталу бота. 4 частини: 25% капіталу на позицію, 10 частин: 10%, 20 частин: 5%; решта тримається на добори.", kind: "number", check: n("parts") },
    { key: KEYS.pickN, group: g, label: `${name}: ліміток щогодини`, help: "Скільки найрухливіших монет отримує лімітку, поки позиції немає. Не більше за кількість частин.", kind: "number", check: n("pickN") },
    { key: KEYS.leverage, group: g, label: `${name}: плече`, help: "Обсяг позиції = маржа × плече. Чим більше плече, тим ближча ліквідація: при ×5 це рух ціни приблизно на 19.5% проти позиції.", kind: "number", check: n("leverage") },
    { key: KEYS.takePct, group: g, label: `${name}: тейк, % від суми позиції`, help: "Як показує біржа: при плечі 5 тейк 10% — це рух ціни на 2%.", kind: "number", check: n("takePct") },
    { key: KEYS.stopPct, group: g, label: `${name}: стоп, % від суми позиції`, help: "При плечі 5 стоп 25% — це рух ціни на 5% проти позиції. Стоп має стояти далі за поріг добору, інакше добір не встигне спрацювати; 0 вимикає стоп, і тоді позицію закриває лише ліквідація (−97.5% маржі при плечі 5).", kind: "number", check: n("stopPct") },
    { key: KEYS.addLossPct, group: g, label: `${name}: добір при збитку, % від суми позиції`, help: "При плечі 5 збиток 20% — це рух ціни на 4% проти позиції.", kind: "number", check: n("addLossPct") },
    { key: KEYS.addAfterHours, group: g, label: `${name}: добір не раніше, год`, help: "Скільки позиція має прожити, перш ніж бот почне добирати.", kind: "number", check: n("addAfterHours") },
    { key: KEYS.addTakePct, group: g, label: `${name}: тейк після добору, % від суми позиції`, help: "Мета добору — вийти в беззбиток або дрібний плюс, тому тейк переставляється близько до нового середнього входу.", kind: "number", check: n("addTakePct") },
    { key: KEYS.maxAdds, group: g, label: `${name}: доборів не більше`, help: "Кожен добір — ще одна частина капіталу. Разом з першою частиною не більше, ніж частин усього. 0 вимикає добори.", kind: "number", check: n("maxAdds") },
    { key: KEYS.maxHoldHours, group: g, label: `${name}: закривати в плюсі через, год`, help: "Позиція, що прожила стільки й зараз у плюсі, закривається за ринком. У мінусі — лишається до стопа. Перші правила мали 4 години: за бектестом це ріже переможців, бо корекція приходить пізніше, а всі значення від 16 до 120 год дають той самий знак.", kind: "number", check: n("maxHoldHours") },
    { key: KEYS.profileHours, group: g, label: `${name}: вікно профілю обсягу, свічок 1h`, help: "За скільки останніх годин шукається рівень з найбільшим обсягом: 240 — 10 діб.", kind: "number", check: n("profileHours") },
    { key: KEYS.bins, group: g, label: `${name}: смуг у профілі`, help: "На скільки смуг діляться ціни вікна. Більше смуг — точніший рівень, але більше шуму.", kind: "number", check: n("bins") },
    { key: KEYS.minEntryAtr, group: g, label: `${name}: лімітка не ближче, ATR 1h`, help: "Головне число бота. Ближча лімітка виконається одразу, як ринковий ордер, і корекції не дочекається: саме через неї бот «високо купляв». Тейк — це рух ціни на 2% при стартових налаштуваннях, стоп — на 5%, тож для беззбитковості потрібна влучність 71%, і піднімає її лише глибший вхід. За бектестом 1 ATR дає −16% капіталу на рік, 1.5 −9%, 2.5 +7%, а від 3 до 4 ATR у плюсі геть усі комбінації; далі вибірки вже не вистачає. Ціна глибини — угод стає вшестеро менше.", kind: "number", check: n("minEntryAtr") },
    { key: KEYS.maxEntryAtr, group: g, label: `${name}: лімітка не далі, ATR 1h`, help: "Лімітка живе годину: далі ціна до неї не дійде. Має бути з запасом над мінімальною відстанню — якщо сила тренду відсуне лімітку за цю межу, бот не поставить ордер зовсім.", kind: "number", check: n("maxEntryAtr") },
    { key: KEYS.trendFactor, group: g, label: `${name}: наскільки тренд відсуває лімітку`, help: "До мінімальної відстані додається (відхилення ціни від EMA20 1h в ATR) × це число: у сильному русі лімітка стоїть далі. 0 — відстань не залежить від тренду. За бектестом плато 1…2 на вузькому списку монет і 0.5…1 на широкому, тож 1 — середина обох.", kind: "number", check: n("trendFactor") },
    ...dual,
  ];
}

/** Налаштування Volume Spike. */
/**
 * Налаштування одного з трьох нових AI-ботів. Поля ті самі, що в AI Analyst, але власні в кожного:
 * саме ними боти й відрізняються, тож міняти їх означає міняти бота, а не підкручувати спільну ручку.
 */
function aiBotSettings(id: AiExtraId): SettingSpec[] {
  const g = "Сигнали" as const;
  const name = aiBotInfo(id).name;
  const keys = aiKeys(id);
  const d = AI_DEFAULTS[id];
  const bt = AI_BACKTEST[id];
  const n = (field: keyof typeof AI_LIMITS) => num(AI_LIMITS[field].min, AI_LIMITS[field].max, AI_LIMITS[field].integer);
  const oneOf = (list: readonly string[]): Check => (v) => (list.includes(v as string) ? ok(v) : fail(list.join(", ")));
  return [
    {
      key: keys.enabled,
      group: g,
      label: name,
      help:
        `${aiBotInfo(id).edge} Та сама база, що в AI Analyst: код рахує бал і ціни, агент вибирає один варіант або жоден. ` +
        `Бектест 2023-11 — 2026-11: ${bt.perDay} ідеї на добу, ${bt.avgR >= 0 ? "+" : ""}${bt.avgR}R на ідею (навчання ${bt.trainR}, тест ${bt.testR}), ` +
        `але за останні 12 місяців окремо ДІ накриває нуль. Це не ордер: угоду відкриває користувач.`,
      kind: "enum",
      options: ["on", "off"],
      check: onOff,
    },
    {
      key: keys.minRsi1h,
      group: g,
      label: `${name}: RSI 1h у бік угоди не нижче`,
      help: `Фільтр імпульсу (для шорта рахується 100 − RSI). Стартово ${d.minRsi1h}. Поріг на плато: 68 / 70 / 72 дають +0.079 / +0.098 / +0.134R на ідею, а 80 вже −0.048R на тесті. 0 вимикає фільтр.`,
      kind: "number",
      check: (v) => (v === 0 ? ok(0) : num(50, 90)(v)),
    },
    { key: keys.targetR, group: g, label: `${name}: ціль, R від входу`, help: `Стартово ${d.targetR}R. Далека ціль — головна зміна проти AI Analyst: гроші тут робить не влучання в неї, а дрейф ціни за горизонт.`, kind: "number", check: n("targetR") },
    { key: keys.stopAtr, group: g, label: `${name}: стоп, ATR`, help: `Стартово ${d.stopAtr} ATR ${d.stopTf}. Ширший стоп рідше вибиває випадковим рухом, але кожна помилка коштує стільки ж — 1R. Плато: 2 / 2.5 / 3 ATR → +0.062 / +0.054 / +0.046R.`, kind: "number", check: n("stopAtr") },
    { key: keys.stopTf, group: g, label: `${name}: таймфрейм ATR для стопа`, kind: "enum", options: [...AI_STOP_TFS], check: oneOf(AI_STOP_TFS) },
    { key: keys.horizonHours, group: g, label: `${name}: горизонт, год`, help: `Стартово ${d.horizonHours}. Після нього код закриває ідею за ціною ринку. Коротший горизонт у бектесті гірший: 36 / 48 / 72 год → +0.077 / +0.098 / +0.084R.`, kind: "number", check: n("horizonHours") },
    {
      key: keys.style,
      group: g,
      label: `${name}: напрямок`,
      help: "swing: за трендом 1d і 4h. short: за ринком останніх годин. У цій геометрії swing трохи кращий (+0.098R проти +0.080R).",
      kind: "enum",
      options: [...AI_STYLES],
      check: oneOf(AI_STYLES),
    },
    {
      key: keys.entry,
      group: g,
      label: `${name}: вхід`,
      help: "market — за ринком. pullback — лише лімітка на відкаті до опори (монети без опори пропускаються). auto — лімітка, якщо є. У бектесті лімітка гірша за ринок, хоча на живому місяці була найкращою.",
      kind: "enum",
      options: [...AI_ENTRIES],
      check: oneOf(AI_ENTRIES),
    },
    {
      key: keys.regime,
      group: g,
      label: `${name}: сито настрою ринку`,
      help: "market — брати лише бік, у який дивиться ринок. Контртрендовим ботам це сито допомогло, а тут майже нічого не дає (+0.126 проти +0.135R): бал уже враховує настрій.",
      kind: "enum",
      options: [...AI_REGIMES],
      check: oneOf(AI_REGIMES),
    },
    { key: keys.neutral, group: g, label: `${name}: бік у змішаному ринку`, help: "Діє лише з увімкненим ситом настрою.", kind: "enum", options: [...AI_NEUTRALS], check: oneOf(AI_NEUTRALS) },
    { key: keys.minScore, group: g, label: `${name}: бал не нижче`, help: "Нижня межа технічного балу. Перевірено й вимкнено: відбір за балом 90+ дає −0.009R на ідею, тобто сам бал переваги не дає. 0 вимикає.", kind: "number", check: n("minScore") },
  ];
}

function spikeSettings(): SettingSpec[] {
  const g = "Боти" as const;
  const name = botInfo("spk").name;
  const n = (field: keyof typeof SPIKE_LIMITS) => num(SPIKE_LIMITS[field].min, SPIKE_LIMITS[field].max, SPIKE_LIMITS[field].integer);
  const oneOfList = (list: readonly string[]): Check => (v) => (list.includes(v as string) ? ok(v) : fail(list.join(", ")));
  return [
    {
      key: botEnabledKey("spk"),
      group: g,
      label: name,
      help:
        "Паперова торгівля стрибками обсягу: бот щопівгодини перебирає весь свій список монет і шукає свічку 5m, де обсяг у 20 разів вище звичайного. " +
        "Новин він не читає взагалі — такий стрибок сам собою означає, що хтось уже торгує подію. Моделі в ньому немає, рахує лише код. " +
        "Ордери на біржу не йдуть. Вимкнений бот нових позицій не відкриває, але відкриті веде до закриття.",
      kind: "enum",
      options: ["on", "off"],
      check: onOff,
    },
    {
      key: SPIKE_KEYS.direction,
      group: g,
      label: `${name}: напрям угоди`,
      help: "momentum — у бік стрибка. fade — проти нього; у бектесті це найгірші комбінації сітки.",
      kind: "enum",
      options: [...EVENT_DIRECTIONS],
      check: oneOfList(EVENT_DIRECTIONS),
    },
    {
      key: SPIKE_KEYS.sides,
      group: g,
      label: `${name}: сторони`,
      help:
        "both — обидві. Боки тут нестабільні: з порогом обігу лонги кращі (+0.052R проти +0.021R), без нього навпаки (шорти +0.029R проти −0.028R), " +
        "тож ділити їх було б підбором.",
      kind: "enum",
      options: [...EVENT_SIDES],
      check: oneOfList(EVENT_SIDES),
    },
    {
      key: SPIKE_KEYS.minTurnoverM,
      group: g,
      label: `${name}: обіг монети за добу, не менше, млн USDT`,
      help:
        "Головне сито бота й єдине, що відділяє його перевагу від нуля. Бектест: без порога 2.65 угоди на добу й +0.001R на угоду (тест −0.014R), " +
        "≥ 50 млн — 1.35 угоди й +0.034R (тест +0.011R), ≥ 100 млн — 0.94 і +0.033R, ≥ 250 млн — 0.45 і +0.086R (тест +0.031R). " +
        "Тобто частоту тут можна купити лише перевагою. 0 знімає поріг.",
      kind: "number",
      check: n("minTurnoverM"),
    },
    { key: SPIKE_KEYS.topN, group: g, label: `${name}: монет у списку`, help: "Топ за капіталізацією (CoinGecko) з контрактом на Bybit. Весь список сканується щоцикла, тож це головна ціна бота в запитах.", kind: "number", check: n("topN") },
    { key: SPIKE_KEYS.chunk, group: g, label: `${name}: монет на крок циклу`, help: "Кожен запуск будильника має власні ліміти (50 зовнішніх запитів, 10 мс процесора), тож список ділиться на порції. Більше — менше кроків, але більший ризик упертись у ліміт.", kind: "number", check: n("chunk") },
    { key: SPIKE_KEYS.maxPositions, group: g, label: `${name}: позицій разом`, help: "Частоти майже не додає: з 4 до 8 місць бектест дає 2.65 → 3.18 угоди на добу, але просадка росте з 45R до 68R.", kind: "number", check: n("maxPositions") },
    { key: SPIKE_KEYS.minVolMult, group: g, label: `${name}: обсяг свічки, разів до звичайного`, help: "Поріг, на якому бот перевірявся. Сітка (48 комбінацій обсягу й руху) на широкому списку дає мінус на тестовому році в усіх варіантах, тож послаблення порога частоту дає, а перевагу — ні.", kind: "number", check: n("minVolMult") },
    { key: SPIKE_KEYS.minMoveMult, group: g, label: `${name}: рух свічки, не менше типових`, help: "Рух свічки стрибка в типових рухах свічки для цієї монети.", kind: "number", check: n("minMoveMult") },
    { key: SPIKE_KEYS.maxMoveMult, group: g, label: `${name}: рух свічки, не більше типових`, help: "Верхня межа: найсильніші рухи частіше відкочуються. 0 знімає межу.", kind: "number", check: n("maxMoveMult") },
    { key: SPIKE_KEYS.minMovePct, group: g, label: `${name}: рух свічки не менше, %`, help: "Нижня межа в абсолютних відсотках: відсікає шум на спокійних монетах.", kind: "number", check: n("minMovePct") },
    { key: SPIKE_KEYS.volWindow, group: g, label: `${name}: вікно порівняння, свічок 5m`, help: "З чим порівнюються обсяг і рух і за який час рахується обіг: 288 свічок — доба.", kind: "number", check: n("volWindow") },
    { key: SPIKE_KEYS.maxAgeMin, group: g, label: `${name}: стрибок не старший, хв`, help: "Цикл ходить раз на півгодини, тож вікно має бути довше за цикл, інакше стрибок між циклами губиться.", kind: "number", check: n("maxAgeMin") },
    { key: SPIKE_KEYS.stopAtr, group: g, label: `${name}: стоп за входом, ATR 1h`, kind: "number", check: n("stopAtr") },
    { key: SPIKE_KEYS.minStopPct, group: g, label: `${name}: стоп не ближче, %`, kind: "number", check: n("minStopPct") },
    { key: SPIKE_KEYS.targetR, group: g, label: `${name}: тейк, R`, help: "Тейк беруть лише 11% угод: більшість закриває час.", kind: "number", check: n("targetR") },
    { key: SPIKE_KEYS.maxHoldHours, group: g, label: `${name}: найдовше тримати, год`, help: "Саме час і закриває більшість позицій: медіана тримання в бектесті дорівнює цьому значенню.", kind: "number", check: n("maxHoldHours") },
    { key: SPIKE_KEYS.cooldownHours, group: g, label: `${name}: пауза для монети після угоди, год`, help: "Частоти не додає: з 12 годин до 1 бектест дає 2.65 → 2.77 угоди на добу — стрибки по одній монеті рідко йдуть поспіль.", kind: "number", check: n("cooldownHours") },
  ];
}

/** Налаштування Breakout Retest. */
function retestSettings(): SettingSpec[] {
  const g = "Боти" as const;
  const name = botInfo("rts").name;
  const n = (field: keyof typeof RETEST_LIMITS) => num(RETEST_LIMITS[field].min, RETEST_LIMITS[field].max, RETEST_LIMITS[field].integer);
  const oneOfList = (list: readonly string[]): Check => (v) => (list.includes(v as string) ? ok(v) : fail(list.join(", ")));
  return [
    {
      key: botEnabledKey("rts"),
      group: g,
      label: name,
      help:
        "Паперова торгівля пробоєм із відкатом: щопівгодини 20 найгарячіших монет за обігом за добу, пробій попереднього максимуму на 15m, " +
        "лімітка під новим максимумом і тейк на самому максимумі. Через 2 години позиція в плюсі закривається за ринком, у мінусі лишається до стопа. " +
        "Ордери на біржу не йдуть. Вимкнений бот нових ліміток не ставить, але відкриті позиції веде до закриття.",
      kind: "enum",
      options: ["on", "off"],
      check: onOff,
    },
    {
      key: RETEST_KEYS.sides,
      group: g,
      label: `${name}: сторони`,
      help: "За правилами користувача бот бере лише лонг — пробій максимуму вгору. short — дзеркальне правило (пробій мінімуму вниз), both — обидва.",
      kind: "enum",
      options: [...RETEST_SIDES],
      check: oneOfList(RETEST_SIDES),
    },
    { key: RETEST_KEYS.topN, group: g, label: `${name}: монет у списку`, help: "Топ за обігом за добу з тікерів Bybit, а не за капіталізацією: саме обіг показує, де зараз гаряче. Список оновлюється щоцикла одним запитом.", kind: "number", check: n("topN") },
    { key: RETEST_KEYS.chunk, group: g, label: `${name}: монет на крок циклу`, help: "Кожен запуск будильника має власні ліміти (50 зовнішніх запитів, 10 мс процесора), тож список ділиться на порції.", kind: "number", check: n("chunk") },
    { key: RETEST_KEYS.maxPositions, group: g, label: `${name}: позицій і ліміток разом`, help: "За правилами користувача — одна монета одночасно. Лімітка займає місце так само, як позиція.", kind: "number", check: n("maxPositions") },
    { key: RETEST_KEYS.lookback, group: g, label: `${name}: вікно максимуму, свічок 15m`, help: "Скільки свічок перед пробоєм дають «попередній максимум». 20 свічок — 5 годин.", kind: "number", check: n("lookback") },
    { key: RETEST_KEYS.minBreakPct, group: g, label: `${name}: закриття за рівнем, не менше %`, help: "Пробоєм вважається саме закриття за рівнем: прокол тінню найчастіше означає збір стопів, а не рух.", kind: "number", check: n("minBreakPct") },
    { key: RETEST_KEYS.maxAgeBars, group: g, label: `${name}: пробій не старший, свічок 15m`, help: "Цикл ходить раз на півгодини (2 свічки), тож вікно має бути довше за цикл, інакше пробій між циклами губиться.", kind: "number", check: n("maxAgeBars") },
    { key: RETEST_KEYS.minRangeAtr, group: g, label: `${name}: висота пробою, не менше ATR 15m`, help: "Висота пробою — це і є відстань до тейка. З крихітної нема чого брати: комісії з'їдають її повністю.", kind: "number", check: n("minRangeAtr") },
    { key: RETEST_KEYS.entryPullback, group: g, label: `${name}: лімітка нижче максимуму, частка висоти`, help: "0.5 — половина відкату, 1 — рівно той рівень, який пробили. Що глибше, то рідше наливається лімітка, зате більший тейк у R.", kind: "number", check: n("entryPullback") },
    { key: RETEST_KEYS.targetGap, group: g, label: `${name}: тейк нижче максимуму, частка висоти`, help: "0 — тейк рівно на максимумі, як задав користувач. Більше нуля ставить його трішки раніше за рівень, щоб лімітка встигла налитись.", kind: "number", check: n("targetGap") },
    { key: RETEST_KEYS.stopAtr, group: g, label: `${name}: стоп за входом, ATR 15m`, help: "У правилах користувача стопа немає, але без нього позиція не має ні визначеного ризику, ні R, у якому порахований кожен бектест проєкту.", kind: "number", check: n("stopAtr") },
    { key: RETEST_KEYS.minStopPct, group: g, label: `${name}: стоп не ближче, %`, kind: "number", check: n("minStopPct") },
    { key: RETEST_KEYS.orderTtlMin, group: g, label: `${name}: лімітка живе, хв`, help: "Невиконана лімітка знімається, і наступний цикл ставить нову вже за свіжими рівнями.", kind: "number", check: n("orderTtlMin") },
    { key: RETEST_KEYS.maxHoldHours, group: g, label: `${name}: вихід за часом у плюсі, год`, help: "Правило користувача: якщо за цей час тейк не спрацював, а позиція в плюсі, бот виходить за ринком. У мінусі позиція лишається.", kind: "number", check: n("maxHoldHours") },
    { key: RETEST_KEYS.hardHoldHours, group: g, label: `${name}: жорсткий вихід у мінусі, год`, help: "0 — позиція в мінусі тримається до стопа, як задав користувач. Більше нуля закриває її за часом попри мінус.", kind: "number", check: n("hardHoldHours") },
    { key: RETEST_KEYS.cooldownHours, group: g, label: `${name}: пауза для монети після угоди, год`, kind: "number", check: n("cooldownHours") },
    { key: RETEST_KEYS.minTurnoverM, group: g, label: `${name}: обіг монети за добу, не менше, млн $`, help: "Додаткове сито поверх списку: 0 — без порога, бо сам список уже відсортований за обігом.", kind: "number", check: n("minTurnoverM") },
  ];
}

/** Налаштування Event Driven. */
function eventSettings(): SettingSpec[] {
  const g = "Боти" as const;
  const name = botInfo("evt").name;
  const n = (field: keyof typeof EVENT_LIMITS) => num(EVENT_LIMITS[field].min, EVENT_LIMITS[field].max, EVENT_LIMITS[field].integer);
  const oneOfList = (list: readonly string[]): Check => (v) => (list.includes(v as string) ? ok(v) : fail(list.join(", ")));
  return [
    {
      key: botEnabledKey("evt"),
      group: g,
      label: name,
      help:
        "Паперова торгівля подіями: лістинги й делістинги з оголошень Bybit і новини високого впливу зі стрічок. " +
        "Подія стає угодою лише тоді, коли ціна вже рухається в її бік на підвищеному обсязі і з цим згоден агент «Підтвердження події». " +
        "Ордери на біржу не йдуть. Вимкнений бот нових позицій не відкриває, але відкриті веде до закриття. " +
        "Стартово вимкнений: цінову частину перевірено бектестом, новинну й модельну — ні.",
      kind: "enum",
      options: ["on", "off"],
      check: onOff,
    },
    {
      key: "evt_fast_pulse",
      group: g,
      label: `${name}: швидкий Cron оголошень`,
      help:
        "Окремий Cron раз на 2 хвилини опитує оголошення Bybit (два запити) і, якщо є нове по монеті списку, одразу ставить крок бота. " +
        "Вимкнути можна: бектест виграшу від швидкості не показав (вхід через 0 і через 60 хвилин дає майже те саме), " +
        "і тоді оголошення розглядаються раз на годину разом із новинами.",
      kind: "enum",
      options: ["on", "off"],
      check: onOff,
    },
    {
      key: EVENT_KEYS.direction,
      group: g,
      label: `${name}: напрям угоди`,
      help: "momentum — у бік руху, яким ринок відповів на подію. fade — проти нього; у бектесті це найгірші комбінації сітки, тож значення лишене лише як налаштування.",
      kind: "enum",
      options: [...EVENT_DIRECTIONS],
      check: oneOfList(EVENT_DIRECTIONS),
    },
    {
      key: EVENT_KEYS.sides,
      group: g,
      label: `${name}: сторони`,
      help: "both — обидві. У бектесті лонги кращі (+0.103R проти +0.050R на угоду), але ділити боки на такому довірчому інтервалі було б підбором.",
      kind: "enum",
      options: [...EVENT_SIDES],
      check: oneOfList(EVENT_SIDES),
    },
    {
      key: EVENT_KEYS.minImpact,
      group: g,
      label: `${name}: найслабший вплив новини`,
      help: "Рівень від сортувальника, з якого новина взагалі розглядається. Оголошення біржі цього порога не проходять: вони з першоджерела.",
      kind: "enum",
      options: [...EVENT_IMPACTS],
      check: oneOfList(EVENT_IMPACTS),
    },
    {
      key: EVENT_KEYS.requireAi,
      group: g,
      label: `${name}: потрібна згода моделі`,
      help: "off робить бота суто кодовим: подію беруть пороги підтвердження без агента. on витрачає один виклик моделі на кожну подію, що дійшла до цього сита.",
      kind: "enum",
      options: ["on", "off"],
      check: onOff,
    },
    { key: EVENT_KEYS.topN, group: g, label: `${name}: монет у списку`, help: "Топ за капіталізацією (CoinGecko) з контрактом на Bybit. Подію по монеті поза списком бот не торгує.", kind: "number", check: n("topN") },
    { key: EVENT_KEYS.maxPositions, group: g, label: `${name}: позицій разом`, kind: "number", check: n("maxPositions") },
    { key: EVENT_KEYS.minVolMult, group: g, label: `${name}: обсяг після події, разів до звичайного`, help: "Головне сито. У бектесті залежність монотонна й без вершини: 10× дає −0.014R на угоду, 20× +0.025R, 30× +0.037R, 50× +0.087R, але подій стає відповідно менше (2.8 / 1.2 / 0.6 / 0.19 на добу).", kind: "number", check: n("minVolMult") },
    { key: EVENT_KEYS.minMoveMult, group: g, label: `${name}: рух після події, не менше типових`, help: "Рух від моменту події в типових рухах свічки для цієї монети, з поправкою на довжину відрізка.", kind: "number", check: n("minMoveMult") },
    { key: EVENT_KEYS.maxMoveMult, group: g, label: `${name}: рух після події, не більше типових`, help: "Верхня межа дає більшу частину переваги: без неї бектест показує +0.025R і просадку 52R, з нею (10) +0.072R і просадку 20R. Найсильніші рухи частіше відкочуються. 0 знімає межу.", kind: "number", check: n("maxMoveMult") },
    { key: EVENT_KEYS.minMovePct, group: g, label: `${name}: рух після події не менше, %`, help: "Нижня межа в абсолютних відсотках: відсікає шум на спокійних монетах, де типовий рух свічки дрібний.", kind: "number", check: n("minMovePct") },
    { key: EVENT_KEYS.volWindow, group: g, label: `${name}: вікно порівняння, свічок 5m`, help: "З чим порівнюються обсяг і рух: 288 свічок — доба.", kind: "number", check: n("volWindow") },
    { key: EVENT_KEYS.maxAgeMin, group: g, label: `${name}: подія не старша, хв`, help: "Подію, старшу за це, бот не торгує: пізній вхід купує вже відпрацьований рух.", kind: "number", check: n("maxAgeMin") },
    { key: EVENT_KEYS.minRelevance, group: g, label: `${name}: релевантність новини не нижче`, help: "Оцінка сортувальника від 0 до 1. Оголошень біржі не стосується.", kind: "number", check: n("minRelevance") },
    { key: EVENT_KEYS.minProb, group: g, label: `${name}: поріг імовірності моделі, %`, help: "Агент дає ймовірність, що позиція закриється в плюсі. Базова частота в бектесті — 50%, тож поріг вище 50% відхилятиме більшість подій.", kind: "number", check: n("minProb") },
    { key: EVENT_KEYS.maxAiPerDay, group: g, label: `${name}: викликів моделі за добу не більше`, help: "Власний ліміт бота, окремо від місячної стелі витрат. 0 зупиняє виклики: події записуються з рішенням ai_budget.", kind: "number", check: n("maxAiPerDay") },
    { key: EVENT_KEYS.stopAtr, group: g, label: `${name}: стоп за входом, ATR 1h`, help: "Подія сама собою розгойдує ціну, тож вузький стоп у бектесті виразно гірший за 3 ATR.", kind: "number", check: n("stopAtr") },
    { key: EVENT_KEYS.minStopPct, group: g, label: `${name}: стоп не ближче, %`, kind: "number", check: n("minStopPct") },
    { key: EVENT_KEYS.targetR, group: g, label: `${name}: тейк, R`, help: "Тейк беруть близько 11% угод: більшість закриває час, а не ціль.", kind: "number", check: n("targetR") },
    { key: EVENT_KEYS.maxHoldHours, group: g, label: `${name}: найдовше тримати, год`, help: "Після цього позиція закривається за ринком. Медіана тримання в бектесті дорівнює цьому значенню: саме час і закриває більшість позицій.", kind: "number", check: n("maxHoldHours") },
    { key: EVENT_KEYS.cooldownHours, group: g, label: `${name}: пауза для монети після угоди, год`, help: "Скільки бот не бере нових подій по тій самій монеті, щоб одна історія не стала кількома однаковими ставками.", kind: "number", check: n("cooldownHours") },
  ];
}

/** Налаштування Funding Carry. */
function carrySettings(): SettingSpec[] {
  const g = "Боти" as const;
  const name = botInfo("carry").name;
  const n = (field: keyof typeof CARRY_LIMITS) => num(CARRY_LIMITS[field].min, CARRY_LIMITS[field].max, CARRY_LIMITS[field].integer);
  return [
    {
      key: botEnabledKey("carry"),
      group: g,
      label: name,
      help: "Паперова торгівля: спот у лонг і шорт контракту на той самий обсяг, дохід — фандинг. Ордери на біржу не йдуть. Вимкнений бот не входить, а відкриті позиції веде, поки фандинг не впаде нижче порогу виходу.",
      kind: "enum",
      options: ["on", "off"],
      check: onOff,
    },
    { key: CARRY_KEYS.topN, group: g, label: `${name}: монет у списку`, help: "Скільки монет з найбільшою капіталізацією, що мають контракт і спот на Bybit, бот розглядає для входу.", kind: "number", check: n("topN") },
    { key: CARRY_KEYS.lookbackDays, group: g, label: `${name}: середній фандинг за, діб`, help: "Вхід і вихід вирішує сума ставок за стільки останніх діб, приведена до % річних. Коротше вікно — більше входів і виходів і більше комісій.", kind: "number", check: n("lookbackDays") },
    { key: CARRY_KEYS.entryApr, group: g, label: `${name}: вхід від, % річних`, help: "Нова позиція відкривається, коли фандинг монети не нижче цього порогу. Найвищий фандинг — першим.", kind: "number", check: n("entryApr") },
    { key: CARRY_KEYS.exitApr, group: g, label: `${name}: вихід нижче, % річних`, help: "Позиція закривається, коли фандинг падає нижче. Не вище порогу входу: проміжок між ними не дає входити й виходити щодня.", kind: "number", check: n("exitApr") },
    { key: CARRY_KEYS.maxPositions, group: g, label: `${name}: позицій одночасно`, help: "Кожна позиція — така частка капіталу бота.", kind: "number", check: n("maxPositions") },
  ];
}

/** Налаштування Trend Basket. */
function trendSettings(): SettingSpec[] {
  const g = "Боти" as const;
  const name = botInfo("trend").name;
  const n = (field: keyof typeof TREND_LIMITS) => num(TREND_LIMITS[field].min, TREND_LIMITS[field].max, TREND_LIMITS[field].integer);
  return [
    {
      key: botEnabledKey("trend"),
      group: g,
      label: name,
      help: "Паперова торгівля: раз на добу лонг монет списку, що закрились вище денної середньої, частки за волатильністю. Ордери на біржу не йдуть. Вимкнений бот закриває позиції на наступному циклі.",
      kind: "enum",
      options: ["on", "off"],
      check: onOff,
    },
    { key: TREND_KEYS.topN, group: g, label: `${name}: монет у списку`, help: "Найбільші за капіталізацією з контрактом на Bybit. Монета в позиції тримається, поки вона у вдвічі ширшому списку.", kind: "number", check: n("topN") },
    { key: TREND_KEYS.smaDays, group: g, label: `${name}: середня, діб`, help: "Лонг, коли денне закриття вище простої середньої за стільки діб. У бектесті 20 і 50 близькі, 100 гірше.", kind: "number", check: n("smaDays") },
    { key: TREND_KEYS.volDays, group: g, label: `${name}: волатильність за, діб`, help: "Стандартне відхилення денних доходностей за стільки діб, у річному виразі.", kind: "number", check: n("volDays") },
    { key: TREND_KEYS.targetVol, group: g, label: `${name}: цільова волатильність позиції`, help: "Частка монети = (1 / монет у списку) × ціль / її волатильність, не більше подвійної рівної частки; сума не більше капіталу. 0.5 — 50% річних.", kind: "number", check: n("targetVol") },
    { key: TREND_KEYS.band, group: g, label: `${name}: смуга перебалансування`, help: "Частка міняється, лише коли ціль відійшла від поточної більше ніж на цю частку цілі. Менша смуга — точніші частки, але більше комісій.", kind: "number", check: n("band") },
    { key: TREND_KEYS.sides, group: g, label: `${name}: сторони`, help: "long: нижче середньої без позиції. both: нижче середньої шорт — у бектесті гірше.", kind: "enum", options: ["long", "both"], check: (v) => (v === "long" || v === "both" ? ok(v) : fail("long або both")) },
  ];
}

const nullable = (inner: Check): Check => (v) => (v === null ? ok(null) : inner(v));

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const clock: Check = (v) => (typeof v === "string" && CLOCK.test(v) ? ok(v) : fail("час у форматі ГГ:ХХ"));

const SYMBOL = /^[A-Z0-9]{2,20}USDT$/;

const onOff: Check = (v) => (v === "on" || v === "off" ? ok(v) : fail("on або off"));

const symbols = (what: string): Check => (v) => {
  if (!Array.isArray(v) || v.length === 0 || v.length > 30) return fail(`від 1 до 30 ${what}`);
  const list = [...new Set(v.map((s) => (typeof s === "string" ? s.trim().toUpperCase() : "")))];
  const bad = list.find((s) => !SYMBOL.test(s));
  return bad !== undefined ? fail(`невідомий формат: ${bad || "порожньо"}`) : ok(list);
};

const symbol: Check = (v) => {
  const s = typeof v === "string" ? v.trim().toUpperCase() : "";
  return SYMBOL.test(s) ? ok(s) : fail("символ контракту, наприклад SPYUSDT");
};

const feeds: Check = (v) => {
  if (!Array.isArray(v) || v.length > 10) return fail("до 10 стрічок");
  const out: { source: string; url: string }[] = [];
  for (const f of v) {
    const { source, url } = (f ?? {}) as { source?: unknown; url?: unknown };
    if (typeof source !== "string" || !/^[\w.-]{1,40}$/.test(source)) return fail("назва стрічки: латиниця, цифри, до 40 символів");
    try {
      if (typeof url !== "string" || new URL(url).protocol !== "https:") throw new Error();
    } catch {
      return fail(`адреса має починатися з https: ${String(url)}`);
    }
    out.push({ source, url });
  }
  return ok(out);
};

/**
 * Реальна торгівля одного бота: вісім полів зі стартовими значеннями з `liveDefaults`.
 * Усі приховані (`hidden`) — їх редагує сторінка бота в розділі «Трейдінг», а не список налаштувань.
 */
function liveSettings(id: LiveBotId): SettingSpec[] {
  const k = liveKeys(id);
  const d = liveDefaults(id);
  const { name } = botInfo(id);
  const g = "Трейдінг" as const;
  const n = (field: keyof typeof LIVE_LIMITS) => num(LIVE_LIMITS[field].min, LIVE_LIMITS[field].max, LIVE_LIMITS[field].integer);
  const oneOf = (list: readonly string[]): Check => (v) => (list.includes(v as string) ? ok(v) : fail(list.join(", ")));
  return [
    {
      key: k.status,
      group: g,
      label: `${name}: реальна торгівля`,
      help: "off — бота немає в розділі «Трейдінг». running — намір бота повторюється на біржі. paused — відкрите ведеться далі (стоп підтягується, вихід виконується), нових входів немає.",
      kind: "enum",
      options: [...LIVE_STATUSES],
      check: oneOf(LIVE_STATUSES),
      hidden: true,
    },
    { key: k.exchange, group: g, label: `${name}: біржа`, help: "Binance відповідає рушію в ЄС 451, тож робоча біржа — Bybit.", kind: "enum", options: [...LIVE_EXCHANGES], check: oneOf(LIVE_EXCHANGES), hidden: true },
    {
      key: k.leverage,
      group: g,
      label: `${name}: плече`,
      help: `Плече на біржі. Стартово ${d.leverage}. Плече не змінює правил бота: воно лише множить і прибуток, і збиток, а разом з ними наближає ціну ліквідації.`,
      kind: "number",
      check: n("leverage"),
      hidden: true,
    },
    { key: k.margin, group: g, label: `${name}: маржа`, help: "isolated — збиток позиції обмежений її маржею; cross — усім балансом рахунку.", kind: "enum", options: [...MARGIN_MODES], check: oneOf(MARGIN_MODES), hidden: true },
    {
      key: k.capitalMode,
      group: g,
      label: `${name}: звідки капітал`,
      help: "fixed — число з поля «капітал бота». account — кошти рахунку на момент кроку (баланс разом із відкритим результатом): розмір позиції сам іде за рахунком у обидва боки. Вільна маржа тут не береться навмисно — вона падає, щойно відкрито позицію, і кожна наступна позиція виходила б меншою за попередню.",
      kind: "enum",
      options: [...LIVE_CAPITAL_MODES],
      check: oneOf(LIVE_CAPITAL_MODES),
      hidden: true,
    },
    { key: k.capitalUsd, group: g, label: `${name}: капітал бота, $`, help: "Скільки коштів рахунку виділено цьому боту. Від цього числа рахується розмір кожної позиції, якщо капітал стоїть у режимі fixed.", kind: "number", check: n("capitalUsd"), hidden: true },
    {
      key: k.riskPct,
      group: g,
      label: `${name}: ризик на угоду, % капіталу бота`,
      help: "Для ботів, чий облік в R: розмір позиції — ризик поділити на відстань до стопа, тож 1R на біржі означає рівно стільки ж, скільки 1R на папері. Боти у % капіталу (контртрендові, Trend Basket) беруть частку з правил самої стратегії.",
      kind: "number",
      check: n("riskPct"),
      hidden: true,
    },
    { key: k.maxOrderUsd, group: g, label: `${name}: стеля обсягу ордера, $`, help: "Запобіжник: ордер більшого обсягу (ціна × кількість) не ставиться взагалі, а зрізається до цієї межі.", kind: "number", check: n("maxOrderUsd"), hidden: true },
    {
      key: k.entryGraceMin,
      group: g,
      label: `${name}: вікно запізнілого входу, хв`,
      help: "Лише для ботів, які входять за ринком (подія, стрибок, пробій каналу): скільки хвилин після паперового входу ще можна увійти на біржі. Лімітку не наздоганяють ніколи, хоч би що тут стояло.",
      kind: "number",
      check: n("entryGraceMin"),
      hidden: true,
    },
  ];
}

export const SETTINGS: SettingSpec[] = [
  { key: "deposit_usd", group: "Ризик", label: "Депозит, $", help: "Для розміру позиції в сповіщеннях; порожньо, якщо не потрібно.", kind: "nullable-number", check: nullable(num(1, 100_000_000)) },
  { key: "risk_per_trade_pct", group: "Ризик", label: "Ризик на угоду, % депозиту", kind: "number", check: num(0.1, 5) },
  { key: "fee_maker_pct", group: "Ризик", label: "Комісія maker, %", help: "Лімітні ордери: вхід у зоні й цілі. Ф'ючерси Binance, VIP 0: 0.02%.", kind: "number", check: num(0, 0.5) },
  { key: "fee_taker_pct", group: "Ризик", label: "Комісія taker, %", help: "Ринкові ордери: стоп, беззбиток, закриття за часом і вхід, якщо ціна вже за серединою зони. Ф'ючерси Binance, VIP 0: 0.05%.", kind: "number", check: num(0, 0.5) },
  {
    key: "signals_enabled",
    group: "Сигнали",
    label: "Сигнали",
    help: "Вимкнені: рушій не шукає нових сетапів, не кличе аналітика й скептика, а відкриті сигнали доводить до виходу зі сповіщеннями про стоп і вихід. Екранів сигналів у застосунку немає: увімкнеш — вони знову зʼявляться в базі, але дивитись їх доведеться через API.",
    kind: "enum",
    options: ["on", "off"],
    check: onOff,
  },
  { key: "min_stop_pct", group: "Сигнали", label: "Стоп не ближче, % від входу", help: "Кандидати з ближчим стопом відсіюються до моделі: на них комісії з'їдають надто велику частку R. 0 вимикає перевірку.", kind: "number", check: num(0, 10) },
  { key: "skeptic_threshold", group: "Сигнали", label: "Поріг скептика", help: "Частка від 0.3 до 0.95: 0.45 означає 45%. Скептик оцінює, чи пройде ціна +1R до закриття позиції; у бектесті так буває в 48% угод, тож поріг вище 0.5 відхиляє майже всіх кандидатів.", kind: "number", check: num(0.3, 0.95) },
  { key: "max_active_signals", group: "Сигнали", label: "Відкритих сигналів не більше", help: "Що більше місць, то частіше сигнали, але й більший ризик одночасно: 10 відкритих по 0.5% депозиту — це 5%.", kind: "number", check: num(1, 15, true) },
  { key: "max_candidates_per_scan", group: "Сигнали", label: "Кандидатів до моделі за скан", help: "Якщо пробоїв більше, до моделі йдуть найсильніші.", kind: "number", check: num(1, 10, true) },
  { key: "signal_max_hold_hours", group: "Сигнали", label: "Найдовше тримати позицію, год", help: "Позицію закриває стоп, вихід за каналом 4h або цей ліміт. Коротший ліміт швидше звільняє місце для нових сигналів: у бектесті 120 год дали більше сигналів без втрати середнього результату. Не більше 480 год: супровід іде за свічками 1h, а кеш тримає ~20 днів.", kind: "number", check: num(4, 480) },
  { key: "pick_enabled", group: "Сигнали", bot: AI_BOT.id, label: "Ідея скану", help: "Щопів години одна монета, напрямок і вхід, найкращі за технічним аналізом і на думку агента «Ідея скану». Це не сигнал: без скептика й сповіщень.", kind: "enum", options: ["on", "off"], check: onOff },
  {
    key: "pick_style",
    group: "Сигнали",
    bot: AI_BOT.id,
    label: "Напрямок ідеї скану",
    help: "swing: за трендом 1d і 4h. short: за ринком останніх годин (тренд BTC і монети на 1h і 15m, частка монет вище EMA20 1h), тож у глобальному спаді денний відскок дає лонги. У бектесті за 3 роки без фільтра імпульсу обидва в середньому ≈ 0R; swing добре заробляє в сильному тренді й програє в боковику, short рівніший, але в тренді заробляє менше.",
    kind: "enum",
    options: ["swing", "short"],
    check: (v) => (v === "short" || v === "swing" ? ok(v) : fail("short або swing")),
  },
  {
    key: "pick_min_rsi_1h",
    group: "Сигнали",
    bot: AI_BOT.id,
    label: "Ідея скану: RSI 1h у бік угоди не нижче",
    help: "Фільтр імпульсу: ідея лише там, де ціна вже рухається в бік угоди (для шорта рахується 100 − RSI), і вхід лише за ринком. У бектесті за 3 роки: без фільтра 18 ідей на добу і −0.01R на ідею, з порогом 65 — 7 на добу і +0.03R, з 70 — 4 на добу і +0.04R. 0 вимикає фільтр.",
    kind: "number",
    check: (v) => (v === 0 ? ok(0) : num(50, 90)(v)),
  },
  { key: "pick_horizon_hours", group: "Сигнали", bot: AI_BOT.id, label: "Горизонт ідеї скану, год", help: "За цей час ціна має дійти до цілі 2R раніше за стоп; інакше ідея закривається за часом. Лімітний вхід, що не виконався за цей час, скасовується.", kind: "number", check: num(4, 96) },
  ...AI_EXTRA_IDS.flatMap((id) => forBot(id, aiBotSettings(id))),
  ...forBot("hvt", botSettings("hvt")),
  ...forBot("hvb", botSettings("hvb")),
  ...CHANNEL_BOT_IDS.flatMap((id) => forBot(id, channelSettings(id))),
  ...forBot("carry", carrySettings()),
  ...forBot("trend", trendSettings()),
  ...forBot("vp", profileSettings()),
  ...COUNTER_BOT_IDS.flatMap((id) => forBot(id, counterSettings(id))),
  ...forBot("evt", eventSettings()),
  ...forBot("spk", spikeSettings()),
  ...forBot("rts", retestSettings()),
  {
    key: LIVE_ENABLED_KEY,
    group: "Трейдінг",
    label: "Реальна торгівля",
    help:
      "Головний вимикач розділу «Трейдінг». off — на біржу не йде нічого, хоч би що стояло в кожного бота; відкриті на біржі позиції лишаються як є, і закривати їх треба руками або знову увімкнувши. " +
      "Увага: тут ідеться про справжні гроші на рахунку Bybit чи Binance. Жоден бот проєкту не має підтвердженої переваги — за перший місяць форвард-тесту чотири R-боти дали −37.33R на 365 угодах.",
    kind: "enum",
    options: ["on", "off"],
    check: onOff,
  },
  ...LIVE_BOT_IDS.flatMap((id) => liveSettings(id)),
  { key: "signal_cooldown_hours", group: "Сигнали", label: "Пауза для того самого сетапу по монеті, год", kind: "number", check: num(0, 72) },
  { key: "macro_blackout_hours", group: "Сигнали", label: "Без нових сигналів до макроподії, год", kind: "number", check: num(0, 24) },
  {
    key: "macro_events",
    group: "Сигнали",
    label: "Макроподії",
    help: "Рядок на подію: дата й час у UTC, потім назва. Наприклад: 2026-12-16 19:00 ФРС",
    kind: "macro",
    check: (v) => {
      if (!Array.isArray(v) || v.length > 100) return fail("до 100 подій");
      const out: { at: string; name: string }[] = [];
      for (const e of v) {
        const at = typeof e === "string" ? e : (e as { at?: unknown })?.at;
        const name = typeof e === "object" && e !== null && typeof (e as { name?: unknown }).name === "string" ? (e as { name: string }).name.trim().slice(0, 60) : "";
        const t = typeof at === "string" ? Date.parse(at) : NaN;
        if (!Number.isFinite(t)) return fail(`незрозуміла дата: ${String(at)}`);
        out.push({ at: new Date(t).toISOString(), name });
      }
      return ok(out.sort((a, b) => a.at.localeCompare(b.at)));
    },
  },
  {
    key: "quiet_hours",
    group: "Сповіщення",
    label: "Тихі години",
    help: "У цей час сповіщення про нові сигнали не надсилаються. Стоп і вихід із позиції приходять завжди.",
    kind: "quiet",
    check: (v) => {
      if (v === null) return ok(null);
      const q = v as { from?: unknown; to?: unknown };
      if (!clock(q.from).ok || !clock(q.to).ok) return fail("початок і кінець у форматі ГГ:ХХ");
      return ok({ from: q.from, to: q.to });
    },
  },
  { key: "max_signal_pushes_per_day", group: "Сповіщення", label: "Сповіщень про нові сигнали на добу", help: "Стоп і вихід із позиції приходять завжди й цей ліміт не витрачають.", kind: "number", check: num(0, 50, true) },
  {
    key: "timezone",
    group: "Сповіщення",
    label: "Часовий пояс",
    kind: "timezone",
    check: (v) => {
      if (typeof v !== "string" || v.length > 60) return fail("назва часового поясу IANA");
      try {
        new Intl.DateTimeFormat("en", { timeZone: v });
        return ok(v);
      } catch {
        return fail("невідомий часовий пояс");
      }
    },
  },
  { key: "watchlist", group: "Ринок", label: "Монети", help: "Ф'ючерси USDT через кому, до 30.", kind: "symbols", check: symbols("монет") },
  { key: "market_source", group: "Ринок", label: "Джерело даних", help: "auto: Binance, а якщо він недоступний з ЄС, то Bybit.", kind: "enum", options: ["auto", "binance", "bybit"], check: (v) => (v === "auto" || v === "binance" || v === "bybit" ? ok(v) : fail("auto, binance або bybit")) },
  {
    key: "stocks_enabled",
    group: "Акції",
    label: "Режим акцій",
    help: "Безстрокові USDT-контракти Bybit на акції та ETF США: свій скан, сигнали, ідеї й новини. Нові сигнали й ідеї лише в основну сесію NYSE (9:30–16:00 за Нью-Йорком). Ризик, пороги й ліміти спільні з крипто, місця для сигналів рахуються окремо.",
    kind: "enum",
    options: ["on", "off"],
    check: onOff,
  },
  { key: "stocks_watchlist", group: "Акції", label: "Акції", help: "Контракти Bybit через кому, до 30: AAPLUSDT, NVDAUSDT, ETF SPYUSDT… Символу без контракту на Bybit скан не знайде й напише про це в пульсі.", kind: "symbols", check: symbols("акцій") },
  { key: "stocks_benchmark", group: "Акції", label: "Орієнтир ринку", help: "Замість BTC: його тренд 4h разом із часткою акцій вище EMA200 визначає настрій ринку. Скан бере його завжди, навіть якщо його немає в списку.", kind: "symbol", check: symbol },
  { key: "stocks_news_feeds", group: "Акції", label: "Стрічки новин фондового ринку", help: "Рядок на стрічку: назва, потім адреса https.", kind: "feeds", check: feeds },
  { key: "news_feeds", group: "Модель і дані", label: "Стрічки новин", help: "Крипто. Рядок на стрічку: назва, потім адреса https.", kind: "feeds", check: feeds },
  { key: "retention_days", group: "Модель і дані", label: "Зберігати знімки й новини, днів", kind: "number", check: num(7, 365, true) },
  { key: "playbook_min_days", group: "Модель і дані", label: "Нова версія правил не частіше ніж раз на, днів", kind: "number", check: num(0, 60, true) },
];

const BY_KEY = new Map(SETTINGS.map((s) => [s.key, s]));

/** Перевіряє зміни. Невідомі ключі відкидаються як помилка, щоб не писати сміття в базу. */
export function validateSettings(changes: Record<string, unknown>): { values: Record<string, unknown>; errors: Record<string, string> } {
  const values: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const [key, raw] of Object.entries(changes)) {
    const spec = BY_KEY.get(key);
    if (!spec) {
      errors[key] = "невідоме налаштування";
      continue;
    }
    const res = spec.check(raw);
    if (res.ok) values[key] = res.value;
    else errors[key] = res.error;
  }
  return { values, errors };
}

export const SETUP_KEYS = ["trend_breakout"] as const;

/** Перевірка нової версії правил сетапів: усі три сетапи, розумна довжина. */
export function validatePlaybook(raw: unknown): { ok: true; rules: Record<string, string> } | { ok: false; error: string } {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return { ok: false, error: "потрібні правила сетапів" };
  const rules: Record<string, string> = {};
  for (const key of SETUP_KEYS) {
    const text = typeof r[key] === "string" ? (r[key] as string).trim() : "";
    if (text.length < 50 || text.length > 3000) return { ok: false, error: `${key}: від 50 до 3000 символів` };
    rules[key] = text;
  }
  return { ok: true, rules };
}
