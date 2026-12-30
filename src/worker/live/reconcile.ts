import {
  clientId,
  liveSize,
  orderStamp,
  parseClientId,
  type LiveBotId,
  type LiveConfig,
  type LiveInstrument,
  type LiveIntent,
  type LiveSize,
} from "../../shared/live";
import type { ExchangeOrder, ExchangePosition } from "../exchange/types";

/**
 * Звірка наміру бота зі станом рахунку: чисті функції, жодних запитів.
 *
 * Вхід — намір (що на біржі має бути зараз, за паперовими таблицями бота) і факт (ордери й позиції
 * рахунку). Вихід — список дій. Рушій просто виконує дії по черзі; рішення про те, ЩО торгувати,
 * ухвалив бот, а не цей код.
 *
 * Правила, які варто читати як правила, а не як деталі:
 *
 * 1. Чужого не чіпаємо. Ордер без нашого `clientId` (поставлений руками на тому самому рахунку)
 *    не скасовується й не рахується своїм.
 * 2. Пропущений вхід не наздоганяється. Якщо папір уже в позиції, а на біржі її немає, намір
 *    позначається `missed`: лімітка на біржі стоїть у черзі й часто не наливається саме там, де
 *    папір «виконався» дотиком. Виняток — боти, які входять за ринком: їм дається вікно
 *    `entryGraceMin` хвилин, бо для них пізній вхід за ринком — це та сама угода з гіршою ціною,
 *    а не інша стратегія.
 * 3. Пауза зупиняє лише нові входи. Захист, підтягування стопа й виходи працюють завжди: кинути
 *    відкриту позицію без стопа небезпечніше за будь-яку угоду.
 * 4. Позиція, якої немає в намірі, закривається reduce-only за ринком. Це головний механізм
 *    виходу: бот закрив паперову позицію (стоп, тейк, час) — значить, на біржі її теж не має бути.
 *    «Немає в намірі» означає саме монету: позицію в монеті, по якій у бота стоїть будь-який намір
 *    (зокрема лімітка, що ще чекає), ми не закриваємо. Біржа наливає ордер раніше, ніж паперовий
 *    крок це побачить, і в цьому вікні намір ще каже «лімітка», а позиція вже є — закриття тут
 *    означало б вихід одразу після входу, щоциклу й за комісію. Ціна помилки несиметрична: зайво
 *    закрита позиція — це збиток, а зайвий цикл з відкритою позицією минає сам, щойно бот прибере
 *    свій ордер.
 * 5. Розмір підганяється лише там, де цього хоче стратегія (`resize`, тобто Trend Basket з його
 *    смугою перебалансування). Решті ботів часткове виконання — нормальний стан, і доливати до
 *    «правильної» кількості означало б торгувати не те, що бот вирішив.
 * 6. Позицію в монеті, яку веде ІНШИЙ бот реальної торгівлі (`foreign`), цей бот не закриває.
 *    Рахунок в односторонньому режимі один на всіх, і позиція в ньому спільна: без цього правила
 *    бот, у якого наміру по монеті немає, закривав би чужу позицію щоциклу. Це пом'якшення, а не
 *    рішення: якщо два боти справді візьмуть ту саму монету, вони додадуться в одну позицію з одним
 *    стопом. Правильний спосіб — окремий субрахунок на бота; перекриття видно в розділі «Трейдінг».
 */

export type LiveSkip = "paused" | "missed" | "no_instrument" | NonNullable<LiveSize["reason"]>;

export type LiveAction =
  /** Поставити ордер входу (або добору) за наміром. */
  | { type: "place"; intent: LiveIntent; qty: number; ids: { entry: string; stop: string; target: string } }
  /** Зняти наш ордер, якого вже немає в намірі. */
  | { type: "cancel"; order: ExchangeOrder; reason: "no_intent" | "moved" }
  /** Привести стоп і тейк відкритої позиції до наміру (родина каналу щодня підтягує стоп). */
  | { type: "protect"; intent: LiveIntent; position: ExchangePosition; ids: { stop: string; target: string } }
  /** Змінити розмір позиції до наміру: лише для кошика з його смугою перебалансування. */
  | { type: "resize"; intent: LiveIntent; position: ExchangePosition; qty: number; reduce: boolean }
  /** Закрити позицію за ринком. */
  | { type: "close"; position: ExchangePosition; reason: "no_intent" }
  /** Нічого не зроблено, і це варто показати на сторінці «Трейдінг». */
  | { type: "skip"; intent: LiveIntent; reason: LiveSkip };

