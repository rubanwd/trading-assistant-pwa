import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LIVE_BOT_IDS, LIVE_ENABLED_KEY, liveDefaults, liveKeys } from "../src/shared/live";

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
