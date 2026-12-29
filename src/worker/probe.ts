/**
 * Тимчасовий пробник регіонів (на прохання користувача, 29.12).
 *
 * Питання, на яке він відповідає: CloudFront перед Binance ріже всю мережу Cloudflare чи лише
 * європейські адреси? Рушій прибитий до юрисдикції eu (`engineStub`), і звідти `/fapi/v2/balance`
 * віддав 403 сторінкою блокування. Юрисдикція перебиває підказку місця, тож інший регіон можна
 * перевірити лише окремим об'єктом, у якого юрисдикції немає.
 *
 * Це діагностика, а не частина торгівлі: ордерів не ставить, ключів не бачить, сховища не має.
 * Якщо жоден регіон не відповість — видалити цей файл, прив'язку `PROBE` і ендпойнт.
 */
import type { Env } from "./env";

/** Куди стукаємо. Список закритий навмисно: з відкритим ендпойнт став би проксі на будь-що. */
export const PROBE_TARGETS: Record<string, string> = {
  binance: "https://fapi.binance.com/fapi/v1/time",
  testnet: "https://testnet.binancefuture.com/fapi/v1/time",
  bybit: "https://api.bybit.com/v5/market/time",
};

/** США не перевіряємо: там Binance блокує за країною хоч би з якої мережі. `weur` — контроль. */
export const PROBE_REGIONS = ["apac-ne", "apac-se", "oc", "me", "sam", "afr", "weur"];

export interface ProbeHit {
  target: string;
  status: number | null;
  ms: number;
  note: string;
}

export interface ProbeRow {
  hint: string;
  colo: string | null;
  hits: ProbeHit[];
  error?: string;
}

const TIMEOUT_MS = 8_000;

/** Один запит. Тіло читається рівно один раз — друге звернення до потоку кидає свою помилку. */
async function hit(target: string, url: string): Promise<ProbeHit> {
  const started = Date.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    const raw = await res.text().catch(() => "");
    const note = raw.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
    return { target, status: res.status, ms: Date.now() - started, note };
  } catch (e) {
    return { target, status: null, ms: Date.now() - started, note: String(e).slice(0, 80) };
  }
}

/** Де об'єкт опинився насправді: підказка місця — це підказка, а не гарантія. */
async function colo(): Promise<string | null> {
  try {
    const res = await fetch("https://www.cloudflare.com/cdn-cgi/trace", { signal: AbortSignal.timeout(TIMEOUT_MS) });
    return /colo=([A-Z]+)/.exec(await res.text())?.[1] ?? null;
  } catch {
    return null;
  }
}

export class Probe {
  constructor(_ctx: DurableObjectState, _env: Env) {}

  async fetch(): Promise<Response> {
    const where = await colo();
    const hits: ProbeHit[] = [];
    for (const [name, url] of Object.entries(PROBE_TARGETS)) hits.push(await hit(name, url));
    return Response.json({ colo: where, hits });
  }
}

/** Обхід регіонів: окремий об'єкт на кожну підказку, усі паралельно. */
export async function probeRegions(env: Env): Promise<ProbeRow[]> {
  return await Promise.all(
    PROBE_REGIONS.map(async (hint): Promise<ProbeRow> => {
      try {
        const id = env.PROBE.idFromName(`probe-${hint}`);
        const stub = env.PROBE.get(id, { locationHint: hint as DurableObjectLocationHint });
        const body = (await (await stub.fetch("https://probe/run")).json()) as { colo: string | null; hits: ProbeHit[] };
        return { hint, colo: body.colo, hits: body.hits };
      } catch (e) {
        return { hint, colo: null, hits: [], error: String(e).slice(0, 120) };
      }
    }),
  );
}

/** Текстова таблиця: ендпойнт відкривають у браузері, а не розбирають кодом. */
export function probeTable(rows: ProbeRow[]): string {
  const names = Object.keys(PROBE_TARGETS);
  const pad = (v: string, n: number) => v.padEnd(n);
  const head = [pad("регіон", 9), pad("колo", 5), ...names.map((n) => pad(n, 9))].join(" ");
  const lines = rows.map((r) => {
    if (r.error) return `${pad(r.hint, 9)} ${pad("—", 5)} ${r.error}`;
    const cells = names.map((n) => {
      const h = r.hits.find((x) => x.target === n);
      return pad(h ? String(h.status ?? "збій") : "—", 9);
    });
    return [pad(r.hint, 9), pad(r.colo ?? "—", 5), ...cells].join(" ");
  });
  const notes = rows.flatMap((r) =>
    r.hits.filter((h) => h.status !== 200 && h.note).map((h) => `  ${r.hint}/${h.target}: ${h.note}`),
  );
  return [head, ...lines, "", "200 — відповідає, 403/451 — блокування, збій — мережа або таймаут", ...notes].join("\n");
}
