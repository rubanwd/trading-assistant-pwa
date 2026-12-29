/**
 * Форма налаштувань: одні й ті самі поля для спільного екрана «Налаштування» і для сторінки бота.
 *
 * Поля описує схема з `src/shared/settings.ts`, яку віддає `GET /api/settings`; вона ж перевіряє
 * значення на сервері. Що саме показати, вирішує `pick`: спільний екран бере поля без `bot`,
 * сторінка бота — свої. Зроблено так після того, як у спільному списку стало 128 полів усіх ботів:
 * знайти в ньому потрібне було можна лише прокруткою, бо назви сусідніх ботів відрізняються
 * тільки префіксом.
 */
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { api, c, card, dim, h2, primary } from "./ui";

export interface Spec {
  key: string;
  group: string;
  label: string;
  help?: string;
  kind: "number" | "nullable-number" | "clock" | "quiet" | "symbols" | "symbol" | "macro" | "feeds" | "enum" | "timezone";
  options?: string[];
  /** Чий це бот: поле показується на його сторінці, а не на спільному екрані. */
  bot?: string;
}

export const input: CSSProperties = {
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
export const area: CSSProperties = { ...input, minHeight: 96, padding: 12, lineHeight: 1.4, resize: "vertical" };

/** Значення з бази → текст для поля форми. */
export function toText(kind: Spec["kind"], v: unknown): string {
  switch (kind) {
    case "symbols":
      return Array.isArray(v) ? v.join(", ") : "";
    case "macro":
      return Array.isArray(v)
        ? v
            .map((e) => {
              const at = typeof e === "string" ? e : (e as { at: string }).at;
              const name = typeof e === "string" ? "" : (e as { name?: string }).name ?? "";
              return `${at.slice(0, 16).replace("T", " ")} ${name}`.trim();
            })
            .join("\n")
        : "";
    case "feeds":
      return Array.isArray(v) ? v.map((f) => `${(f as { source: string }).source} ${(f as { url: string }).url}`).join("\n") : "";
    case "quiet":
      return v ? `${(v as { from: string }).from}-${(v as { to: string }).to}` : "";
    default:
      return v === null || v === undefined ? "" : String(v);
  }
}

/** Текст із форми → значення для API. Перевіряє сервер; тут лише розбір. */
export function fromText(kind: Spec["kind"], t: string): unknown {
  const text = t.trim();
  switch (kind) {
    case "number":
      return text === "" ? NaN : Number(text.replace(",", "."));
    case "nullable-number":
      return text === "" ? null : Number(text.replace(",", "."));
    case "symbols":
      return text.split(/[\s,;]+/).filter(Boolean);
    case "macro":
      return text
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => {
          const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})\S*\s*(.*)$/.exec(l);
          return m ? { at: `${m[1]}T${m[2]}:00Z`, name: m[3] } : { at: l, name: "" };
        });
    case "feeds":
      return text
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => {
          const [source, url] = l.split(/\s+/);
          return { source, url };
        });
    case "quiet": {
      if (text === "") return null;
      const [from, to] = text.split("-");
      return { from, to };
    }
    default:
      return text;
  }
}

const capitalize = (t: string): string => (t ? t[0].toUpperCase() + t.slice(1) : t);

