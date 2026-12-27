import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { EXCHANGE_NAME, LIVE_EXCHANGES, type ExchangeKeyState, type LiveExchange } from "../shared/live";
import { c, card, dim, h2, label, p, primary, secondary, time } from "./ui";
import { Pill, Skeleton } from "./viz";

/**
 * Ключі бірж: форма для Bybit і Binance.
 *
 * Чому форма взагалі є: додати ключ через `wrangler secret put` можна лише з термінала, а
 * керувати торгівлею користувач хоче з телефона. Секрет лишається надійнішим місцем (Cloudflare
 * тримає його зашифрованим і назад не віддає), тож тут це сказано прямо, а не сховано.
 *
 * Правило, яке тримає весь цей екран: значення ключа сюди НЕ повертається. Поля завжди порожні,
 * а про збережений ключ видно лише останні 4 символи, джерело й час. Введене відразу йде на
 * сервер і в стані сторінки не лишається.
 */

const input: CSSProperties = {
  minHeight: 44,
  borderRadius: 10,
  border: `1px solid ${c.line}`,
  background: c.bg,
  color: c.ink,
  font: "16px Inter, system-ui, sans-serif",
  padding: "0 12px",
  boxSizing: "border-box",
  width: "100%",
};

type Keys = Record<LiveExchange, ExchangeKeyState>;

interface TestResult {
  ok: boolean;
  demo: boolean;
  availableUsd?: number;
  error?: string;
}

/** Що показати про збережений ключ: джерело словами. */
function sourceNote(s: ExchangeKeyState): { text: string; color: string } {
  if (!s.set) return { text: "ключів немає", color: c.faint };
  if (s.source === "secret") return { text: "ключ із секретів", color: c.up };
  return { text: s.secretToo ? "ключ зі сторінки (у секретах є ще один — він не діє)" : "ключ зі сторінки", color: c.up };
}

function ExchangeCard({ exchange, state, onSaved }: { exchange: LiveExchange; state: ExchangeKeyState; onSaved: (keys: Keys) => void }) {
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [demo, setDemo] = useState(state.demo);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const [test, setTest] = useState<TestResult | null>(null);

  const send = async (method: "PUT" | "DELETE") => {
    setBusy(true);
    setNote(null);
    setTest(null);
    try {
      const res = await fetch(`/api/live/keys/${exchange}`, {
        method,
        headers: method === "PUT" ? { "content-type": "application/json" } : undefined,
        body: method === "PUT" ? JSON.stringify({ apiKey: apiKey.trim(), apiSecret: apiSecret.trim(), demo }) : undefined,
      });
      const data = (await res.json()) as { keys?: Keys; error?: string };
      if (!res.ok || !data.keys) {
        setBad(true);
        setNote(data.error ?? `HTTP ${res.status}`);
        return;
      }
      // Введене не лишається на сторінці довше, ніж потрібно на сам запит.
      setApiKey("");
      setApiSecret("");
      setBad(false);
      setNote(method === "PUT" ? "Збережено. Рушій візьме ключ на наступному кроці торгівлі." : "Ключ прибрано з бази.");
      onSaved(data.keys);
    } catch (e) {
      setBad(true);
      setNote(String(e));
    } finally {
      setBusy(false);
    }
  };

  const runTest = async () => {
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch(`/api/live/keys/${exchange}/test`, { method: "POST" });
      setTest((await res.json()) as TestResult);
    } catch (e) {
      setTest({ ok: false, demo: state.demo, error: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const src = sourceNote(state);
  const ready = apiKey.trim().length > 0 && apiSecret.trim().length > 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 12, borderTop: `1px solid ${c.line}` }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ ...p, fontWeight: 600 }}>{EXCHANGE_NAME[exchange]}</span>
        <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
          {state.demo && <Pill color={c.orange}>демо</Pill>}
          <Pill color={src.color} solid={state.set}>{src.text}</Pill>
        </span>
      </div>

      {state.set && state.source === "page" && (
        <p style={{ ...dim, fontSize: 12 }}>
          Збережено {state.updatedAt ? time(state.updatedAt) : "—"}, закінчується на <b style={{ color: c.ink }}>…{state.tail}</b>. Показати ключ повністю не можна — він не повертається з сервера.
        </p>
      )}

      <input
        aria-label={`${EXCHANGE_NAME[exchange]}: ключ API`}
        placeholder={state.set ? "новий ключ API (замінить теперішній)" : "ключ API"}
        value={apiKey}
        onChange={(e) => setApiKey(e.target.value)}
        style={input}
        autoComplete="off"
        spellCheck={false}
      />
      <input
        aria-label={`${EXCHANGE_NAME[exchange]}: секрет`}
        placeholder="секрет"
        type="password"
        value={apiSecret}
        onChange={(e) => setApiSecret(e.target.value)}
        style={input}
        autoComplete="off"
        spellCheck={false}
      />
      <label style={{ ...dim, display: "flex", gap: 8, alignItems: "center" }}>
        <input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} />
        демо-рахунок {exchange === "bybit" ? "(Bybit Demo Trading)" : "(Binance futures testnet)"} — справжні ціни, несправжні гроші
      </label>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" style={{ ...primary, flex: 1, minWidth: 140 }} disabled={busy || !ready} onClick={() => send("PUT")}>
          {state.set && state.source === "page" ? "Замінити ключ" : "Зберегти ключ"}
        </button>
        <button type="button" style={{ ...secondary, minWidth: 110 }} disabled={busy || !state.set} onClick={runTest}>
          Перевірити
        </button>
        {state.source === "page" && (
          <button type="button" style={{ ...secondary, minWidth: 110, color: c.down }} disabled={busy} onClick={() => send("DELETE")}>
            Прибрати
          </button>
        )}
      </div>

      {note && <p style={{ ...dim, color: bad ? c.orange : c.up }}>{note}</p>}
      {test && (
        <p style={{ ...dim, color: test.ok ? c.up : c.orange }}>
          {test.ok
            ? `Біржа відповіла: ключ приймається${test.demo ? " (демо-рахунок)" : ""}, вільно $${(test.availableUsd ?? 0).toFixed(2)}.`
            : `Біржа відмовила: ${test.error ?? "без пояснення"}`}
        </p>
      )}
    </div>
  );
}

