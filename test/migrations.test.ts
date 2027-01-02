import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LIVE_BOT_IDS, LIVE_ENABLED_KEY, liveDefaults, liveKeys } from "../src/shared/live";
import { COUNTER_BOT_IDS, DUAL_DEFAULTS, dualKeys } from "../src/shared/bots";

/**
 * Тести, які читають самі файли міграцій. Живуть окремо від решти, бо потребують типів node:
 * решта тестів перевіряється тим самим tsconfig, що й воркер, де `node:fs` немає.
 */

/**
 * Стартові значення реальної торгівлі так, як їх наливають міграції: `('ключ', 'JSON')`.
 * Читаються ВСІ міграції, а не лише 0040: кожен новий бот, який уміє торгувати реально, доливає
 * свої вісім ключів своєю міграцією, і схема вимагає їх так само, як і ключі перших ботів.
 */
function liveMigrationDefaults(): Record<string, unknown> {
  const dir = new URL("../migrations/", import.meta.url);
  const out: Record<string, unknown> = {};
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = readFileSync(new URL(file, dir), "utf8");
    for (const [, key, value] of sql.matchAll(/\('(live_[a-z0-9_]+)', '(.+?)'\)/g)) out[key!] = JSON.parse(value!);
  }
  return out;
}

describe("міграція 0040: реальна торгівля", () => {
  it("наливає рівно ті ключі, які є в схемі", () => {
    const migration = liveMigrationDefaults();
    const schema = [LIVE_ENABLED_KEY, ...LIVE_BOT_IDS.flatMap((id) => Object.values(liveKeys(id)))];
    expect(Object.keys(migration).sort()).toEqual(schema.sort());
  });

  it("значення збігаються з liveDefaults", () => {
    // Два джерела тієї самої правди: SQL наливає базу на проді, `liveDefaults` підставляє значення
    // там, де рядка ще немає. Розбіжність означала б, що бот поводиться по-різному до першого
    // збереження налаштувань і після нього — з реальними грошима це найгірший різновид сюрпризу.
    const migration = liveMigrationDefaults();
    expect(migration[LIVE_ENABLED_KEY]).toBe("off");
    for (const id of LIVE_BOT_IDS) {
      const keys = liveKeys(id);
      const values = liveDefaults(id);
      for (const field of Object.keys(keys) as (keyof typeof keys)[]) {
        expect({ [keys[field]]: migration[keys[field]] }).toEqual({ [keys[field]]: values[field] });
      }
    }
  });

  it("головний вимикач стартує вимкненим", () => {
    // Найважливіший рядок усієї міграції: після деплою жоден бот не торгує реальними грошима,
    // поки людина не ввімкне це свідомо.
    expect(liveMigrationDefaults()[LIVE_ENABLED_KEY]).toBe("off");
  });

  it("таблиця ключів не зберігає жодного значення наперед", () => {
    // Міграція створює порожню таблицю: ключ з'являється лише тоді, коли людина його ввела.
    // Будь-який INSERT тут означав би ключ у репозиторії — найгірше місце для нього.
    const sql = readFileSync(new URL("../migrations/0041_exchange_keys.sql", import.meta.url), "utf-8");
    expect(sql).toContain("CREATE TABLE exchange_keys");
    expect(sql).toMatch(/demo\s+TEXT NOT NULL DEFAULT 'off'/);
    expect(sql.toUpperCase()).not.toContain("INSERT");
  });
});

/**
 * Ті самі два джерела правди, що й у реальної торгівлі: SQL міняє значення на проді, DUAL_DEFAULTS
 * підставляє їх там, де рядка немає. Якщо вони розійдуться, бот рахуватиме одне, а торгуватиме іншим.
 */