export function Field({ spec, value, error, onChange, extra }: { spec: Spec; value: string; error?: string; onChange: (v: string) => void; extra?: ReactNode }) {
  const id = `s-${spec.key}`;
  let control;
  if (spec.kind === "enum") {
    control = (
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} style={input}>
        {spec.options?.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  } else if (spec.kind === "clock") {
    control = <input id={id} type="time" value={value} onChange={(e) => onChange(e.target.value)} style={input} />;
  } else if (spec.kind === "quiet") {
    const [a = "", b = ""] = value.split("-");
    const off = value === "";
    control = (
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <label style={{ ...dim, display: "flex", gap: 6, alignItems: "center", whiteSpace: "nowrap" }}>
          <input type="checkbox" checked={!off} onChange={(e) => onChange(e.target.checked ? "23:00-07:00" : "")} />
          увімк.
        </label>
        <input aria-label="Початок" type="time" disabled={off} value={a} onChange={(e) => onChange(`${e.target.value}-${b}`)} style={{ ...input, flex: 1, minWidth: 0, width: "auto" }} />
        <input aria-label="Кінець" type="time" disabled={off} value={b} onChange={(e) => onChange(`${a}-${e.target.value}`)} style={{ ...input, flex: 1, minWidth: 0, width: "auto" }} />
      </div>
    );
  } else if (spec.kind === "macro" || spec.kind === "feeds" || spec.kind === "symbols") {
    control = <textarea id={id} value={value} onChange={(e) => onChange(e.target.value)} style={area} spellCheck={false} />;
  } else {
    control = (
      <input
        id={id}
        inputMode={spec.kind === "timezone" || spec.kind === "symbol" ? "text" : "decimal"}
        autoCapitalize={spec.kind === "symbol" ? "characters" : undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={input}
      />
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <label htmlFor={id} style={{ fontSize: 14 }}>{spec.label}</label>
      {control}
      {spec.help && <span style={dim}>{spec.help}</span>}
      {extra}
      {error && <span style={{ ...dim, color: c.orange }}>{error}</span>}
    </div>
  );
}

/** Контракти Bybit на акції та ETF, що зараз торгуються; символи зі списку без контракту позначено. */
function StockSymbols({ symbols, value }: { symbols: string[] | null; value: string }) {
  if (!symbols) return <span style={{ ...dim, fontSize: 12 }}>Список контрактів Bybit зараз недоступний: рушій перевірить символи під час скану.</span>;
  const known = new Set(symbols);
  const missing = value.split(/[\s,;]+/).map((x) => x.trim().toUpperCase()).filter((x) => x && !known.has(x));
  return (
    <>
      {missing.length > 0 && <span style={{ ...dim, color: c.orange }}>Немає на Bybit: {missing.join(", ")}</span>}
      <details style={{ fontSize: 13, color: c.dim }}>
        <summary style={{ cursor: "pointer", minHeight: 32, display: "flex", alignItems: "center" }}>Доступні на Bybit: {symbols.length}</summary>
        <p style={{ ...dim, fontSize: 12, marginTop: 6, overflowWrap: "anywhere" }}>{symbols.map((x) => x.replace(/USDT$/, "")).join(", ")}</p>
      </details>
    </>
  );
}

/**
 * `pick` вибирає поля зі схеми. `flat` — для сторінки бота: без заголовків груп і без картки
 * навколо (вона вже є) і кнопка в потоці, а не прилипла до низу екрана. `strip` — початок підпису,
 * який там зайвий: у схемі кожне поле названо «Counter Trend: сторони», бо в спільному списку без
 * назви бота не зрозуміти, чиє воно, а на сторінці самого бота ця назва стоїть у кожному рядку.
 */
export function SettingsForm({ pick, flat = false, strip }: { pick: (s: Spec) => boolean; flat?: boolean; strip?: string }) {
  const [schema, setSchema] = useState<Spec[] | null>(null);
  const [saved, setSaved] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stockSymbols, setStockSymbols] = useState<string[] | null>(null);

  const load = () =>
    api<{ values: Record<string, unknown>; schema: Spec[]; stockSymbols?: string[] | null }>("/api/settings").then((d) => {
      const text = Object.fromEntries(d.schema.map((s) => [s.key, toText(s.kind, d.values[s.key])]));
      setStockSymbols(d.stockSymbols ?? null);
      setSchema(d.schema);
      setSaved(text);
      setDraft(text);
    }, (e) => setNote(String(e)));
  useEffect(() => {
    void load();
  }, []);

  if (!schema) return <p style={dim}>{note ?? "Завантажую…"}</p>;
  const mine = schema.filter(pick);
  const changed = mine.filter((s) => draft[s.key] !== saved[s.key]);

  const save = async () => {
    setBusy(true);
    setNote(null);
    setErrors({});
    try {
      const body = Object.fromEntries(changed.map((s) => [s.key, fromText(s.kind, draft[s.key] ?? "")]));
      const res = await fetch("/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json()) as { errors?: Record<string, string>; error?: string };
      if (!res.ok) {
        setErrors(data.errors ?? {});
        setNote(data.error ?? `HTTP ${res.status}`);
        return;
      }
      await load();
      setNote("Збережено. Рушій візьме нові значення на наступному запуску.");
    } catch (e) {
      setNote(String(e));
    } finally {
      setBusy(false);
    }
  };

  const field = (s: Spec) => (
    <Field
      key={s.key}
      spec={strip && s.label.startsWith(strip) ? { ...s, label: capitalize(s.label.slice(strip.length)) } : s}
      value={draft[s.key] ?? ""}
      error={errors[s.key]}
      onChange={(v) => setDraft({ ...draft, [s.key]: v })}
      extra={s.key === "stocks_watchlist" ? <StockSymbols symbols={stockSymbols} value={draft[s.key] ?? ""} /> : undefined}
    />
  );
  const groups = [...new Set(mine.map((s) => s.group))];
  const button = (
    <button type="button" style={primary} disabled={busy || changed.length === 0} onClick={() => void save()}>
      {changed.length ? `Зберегти зміни (${changed.length})` : "Змін немає"}
    </button>
  );
  if (flat) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {mine.map(field)}
        {note && <p style={{ ...dim, color: Object.keys(errors).length ? c.orange : c.dim }}>{note}</p>}
        {button}
      </div>
    );
  }
  return (
    <>
      {groups.map((g) => (
        <section key={g} style={card}>
          <h2 style={h2}>{g}</h2>
          {mine.filter((s) => s.group === g).map(field)}
        </section>
      ))}
      <div style={{ position: "sticky", bottom: 64, display: "flex", flexDirection: "column", gap: 6, background: c.bg, paddingTop: 8 }}>
        {note && <p style={{ ...dim, color: Object.keys(errors).length ? c.orange : c.dim }}>{note}</p>}
        {button}
      </div>
    </>
  );
}
