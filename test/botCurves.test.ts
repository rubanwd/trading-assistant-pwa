import { describe, expect, it } from "vitest";
import { AI_BOT_IDS } from "../src/shared/aiBots";
import { BOTS, botEnabledKey } from "../src/shared/bots";
import { LIVE_BOT_IDS, liveKeys } from "../src/shared/live";
import { botCurves, curveKeys } from "../src/worker/botCurves";

/**
 * Криві розділу «Статистика». Стережуть дві речі, у яких легко помилитись і які не видно оком на
 * графіку: спільну шкалу (R множиться на ризик на угоду, відсотки — ні) і накопичення з просадкою.
 */

/** Підробка D1: віддає заготовлені рядки залежно від того, яку таблицю згадує запит. */
function fakeDb(rows: Record<string, Record<string, unknown>[]>): D1Database {
  const prepare = (sql: string) => {
    const table = Object.keys(rows).find((t) => sql.includes(t));
    let args: unknown[] = [];
    const stmt = {
      bind: (...a: unknown[]) => {
        args = a;
        return stmt;
      },
      all: async () => {
        // Запити по родинах фільтрують бота першим аргументом; решта — лише за датою.
        const got = table ? rows[table]! : [];
        const bot = typeof args[0] === "string" ? args[0] : null;
        return { results: got.filter((r) => !("bot" in r) || r.bot === bot) };
      },
      first: async () => null,
    };
    return stmt;
  };
  return { prepare } as unknown as D1Database;
}

const fees = { makerPct: 0.02, takerPct: 0.05 };
const base = { sinceIso: "2026-12-01T00:00:00.000Z", riskPct: 0.5, fees };

describe("криві ботів", () => {
  it("переводить R у % капіталу ризиком на угоду, а відсотки лишає як є", async () => {
    const db = fakeDb({
      bot_orders: [
        { d: "2026-12-02", v: 2, n: 1 },
        { d: "2026-12-03", v: -1, n: 2 },
      ],
      ctr_days: [
        { bot: "ctr", d: "2026-12-02", v: 3, n: 1 },
        { bot: "ctr", d: "2026-12-03", v: -1, n: 1 },
      ],
      picks: [],
    });
    const curves = await botCurves(db, { ...base, desk: "crypto", values: {} });
    const hvt = curves.find((b) => b.id === "hvt")!;
    expect(hvt.unit).toBe("R");
    expect(hvt.net).toBe(1);
    // 1R при ризику 0.5% депозиту — це 0.5% капіталу.
    expect(hvt.netPct).toBe(0.5);
    expect(hvt.trades).toBe(3);
    expect(hvt.curve.map((p) => p.v)).toEqual([1, 0.5]);

    const ctr = curves.find((b) => b.id === "ctr")!;
    expect(ctr.unit).toBe("%");
    expect(ctr.net).toBe(2);
    expect(ctr.netPct).toBe(2);
  });

  it("рахує просадку від піку накопиченої кривої, а не від нуля", async () => {
    const db = fakeDb({
      bot_orders: [
        { d: "2026-12-02", v: 4, n: 1 },
        { d: "2026-12-03", v: -6, n: 1 },
        { d: "2026-12-04", v: 3, n: 1 },
      ],
      ctr_days: [],
      picks: [],
    });
    const hvt = (await botCurves(db, { ...base, desk: "crypto", riskPct: 1, values: {} })).find((b) => b.id === "hvt")!;
    expect(hvt.curve.map((p) => p.v)).toEqual([4, -2, 1]);
    expect(hvt.drawdownPct).toBe(-6);
    expect(hvt.netPct).toBe(1);
  });

  it("в акціях лишає тільки родину асистента: паперові боти торгують лише крипто", async () => {
    const curves = await botCurves(fakeDb({ picks: [] }), { ...base, desk: "stocks", values: {} });
    expect(curves.map((b) => b.id)).toEqual([...AI_BOT_IDS]);
  });

  it("бере з налаштувань реальної торгівлі лише стан і біржу", () => {
    const keys = curveKeys(liveKeys);
    expect(keys).toContain("live_ctr_status");
    expect(keys).toContain("live_ctr_exchange");
    expect(keys).not.toContain("live_ctr_capital_usd");
    // Кожен бот має бути вимикачем у списку, інакше його крива малюватиметься як увімкнена.
    for (const b of BOTS) expect(keys).toContain(botEnabledKey(b.id));
    expect(LIVE_BOT_IDS.length).toBeGreaterThan(0);
  });
});