describe("міграція 0045: глибша лімітка контртрендової родини", () => {
  /** Значення з `UPDATE settings SET value = 'X' WHERE key IN ('a', 'b')` одного файлу міграції. */
  function updates(file: string): Record<string, number> {
    const sql = readFileSync(new URL(`../migrations/${file}`, import.meta.url), "utf8");
    const out: Record<string, number> = {};
    for (const [, value, keys] of sql.matchAll(/UPDATE settings SET value = '([^']+)' WHERE key IN\s*\(([^)]+)\)/g))
      for (const [, key] of keys!.matchAll(/'([a-z0-9_]+)'/g)) out[key!] = JSON.parse(value!);
    for (const [, value, key] of sql.matchAll(/UPDATE settings SET value = '([^']+)' WHERE key = '([a-z0-9_]+)'/g)) out[key!] = JSON.parse(value!);
    return out;
  }

  it("міняє відстань лімітки в УСІХ семи ботів родини й рівно на те, що в коді", () => {
    const m = updates("0045_counter_deep_entry.sql");
    for (const id of COUNTER_BOT_IDS) {
      const keys = dualKeys(id);
      const d = DUAL_DEFAULTS[id];
      for (const field of ["minEntryAtr", "maxEntryAtr", "trendFactor"] as const)
        expect({ bot: id, [keys[field]]: m[keys[field]] }).toEqual({ bot: id, [keys[field]]: d[field] });
    }
  });

  it("список монет і сито обігу міняються лише в Counter Trend та його двійника cte", () => {
    const m = updates("0045_counter_deep_entry.sql");
    expect(m[dualKeys("ctr").topN]).toBe(80);
    expect(m[dualKeys("cte").topN]).toBe(80);
    expect(m[dualKeys("ctr").minTurnoverM]).toBe(25);
    for (const id of COUNTER_BOT_IDS) {
      if (id === "ctr" || id === "cte") continue;
      expect({ bot: id, topN: m[dualKeys(id).topN] }).toEqual({ bot: id, topN: undefined });
      expect({ bot: id, turnover: m[dualKeys(id).minTurnoverM] }).toEqual({ bot: id, turnover: undefined });
    }
  });
});

describe("міграція 0046: більше квитків контртрендової родини", () => {
  /** Значення з `UPDATE settings SET value = 'X' WHERE key IN (...)` і з INSERT'ів одного файлу. */
  function values(file: string): Record<string, number> {
    const sql = readFileSync(new URL(`../migrations/${file}`, import.meta.url), "utf8");
    const out: Record<string, number> = {};
    for (const [, value, keys] of sql.matchAll(/UPDATE settings SET value = '([^']+)' WHERE key IN\s*\(([^)]+)\)/g))
      for (const [, key] of keys!.matchAll(/'([a-z0-9_]+)'/g)) out[key!] = JSON.parse(value!);
    for (const [, key, value] of sql.matchAll(/\('([a-z0-9_]+)',\s*'([^']+)'\)/g)) out[key!] = JSON.parse(value!);
    return out;
  }

  it("стеля відстані, квитки й частини капіталу — в усіх семи ботів і рівно як у коді", () => {
    const m = values("0046_counter_more_tickets.sql");
    for (const id of COUNTER_BOT_IDS) {
      const keys = dualKeys(id);
      const d = DUAL_DEFAULTS[id];
      for (const field of ["maxEntryPct", "pickN", "parts"] as const)
        expect({ bot: id, [keys[field]]: m[keys[field]] }).toEqual({ bot: id, [keys[field]]: d[field] });
    }
  });

  it("квитків не більше, ніж частин капіталу: інакше одночасні наливи не вклались би в маржу", () => {
    const m = values("0046_counter_more_tickets.sql");
    for (const id of COUNTER_BOT_IDS) {
      const keys = dualKeys(id);
      expect({ bot: id, fits: m[keys.pickN]! <= m[keys.parts]! }).toEqual({ bot: id, fits: true });
    }
  });
});

/**
 * Межа спільного списку монет у рушії. Вона мусить іти зі стель налаштувань, а не з літерала: кроки
 * `bot:<id>:run` читають рівно стільки частин `bot-part:N`, скільки покриває це число, тож літерал 50
 * при `ctr_top_n` = 80 мовчки відрізав би монети 51–80 (сито `features.length < topN / 2` цього не
 * ловить, бо перші 50 монет його проходять). Тест читає сам файл, тому живе тут, а не в bots.test.ts.
 */
describe("межа списку монет у рушії", () => {
  it("береться зі стель налаштувань, а не з літерала", () => {
    const line = readFileSync("src/worker/engine.ts", "utf8")
      .split("\n")
      .find((l) => l.startsWith("const BOT_MAX_TOP_N"));
    expect(line).toBeDefined();
    expect(line).not.toMatch(/=\s*\d+\s*;/);
    for (const name of ["DUAL_LIMITS", "COUNTER_LIMITS", "PROFILE_LIMITS", "TUBE_LIMITS"]) expect(line, name).toContain(`${name}.topN.max`);
  });
});
