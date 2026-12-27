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
  /** Вільні кошти рахунку, $. */
  available(): Promise<number>;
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
}

/** HMAC-SHA256 у hex: обидві біржі підписують запити саме так. */
export async function hmacHex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