/**
 * Картка з ключами обох бірж. Стоїть і в «Трейдінгу», і в «Налаштуваннях» — це той самий
 * компонент, а не дві форми: ключ один, і два місця, де його правлять, розійшлися б.
 */
export function ExchangeKeys() {
  const [keys, setKeys] = useState<Keys | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch("/api/live/keys")
      .then((r) => r.json() as Promise<{ keys?: Keys; error?: string }>)
      .then((d) => (d.keys ? setKeys(d.keys) : setError(d.error ?? "немає відповіді")))
      .catch((e: unknown) => setError(String(e)));
  }, []);
  useEffect(load, [load]);

  return (
    <section style={card}>
      <h2 style={h2}>Ключі бірж</h2>
      <p style={{ ...dim, fontSize: 13 }}>
        Ключі для торгівлі ф'ючерсами. Потрібне <b style={{ color: c.ink }}>лише право торгівлі</b>: право виведення коштів вимикай у біржі, його не можна зробити безпечним. Якщо біржа дає
        прив'язку до IP — краще з нею, але Cloudflare статичної адреси не дає, тож список доведеться лишити порожнім.
      </p>
      <p style={{ ...dim, fontSize: 12, color: c.orange }}>
        Ключ зі сторінки лежить у базі застосунку, тобто видно його в будь-якому дампі чи бекапі. Надійніше — <code>wrangler secret put BYBIT_API_KEY</code> з термінала; тоді він
        зашифрований і назад не читається навіть тобі. Ця форма — для зручності, а не замість секрету.
      </p>
      {error && <p style={{ ...p, color: c.down }}>{error}</p>}
      {!keys && !error && <Skeleton height={120} />}
      {keys &&
        LIVE_EXCHANGES.map((x) => (
          <ExchangeCard key={x} exchange={x} state={keys[x]} onSaved={setKeys} />
        ))}
      {keys && (
        <p style={{ ...label, paddingTop: 10 }}>
          Першу перевірку на біржі роби демо-рахунком: шлях ордера той самий, а ризику немає.
        </p>
      )}
    </section>
  );
}
