import type { LiveEntryKind, LiveInstrument, LiveOrderRole, MarginMode } from "../../shared/live";

/**
 * Спільний інтерфейс торгового рахунку: рівно ті дії, які потрібні мirroringу наміру бота.
 * Реалізацій дві — `bybit.ts` і `binance.ts`; звірка наміру з біржею (`live/reconcile.ts`) про
 * різницю між ними не знає.
 *
 * Ключі рахунку сюди передає рушій із секретів (`wrangler secret put`) і більше нікуди: вони не
 * пишуться ні в базу, ні в журнал, ні у відповідь API, і в тексти помилок не потрапляють.
 */

export class ExchangeError extends Error {
  constructor(
    message: string,
    /** HTTP-статус, якщо був. */
    readonly status: number | null = null,
    /** Код біржі: за ним видно «ордер уже скасовано» й подібне, що не є поломкою. */
    readonly code: number | string | null = null,
  ) {
    super(message);
    this.name = "ExchangeError";
  }
}

export interface ExchangePosition {
  symbol: string;
  side: "long" | "short";
  /** Кількість контрактів, завжди додатна. */
  qty: number;
  entry: number;
  /** Нереалізований результат, $. */
  pnlUsd: number;
  /** Ціна ліквідації, якщо біржа її віддає. */
  liq: number | null;
  /**
   * Стоп і тейк, які стоять на позиції ЗАРАЗ; `null` усередині — рівня немає.
   *
   * Поле необов'язкове, бо це питання не до всіх бірж: Bybit тримає захист на самій позиції й
   * віддає його в тому ж списку позицій (зайвого запиту не коштує), а Binance тримає його
   * окремими ордерами, тож поля тут немає зовсім. `undefined` означає «біржа не каже», і звірка
   * тоді шле захист наосліп, як робила завжди.
   */
  guard?: { stop: number | null; target: number | null };
}

/**
 * Гроші рахунку двома числами, бо для розміру потрібне друге, а не перше.
 *
 * free — вільна маржа: скільки ще можна задіяти прямо зараз. Падає, щойно відкрито позицію,
 *   навіть якщо нічого не втрачено.
 * equity — кошти рахунку разом із відкритим результатом (баланс + нереалізований P&L). Саме це
 *   «мій капітал»: росте на прибутку, падає на збитку й не стрибає від того, що частина грошей
 *   лежить у маржі.
 */
export interface AccountFunds {
  free: number;
  equity: number;
}

export interface ExchangeOrder {
  /** Наш ідентифікатор (`clientId`). Порожній рядок — ордер поставлений не ботом. */
  clientId: string;
  /** Ідентифікатор біржі: потрібен для скасування там, де свого мало. */
  id: string;
  symbol: string;
  side: "long" | "short";
  kind: LiveEntryKind;
  role: LiveOrderRole;
  price: number;
  qty: number;
  reduceOnly: boolean;
}

/**
 * Закрита позиція так, як її порахувала сама біржа: не наш облік, а гроші рахунку.
 *
 * Паперовий облік бота й цей список відповідають на різні питання. Паперовий каже, що дала б
 * стратегія за її власними правилами виконання; цей — що насправді списалось і зарахувалось на
 * рахунок, разом з усіма комісіями й реальними цінами виконання. Розбіжність між ними і є
 * вартістю виконання, і бачити її треба саме поруч.
 */
export interface ClosedPnl {
  symbol: string;
  side: "long" | "short";
  qty: number;
  entry: number;
  exit: number;
  /** Результат позиції, $, уже з комісіями всередині (так його рахує біржа). */
  pnlUsd: number;
  /** Комісії відкриття й закриття разом, $ — скільки з результату з'їв сам обіг. */
  feeUsd: number;
  leverage: number;
  /** ISO, UTC. */
  openedAt: string;
  closedAt: string;
  /** Ордер біржі, яким позицію закрито: тільки щоб рядки не злипались у ключі списку. */
  id: string;
}

