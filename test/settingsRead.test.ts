import { describe, expect, it } from "vitest";
import { botEnabledKey } from "../src/shared/bots";
import { LIVE_BOT_IDS, LIVE_ENABLED_KEY, liveKeys } from "../src/shared/live";
import { D1_MAX_VARS, settingValues } from "../src/worker/settingsRead";

/**
 * Регресія на поломку прода 28.12: розділи «Боти» й «Трейдінг» віддавали HTTP 500, бо питали
 * 145 ключів налаштувань одним `IN (?, ?, …)`, а D1 приймає не більше 100 змінних на запит.
 * Локальний SQLite стільки ковтає, тому ні тести, ні розробка цього не показали — цей тест
 * стереже саме межу, а не кількість ботів.
 */

/** Підробка D1, яка запам'ятовує, скільки змінних пішло в кожен запит. */
function countingDb(seen: number[]): D1Database {
  const prepare = () => {
    let args: string[] = [];
    const stmt = {
      bind: (...a: string[]) => {
        args = a;
        seen.push(a.length);
        return stmt;
      },
      all: async () => ({ results: args.map((key) => ({ key, value: '"on"' })) }),
    };
    return stmt;
  };
  return { prepare } as unknown as D1Database;
}

describe("читання налаштувань", () => {
  const keys = [LIVE_ENABLED_KEY, ...LIVE_BOT_IDS.flatMap((id) => Object.values(liveKeys(id))), ...LIVE_BOT_IDS.map((id) => botEnabledKey(id))];

  it("сторінки справді просять більше ключів, ніж D1 дозволяє змінних", () => {
    // Якщо колись стане менше — тест нижче перестане щось стерегти, і про це треба знати.
    expect(keys.length).toBeGreaterThan(D1_MAX_VARS);
  });

  it("ріже запит на частини в межах D1 і нічого не губить", async () => {
    const seen: number[] = [];
    const values = await settingValues(countingDb(seen), keys);
    expect(Math.max(...seen)).toBeLessThanOrEqual(D1_MAX_VARS);
    expect(seen.reduce((a, b) => a + b, 0)).toBe(keys.length);
    expect(Object.keys(values)).toHaveLength(keys.length);
  });

  it("порожній список не робить жодного запиту", async () => {
    const seen: number[] = [];
    expect(await settingValues(countingDb(seen), [])).toEqual({});
    expect(seen).toHaveLength(0);
  });

  it("зіпсоване значення не валить решту", async () => {
    const db = {
      prepare: () => {
        const stmt = {
          bind: () => stmt,
          all: async () => ({ results: [{ key: "a", value: "{не json" }, { key: "b", value: '"on"' }] }),
        };
        return stmt;
      },
    } as unknown as D1Database;
    expect(await settingValues(db, ["a", "b"])).toEqual({ b: "on" });
  });
});