export interface ReconcileInput {
  bot: LiveBotId;
  now: number;
  cfg: LiveConfig;
  intents: LiveIntent[];
  orders: ExchangeOrder[];
  positions: ExchangePosition[];
  instruments: Map<string, LiveInstrument>;
  /** Монети, які зараз веде інший бот реальної торгівлі: їхні позиції не чіпаємо. */
  foreign?: ReadonlySet<string>;
}

/** Наскільки кількість кошика може розійтися з наміром, щоб її не чіпати: та сама ідея, що смуга бота. */
const RESIZE_BAND = 0.1;

/**
 * Наскільки кількість ордера, який ще ЧЕКАЄ, може розійтися з наміром, щоб не переставляти його.
 *
 * У режимі капіталу `account` розмір рахується від коштів рахунку на момент кроку, тож він тихо
 * пливе щопівгодини разом із відкритим результатом. Без смуги кожен такий крок знімав лімітку й
 * ставив її наново через різницю в частку відсотка: два зайві запити, втрачене місце в черзі
 * стакана й ризик, що в цьому вікні ціна пройде рівень без нас. Точність тут і не потрібна —
 * стратегія задає частку капіталу, а не кількість.
 */
const QTY_BAND = 0.1;

const near = (a: number, b: number, tick: number): boolean => Math.abs(a - b) <= Math.max(tick, Math.abs(b) * 1e-6);

/** Кількість «та сама»: або крок біржі, або смуга дрейфу капіталу. */
const sameQty = (a: number, b: number, step: number): boolean => near(a, b, step) || Math.abs(a - b) <= Math.abs(b) * QTY_BAND;

/** Той самий рівень? `null` з обох боків — теж «той самий»: рівня немає ні там, ні там. */
const sameLevel = (a: number | null, b: number | null, tick: number): boolean => (a === null || b === null ? a === b : near(a, b, tick));

/**
 * Чи стоїть на позиції рівно той захист, якого хоче бот.
 *
 * Запит захисту не безкоштовний, і головне — Bybit на повторі того самого стопа й тейка відповідає
 * `34040 not modified`. Звірка додавала дію `protect` щоциклу, а `place` чіпляє стоп і тейк прямо
 * до ордера входу, тож уже найперший повтор після наливу був порожнім: позиція захищена, а в
 * журналі щопівгодини червоний рядок, за яким справжню поломку легко проґавити.
 *
 * Пропуск безпечний лише в один бік: тут не «вважаємо, що захист є», а «біржа сама сказала, що
 * рівні вже такі». Біржа, яка захист не віддає (Binance тримає його окремими ордерами), поля не
 * має зовсім, і для неї нічого не змінюється.
 */
const guarded = (position: ExchangePosition, stop: number | null, target: number | null, tick: number): boolean =>
  !!position.guard && sameLevel(position.guard.stop, stop, tick) && sameLevel(position.guard.target, target, tick);

