import { useEffect, useState } from "react";
import { SETUP_KEYS } from "../shared/settings";
import { ExchangeKeys } from "./ExchangeKeys";
import { area, SettingsForm } from "./settingsForm";
import { api, c, card, day, dim, h2, p, secondary, SETUP } from "./ui";

interface Playbook {
  active: { version: number | null; created_at: string | null; rules: Record<string, string> };
  versions: { version: number; created_at: string; active: number }[];
  nextAllowedAt: string | null;
}

function PlaybookEditor() {
  const [pb, setPb] = useState<Playbook | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () =>
    api<Playbook>("/api/playbook").then((d) => {
      setPb(d);
      setDraft(d.active.rules);
    }, (e) => setNote(String(e)));
  useEffect(() => {
    void load();
  }, []);
  if (!pb) return note ? <p style={dim}>{note}</p> : null;

  const locked = pb.nextAllowedAt !== null && Date.parse(pb.nextAllowedAt) > Date.now();
  const changed = SETUP_KEYS.some((k) => (draft[k] ?? "") !== (pb.active.rules[k] ?? ""));
  const save = async () => {
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch("/api/playbook", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ rules: draft }) });
      const data = (await res.json()) as { error?: string; version?: number };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      await load();
      setNote(`Версію ${data.version} ввімкнено. Нові сигнали оцінюватимуться за нею.`);
    } catch (e) {
      setNote(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section style={card}>
      <h2 style={h2}>Правила сетапів · версія {pb.active.version ?? 1}</h2>
      <p style={dim}>
        Аналітик і скептик оцінюють кандидатів за цими правилами.
        {pb.nextAllowedAt && (locked ? ` Наступну версію можна ввімкнути з ${day(pb.nextAllowedAt)}.` : " Нову версію вже можна ввімкнути.")}
      </p>
      <p style={dim}>Детектори й рівні рахує код: тут змінюються критерії оцінки, а не те, як знаходяться сетапи.</p>
      {SETUP_KEYS.map((k) => [k, SETUP[k] ?? k] as const).map(([k, name]) => (
        <label key={k} style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 14 }}>
          {name}
          <textarea value={draft[k] ?? ""} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} style={{ ...area, minHeight: 140 }} disabled={locked} />
        </label>
      ))}
      {note && <p style={dim}>{note}</p>}
      <button type="button" style={secondary} disabled={busy || locked || !changed} onClick={save}>
        Зберегти як нову версію й увімкнути
      </button>
      {pb.versions.length > 1 && (
        <p style={dim}>Історія: {pb.versions.map((v) => `в${v.version} від ${day(v.created_at)}${v.active ? " (активна)" : ""}`).join(", ")}</p>
      )}
    </section>
  );
}

export function Settings({ onBack, onOpenAi }: { onBack: () => void; onOpenAi: () => void }) {
  return (
    <>
      <button type="button" style={{ ...secondary, alignSelf: "flex-start" }} onClick={onBack}>← Назад</button>
      <p style={{ ...p, color: c.dim }}>
        Спільні налаштування: ризик, сигнали, новини, сповіщення, режим акцій. Правила кожного бота — на його власній сторінці в розділі «Боти», скільки
        грошей він ставить — у «Трейдінгу». Зміни діють без деплою: рушій читає налаштування на кожному запуску.
      </p>
      <button type="button" onClick={onOpenAi} style={{ ...card, color: c.ink, textAlign: "left", font: "inherit", cursor: "pointer" }}>
        <span style={{ ...p, fontWeight: 600 }}>Моделі ШІ та бюджет →</span>
        <span style={dim}>Модель для кожного агента через OpenRouter, рівень міркування, стеля витрат, приватність.</span>
      </button>
      <ExchangeKeys />
      <SettingsForm pick={(s) => !s.bot} />
      <PlaybookEditor />
    </>
  );
}
