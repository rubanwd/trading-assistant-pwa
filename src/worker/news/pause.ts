/**
 * Паузи для стрічок новин. Стрічка, яка відмовила, мовчить дедалі довше, а перше вдале читання знімає паузу.
 *
 * Навіщо: coindesk віддавав HTTP 429 кожні півгодини сім діб поспіль (225 червоних рядків `news` і 136 `pipeline`
 * за тиждень). Кожен такий цикл витрачав зовнішній запит намарно, а червоний журнал ховав справжні поломки.
 */

export interface FeedPause {
  /** Доки стрічку не чіпати, мс UTC. */
  until: number;
  /** Скільки відмов поспіль: від них залежить довжина наступної паузи. */
  fails: number;
}

/** Джерело → його пауза. Лежить у сховищі рушія, окремо на кожен режим. */
export type FeedPauses = Record<string, FeedPause>;

export const FEED_PAUSE_MS = 30 * 60_000;
export const FEED_PAUSE_MAX_MS = 6 * 3_600_000;

/** Стрічки, які час читати, і назви тих, що ще на паузі. */
export function splitFeeds<T extends { source: string }>(feeds: T[], paused: FeedPauses, now: number): { due: T[]; waiting: string[] } {
  const due: T[] = [];
  const waiting: string[] = [];
  for (const feed of feeds) {
    if ((paused[feed.source]?.until ?? 0) > now) waiting.push(feed.source);
    else due.push(feed);
  }
  return { due, waiting };
}

/** Пауза після чергової відмови: 30 хв, далі подвоєння до стелі в 6 годин. */
export function nextPause(prev: FeedPause | undefined, now: number): FeedPause {
  const fails = (prev?.fails ?? 0) + 1;
  return { until: now + Math.min(FEED_PAUSE_MS * 2 ** (fails - 1), FEED_PAUSE_MAX_MS), fails };
}