export function reconcile(input: ReconcileInput): LiveAction[] {
  const { bot, now, cfg, intents, orders, positions, instruments, foreign } = input;
  const actions: LiveAction[] = [];

  // Мітка спроби: усі ордери цього кроку дістають її, тож навіть зняте й поставлене наново з тією
  // самою ціною не повторює вже використаний на біржі ідентифікатор.
  const stamp = orderStamp(now);

  // Наші ордери: за ключем наміру. Чужі лишаються поза індексом і поза діями. Ордерів під одним
  // ключем може бути кілька (зняття не пройшло, а постановка пройшла), тож зберігаємо список:
  // зайві знімаються, інакше вони лишились би на біржі назавжди — у наміру ключ один.
  const ours = new Map<string, ExchangeOrder[]>();
  for (const o of orders) {
    const parsed = parseClientId(o.clientId);
    if (!parsed || parsed.bot !== bot) continue;
    if (parsed.role !== "entry") continue;
    const list = ours.get(parsed.key);
    if (list) list.push(o);
    else ours.set(parsed.key, [o]);
  }
  const bySymbol = new Map<string, ExchangePosition>(positions.map((p) => [p.symbol, p]));

  const seenOrders = new Set<string>();
  const heldSymbols = new Set<string>();

  for (const intent of intents) {
    const ids = {
      entry: clientId(bot, intent.key, "entry", stamp),
      stop: clientId(bot, intent.key, "sl", stamp),
      target: clientId(bot, intent.key, "tp", stamp),
    };
    const inst = instruments.get(intent.symbol);
    if (!inst) {
      actions.push({ type: "skip", intent, reason: "no_instrument" });
      continue;
    }
    const position = bySymbol.get(intent.symbol);

    // ── Намір тримати відкриту паперову позицію ─────────────────────────────
    if (intent.role === "position") {
      heldSymbols.add(intent.symbol);
      if (!position || position.side !== intent.side) {
        // Папір у позиції, біржа ні. Ринковим ботам дається вікно на запізнілий вхід.
        const fresh = now - intent.at <= cfg.entryGraceMin * 60_000;
        if (intent.kind !== "market" || !fresh) {
          actions.push({ type: "skip", intent, reason: "missed" });
          continue;
        }
        if (cfg.status === "paused") {
          actions.push({ type: "skip", intent, reason: "paused" });
          continue;
        }
        const size = liveSize(intent, cfg, inst);
        if (!size.qty) {
          actions.push({ type: "skip", intent, reason: size.reason ?? "min_qty" });
          continue;
        }
        actions.push({ type: "place", intent, qty: size.qty, ids });
        continue;
      }
      // Позиція є: тримаємо стоп і тейк в тому стані, який зараз у стратегії.
      if (!guarded(position, intent.stop, intent.target, inst.tick)) actions.push({ type: "protect", intent, position, ids });
      if (intent.resize) {
        const size = liveSize(intent, cfg, inst);
        const diff = size.qty - position.qty;
        if (size.qty > 0 && Math.abs(diff) > position.qty * RESIZE_BAND && Math.abs(diff) >= inst.step) {
          actions.push({ type: "resize", intent, position, qty: Number(Math.abs(diff).toFixed(8)), reduce: diff < 0 });
        }
      }
      continue;
    }

    // ── Намір поставити ордер входу або добору ──────────────────────────────
    seenOrders.add(intent.key);
    // Монета під наміром — не «зайва»: позицію в ній цей крок не закриває (правило 4).
    heldSymbols.add(intent.symbol);
    // Добір іде до вже відкритої позиції, тож її присутність йому не заважає; вхід —
    // навпаки: позиція вже є, значить, ордер входу свою справу зробив.
    if (intent.role === "entry" && position) continue;

    const [existing, ...twins] = ours.get(intent.key) ?? [];
    // Зайві ордери під тим самим ключем — слід невдалого зняття; лишати їх означає торгувати
    // подвійним розміром.
    for (const t of twins) actions.push({ type: "cancel", order: t, reason: "moved" });
    const size = liveSize(intent, cfg, inst);
    if (existing) {
      // Ордер стоїть. Стратегія могла переставити його (боти «труби» щогодини ставлять заново,
      // але з новим рядком і новим ключем), тож тут лишається тільки перевірка ціни й кількості.
      if (near(existing.price, intent.entry, inst.tick) && sameQty(existing.qty, size.qty, inst.step)) continue;
      actions.push({ type: "cancel", order: existing, reason: "moved" });
      if (cfg.status === "paused") {
        actions.push({ type: "skip", intent, reason: "paused" });
        continue;
      }
    }
    if (cfg.status === "paused") {
      actions.push({ type: "skip", intent, reason: "paused" });
      continue;
    }
    if (!size.qty) {
      actions.push({ type: "skip", intent, reason: size.reason ?? "min_qty" });
      continue;
    }
    actions.push({ type: "place", intent, qty: size.qty, ids });
  }

  // ── Наше, чого в намірі вже немає ───────────────────────────────────────────
  for (const [key, list] of ours) {
    if (seenOrders.has(key)) continue;
    for (const order of list) actions.push({ type: "cancel", order, reason: "no_intent" });
  }
  for (const p of positions) {
    if (heldSymbols.has(p.symbol) || foreign?.has(p.symbol)) continue;
    actions.push({ type: "close", position: p, reason: "no_intent" });
  }
  return actions;
}

/** Підписи причин для сторінки «Трейдінг». */
export const SKIP_REASON: Record<LiveSkip, string> = {
  paused: "бот на паузі: нові входи не ставляться",
  missed: "паперовий вхід не повторився на біржі — ордер не налився, а наздоганяти ціну ринком бот не буде",
  no_instrument: "біржа не дає такого контракту",
  min_qty: "менше за мінімальний лот біржі",
  min_notional: "менше за мінімальний обсяг ордера",
  no_stop: "стратегія не дала стопа, а розмір рахується від нього",
  no_capital: "капітал бота не задано",
};