export interface PlaceOrder {
  symbol: string;
  side: "long" | "short";
  kind: LiveEntryKind;
  /** Ціна лімітки або рівень спрацювання стоп-ордера. Для `market` не використовується. */
  price: number;
  qty: number;
  stop: number | null;
  target: number | null;
  clientId: string;
  /** Ідентифікатори захисних ордерів: Binance ставить їх окремими ордерами. */
  stopClientId: string;
  targetClientId: string;
}

export interface ExchangeAccount {
  readonly name: string;
  /** Обмеження інструментів: крок ціни й кількості, мінімальний лот, найбільше плече. */
  instruments(symbols: string[]): Promise<Map<string, LiveInstrument>>;
  /** Гроші рахунку: вільна маржа і капітал разом із відкритим результатом, $. */
  available(): Promise<AccountFunds>;
  positions(): Promise<ExchangePosition[]>;
  openOrders(): Promise<ExchangeOrder[]>;
  /** Плече й режим маржі інструмента. Помилка «вже встановлено» не вважається помилкою. */
  setLeverage(symbol: string, leverage: number, margin: MarginMode): Promise<void>;
  place(order: PlaceOrder): Promise<void>;
  cancel(symbol: string, order: ExchangeOrder): Promise<void>;
  /** Оновити стоп і тейк відкритої позиції (родина каналу щодня підтягує стоп). */
  protect(symbol: string, side: "long" | "short", qty: number, stop: number | null, target: number | null, ids: { stop: string; target: string }): Promise<void>;
  /** Закрити позицію за ринком (reduce-only). */
  closePosition(symbol: string, side: "long" | "short", qty: number): Promise<void>;
  /**
   * Закриті позиції рахунку з результатом, який порахувала біржа, найновіші першими.
   *
   * Поле необов'язкове, бо це питання не до всіх бірж: Bybit веде облік позиціями й віддає
   * `/v5/position/closed-pnl` готовим списком, а в ф'ючерсах Binance такого звіту немає зовсім —
   * там є потік нарахувань (`income`) і список виконань, з яких позицію довелось би складати
   * самому. Складати її тут було б уже не «дзеркало рахунку», а власний облік, тож для Binance
   * методу немає, і сторінка пише про це прямо.
   */
  closedPnl?(limit: number): Promise<ClosedPnl[]>;
}

/** HMAC-SHA256 у hex: обидві біржі підписують запити саме так. */
export async function hmacHex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Розбір тіла відмови біржі. Приймає ВЖЕ прочитаний текст: читати тіло відповіді двічі не можна,
 * і саме це колись ламало повідомлення про 451 (сторінка блокування приходить як HTML, `res.json()`
 * падав, а повторне звернення до замкненого потоку кидало «ReadableStream is currently locked»).
 *
 * JSON біржі дає код і текст; усе інше (HTML, порожнеча) стискається до короткого уривка, бо
 * сторінку блокування цілком у журнал класти нема сенсу. Ключ із уривка прибирається: тіло пишуть
 * біржі, і покладатись на те, що вони його ніколи не повторять, не варто.
 */
export function errorBody(raw: string, apiKey?: string): { code: number | null; msg: string } {
  const clean = (v: string) => (apiKey && apiKey.length >= 8 ? v.split(apiKey).join("(ключ)") : v);
  try {
    const parsed = JSON.parse(raw) as { code?: unknown; msg?: unknown; retCode?: unknown; retMsg?: unknown };
    const code = typeof parsed.code === "number" ? parsed.code : typeof parsed.retCode === "number" ? parsed.retCode : null;
    const text = typeof parsed.msg === "string" ? parsed.msg : typeof parsed.retMsg === "string" ? parsed.retMsg : "";
    if (code !== null || text) return { code, msg: clean(text).slice(0, 200) };
  } catch {
    // Не JSON — нижче береться уривок тексту.
  }
  return { code: null, msg: clean(raw.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()).slice(0, 120) };
}
