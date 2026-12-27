/**
 * Читання налаштувань за списком ключів.
 *
 * Окремий файл заради однієї межі: **D1 приймає не більше 100 змінних на запит**. Локальний
 * SQLite дозволяє на порядки більше, тож запит на 145 ключів проходив у розробці й у тестах, а на
 * проді віддавав HTTP 500 — саме так зламались розділи «Боти» й «Трейдінг», щойно ботів із
 * реальною торгівлею стало 16 (16 × 8 полів + вимикачі = 145 ключів одним `IN`).
 *
 * Тому список завжди ріжеться на частини. Правило для нового коду: будь-який `IN (?, ?, …)`, де
 * кількість значень залежить від числа ботів, монет чи налаштувань, має йти через таку нарізку.
 */

/** Межа D1. Беремо з запасом: рівно 100 — це вже відмова разом із будь-яким службовим параметром. */
export const D1_MAX_VARS = 100;
export const SETTINGS_CHUNK = 90;

export async function settingValues(db: D1Database, keys: string[]): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (let i = 0; i < keys.length; i += SETTINGS_CHUNK) {
    const part = keys.slice(i, i + SETTINGS_CHUNK);
    const rows = await db
      .prepare(`SELECT key, value FROM settings WHERE key IN (${part.map(() => "?").join(",")})`)
      .bind(...part)
      .all<{ key: string; value: string }>();
    for (const r of rows.results) {
      try {
        out[r.key] = JSON.parse(r.value) as unknown;
      } catch {
        // Зіпсоване значення не має валити всю сторінку: ключ просто лишається незаданим.
      }
    }
  }
  return out;
}
