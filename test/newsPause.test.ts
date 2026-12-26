import { describe, expect, it } from "vitest";
import { FEED_PAUSE_MAX_MS, FEED_PAUSE_MS, nextPause, splitFeeds, type FeedPauses } from "../src/worker/news/pause";

const NOW = 1_800_000_000_000;
const FEEDS = [{ source: "coindesk" }, { source: "theblock" }, { source: "decrypt" }];

describe("паузи стрічок новин", () => {
  it("без пауз читаються всі стрічки", () => {
    expect(splitFeeds(FEEDS, {}, NOW)).toEqual({ due: FEEDS, waiting: [] });
  });

  it("стрічка на паузі пропускається, решта читається", () => {
    const paused: FeedPauses = { coindesk: { until: NOW + 60_000, fails: 1 } };
    const { due, waiting } = splitFeeds(FEEDS, paused, NOW);
    expect(due.map((f) => f.source)).toEqual(["theblock", "decrypt"]);
    expect(waiting).toEqual(["coindesk"]);
  });

  it("пауза, що минула, стрічку більше не стримує", () => {
    const paused: FeedPauses = { coindesk: { until: NOW - 1, fails: 3 } };
    expect(splitFeeds(FEEDS, paused, NOW).waiting).toEqual([]);
  });

  it("перша відмова дає 30 хвилин, далі подвоєння", () => {
    const first = nextPause(undefined, NOW);
    expect(first).toEqual({ until: NOW + FEED_PAUSE_MS, fails: 1 });
    const second = nextPause(first, NOW);
    expect(second).toEqual({ until: NOW + 2 * FEED_PAUSE_MS, fails: 2 });
    expect(nextPause(second, NOW).until).toBe(NOW + 4 * FEED_PAUSE_MS);
  });

  it("пауза не росте вище стелі", () => {
    let pause = nextPause(undefined, NOW);
    for (let i = 0; i < 10; i++) pause = nextPause(pause, NOW);
    expect(pause.until - NOW).toBe(FEED_PAUSE_MAX_MS);
    expect(pause.fails).toBe(11);
  });

  it("за добу мовчазна стрічка опитується 7 разів замість 48", () => {
    let pause = nextPause(undefined, NOW);
    let tries = 1;
    for (let t = NOW; t < NOW + 24 * 3_600_000; t += 30 * 60_000) {
      if (pause.until > t) continue;
      pause = nextPause(pause, t);
      tries++;
    }
    // 0, 30 хв, 1:30, 3:30, 7:30, 13:30, 19:30 — далі пауза вперлась у стелю 6 год
    expect(tries).toBe(7);
  });
});
