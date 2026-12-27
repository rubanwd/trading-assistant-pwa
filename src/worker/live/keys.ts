import { type ExchangeKeyState, type LiveExchange, keyTail } from "../../shared/live";

/**
 * Ключі бірж, додані на сторінці: читання, запис, видалення.
 *
 * Весь доступ до таблиці `exchange_keys` зібрано тут навмисно — щоб місце, де значення ключа
 * взагалі з'являється в пам'яті, було одне й помітне. Назовні з цього файлу значення віддає лише
 * `credentials()` (її викликає рушій, щоб підписати запит до біржі); усе інше повертає стан без
 * значень. Нічого звідси не можна класти ні в журнал, ні в текст помилки, ні у відповідь API.
 */

export interface ExchangeKeyRow {
  exchange: LiveExchange;
  api_key: string;
  api_secret: string;
  demo: string;
  updated_at: string;
}

/** Чи задано пару ключів у секретах. Значень не несе — лише факт. */
export type SecretPresence = Record<LiveExchange, boolean>;

export interface Credentials {
  key: string;
  secret: string;
  demo: boolean;
}

const row = async (db: D1Database, exchange: LiveExchange): Promise<ExchangeKeyRow | null> =>
  await db.prepare("SELECT exchange, api_key, api_secret, demo, updated_at FROM exchange_keys WHERE exchange = ?").bind(exchange).first<ExchangeKeyRow>();

/**
 * Ключі для підпису запиту. Рядок зі сторінки має перевагу над секретом: його задали пізніше,
 * руками й свідомо. Демо-режим живе тільки в рядку — у секреті його задати нічим.
 */
export async function credentials(db: D1Database, exchange: LiveExchange, secret: { key?: string; secret?: string }): Promise<Credentials | null> {
  const saved = await row(db, exchange);
  if (saved) return { key: saved.api_key, secret: saved.api_secret, demo: saved.demo === "on" };
  return secret.key && secret.secret ? { key: secret.key, secret: secret.secret, demo: false } : null;
}

/** Стан обох бірж для застосунку: без значень, лише джерело, хвіст і час. */
export async function keyStates(db: D1Database, secrets: SecretPresence): Promise<Record<LiveExchange, ExchangeKeyState>> {
  const { results } = await db.prepare("SELECT exchange, api_key, demo, updated_at FROM exchange_keys").all<Pick<ExchangeKeyRow, "exchange" | "api_key" | "demo" | "updated_at">>();
  const saved = new Map(results.map((r) => [r.exchange, r]));
  const state = (exchange: LiveExchange): ExchangeKeyState => {
    const r = saved.get(exchange);
    if (r) return { set: true, source: "page", tail: keyTail(r.api_key), demo: r.demo === "on", updatedAt: r.updated_at, secretToo: secrets[exchange] };
    return { set: secrets[exchange], source: secrets[exchange] ? "secret" : null, tail: null, demo: false, updatedAt: null, secretToo: secrets[exchange] };
  };
  return { bybit: state("bybit"), binance: state("binance") };
}

/** Чи зможе бот цієї біржі торгувати: є ключ хоч десь. */
export const keyReady = (states: Record<LiveExchange, ExchangeKeyState>, exchange: LiveExchange): boolean => states[exchange].set;

export async function saveKeys(db: D1Database, exchange: LiveExchange, apiKey: string, apiSecret: string, demo: boolean, now: Date): Promise<void> {
  await db
    .prepare(
      `INSERT INTO exchange_keys (exchange, api_key, api_secret, demo, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (exchange) DO UPDATE SET api_key = excluded.api_key, api_secret = excluded.api_secret, demo = excluded.demo, updated_at = excluded.updated_at`,
    )
    .bind(exchange, apiKey, apiSecret, demo ? "on" : "off", now.toISOString())
    .run();
}

export async function dropKeys(db: D1Database, exchange: LiveExchange): Promise<void> {
  await db.prepare("DELETE FROM exchange_keys WHERE exchange = ?").bind(exchange).run();
}
