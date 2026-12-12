/**
 * Джерела подій для бота Event Driven.
 *
 * Два класи подій:
 *   announce — оголошення самої біржі (Bybit /v5/announcements/index). Першоджерело: тип події приходить
 *              переліком (`type.key`), тож напрям угоди задає код, а не модель, і заголовок до моделі не йде взагалі.
 *   news     — заголовки зі стрічок RSS. Недовірений текст: монету з нього дістає код за списком дозволених
 *              тикерів, а на поля його перетворює лише сортувальник новин (news/triage.ts).
 *
 * Заголовок ніде не стає інструкцією: з нього беруться тільки тикери, які вже є у списку бота.
 */

import type { Side } from "../../shared/risk";

/** Типи оголошень Bybit, які бот торгує. Значення з переліку API, а не з тексту. */
export const ANNOUNCE_TYPES = ["new_crypto", "delistings"] as const;
export type AnnounceType = (typeof ANNOUNCE_TYPES)[number];

/** Лістинг — у лонг, делістинг — у шорт: напрям задає тип події. */
export const ANNOUNCE_SIDE: Record<AnnounceType, Side> = { new_crypto: "long", delistings: "short" };

export interface RawAnnouncement {
  type: AnnounceType;
  title: string;
  url: string;
  /** Час публікації, мс UTC. */
  at: number;
}

const BYBIT_ANNOUNCEMENTS = "https://api.bybit.com/v5/announcements/index";

/**
 * Оголошення одного типу, найновіші першими. Один запит на тип.
 * Відповідь перевіряється полем за полем: усе, що не схоже на оголошення, пропускається.
 */
export async function fetchAnnouncements(
  http: (input: string, init?: RequestInit) => Promise<Response>,
  type: AnnounceType,
  limit = 20,
): Promise<RawAnnouncement[]> {
  const url = `${BYBIT_ANNOUNCEMENTS}?locale=en-US&type=${encodeURIComponent(type)}&limit=${Math.min(50, Math.max(1, Math.trunc(limit)))}`;
  const res = await http(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`оголошення Bybit (${type}): HTTP ${res.status}`);
  }
  const body = (await res.json()) as { retCode?: unknown; retMsg?: unknown; result?: { list?: unknown } };
  if (body.retCode !== 0) throw new Error(`оголошення Bybit (${type}): ${String(body.retMsg).slice(0, 100)}`);
  const list = Array.isArray(body.result?.list) ? body.result.list : [];
  const out: RawAnnouncement[] = [];
  for (const raw of list as Record<string, unknown>[]) {
    const title = typeof raw?.title === "string" ? raw.title.slice(0, 300) : null;
    const url2 = typeof raw?.url === "string" ? raw.url : null;
    const at = typeof raw?.dateTimestamp === "number" && Number.isFinite(raw.dateTimestamp) ? raw.dateTimestamp : null;
    // Тип беремо з відповіді, а не з запиту: так у базу не потрапить подія, яку API віднесло до іншого типу.
    const key = (raw?.type as { key?: unknown } | undefined)?.key;
    if (!title || !url2 || at === null) continue;
    if (typeof key !== "string" || !(ANNOUNCE_TYPES as readonly string[]).includes(key)) continue;
    out.push({ type: key as AnnounceType, title, url: url2, at });
  }
  return out.sort((a, b) => b.at - a.at);
}

/**
 * Великі слова, що виглядають як тикери, але ними не є. Збіг шукається лише серед монет списку бота,
 * тож сюди йдуть тільки ті, що справді є на біржі й водночас трапляються в заголовках як скорочення.
 */
const STOP_TICKERS = new Set(["S", "AI", "ETF", "SEC", "CEO", "CFO", "USD", "US", "UK", "EU", "IPO", "NFT", "DAO", "API", "ATH", "GDP", "FED", "CPI", "AND", "FOR", "THE", "NEW", "ALL", "NOT", "NOW", "WILL", "TOP", "BUY", "WEB"]);

/**
 * Покажчик «слово в заголовку → символ контракту». Будується один раз на список: монет у ньому
 * кілька сотень (усі безстрокові контракти Bybit), а заголовків за один опит — кілька десятків.
 */
export function symbolIndex(symbols: string[]): Map<string, string> {
  const byCoin = new Map<string, string>();
  for (const s of symbols) {
    const base = s.replace(/USDT$/, "");
    if (base.length < 2 || STOP_TICKERS.has(base)) continue;
    byCoin.set(base, s);
    // Оголошення біржі часто пишуть повну назву контракту («Delisting of DOGEUSDT Perpetual»).
    byCoin.set(s, s);
  }
  return byCoin;
}

/**
 * Монети, яких стосується заголовок. Тикер має стояти у заголовку великими літерами (як його пишуть біржі
 * й новини) і бути у списку бота: так «near» у звичайному тексті не стає монетою NEAR.
 * Повертає символи контрактів, не назви монет.
 */
export function matchSymbols(title: string, symbols: string[] | Map<string, string>): string[] {
  const byCoin = Array.isArray(symbols) ? symbolIndex(symbols) : symbols;
  const found = new Set<string>();
  // Токени саме з оригінального тексту: регістр — частина правила.
  for (const token of title.split(/[^A-Za-z0-9]+/)) {
    if (token.length < 2 || token.length > 12) continue;
    if (token !== token.toUpperCase()) continue;
    const symbol = byCoin.get(token);
    if (symbol) found.add(symbol);
  }
  return [...found];
}

/** Подія, готова до перевірки ціною: уже звірена зі списком монет. */
export interface EventCandidate {
  kind: "announce" | "news";
  /** Для оголошень — його тип; для новин — назва стрічки. */
  source: string;
  /** Тип оголошення; null для новин. */
  announceType: AnnounceType | null;
  symbol: string;
  at: number;
  title: string;
  url: string;
  /** Напрям, який задає сама подія: тип оголошення або тон новини від сортувальника; null — ще невідомо. */
  side: Side | null;
  /** Рядок таблиці news, якщо подія з новини: щоб та сама новина не розглядалась двічі. */
  newsId?: number;
  /** Поля сортувальника; лише вони з новини доходять до моделі. */
  news?: { category: string; impact: string; sentiment: string; relevance: number };
}

/** Оголошення → кандидати: одне оголошення може стосуватись кількох монет списку. */
export function announcementCandidates(items: RawAnnouncement[], symbols: string[]): EventCandidate[] {
  const index = symbolIndex(symbols);
  return items.flatMap((a) =>
    matchSymbols(a.title, index).map((symbol) => ({
      kind: "announce" as const,
      source: `bybit:${a.type}`,
      announceType: a.type,
      symbol,
      at: a.at,
      title: a.title,
      url: a.url,
      side: ANNOUNCE_SIDE[a.type],
    })),
  );
}
