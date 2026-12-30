import { useEffect, useState, type ReactNode } from "react";
import { botEnabledKey, botInfo, type BotId, type BotMode, type CounterBotId } from "../shared/bots";
import { aiBotInfo, aiKeys, isAiBot, type AiBotId } from "../shared/aiBots";
import { BOT_BACKTESTS } from "../shared/tubeBacktest";
import { EXCHANGE_NAME, LIVE_BOT_BLOCKED, LIVE_STATUSES, STATUS_NAME, type LiveExchange, type LiveStatus } from "../shared/live";
import { SettingsForm } from "./settingsForm";
import { api, c, card, dim, goLive, h2, num, p, pct, secondary, signed, tone } from "./ui";
import { Pill, Segmented, Skeleton, Stat } from "./viz";

/** Спільне для сторінок ботів: підсумок групи угод, напрямок, результат угоди, бектест, періоди. */

export type Side = "long" | "short";
export type Outcome = "win" | "loss" | "open" | "pending" | "cancelled";

/**
 * Слова для ордерів бота: лімітки в High Value Tube, стоп-ордери в High Value Breakout, ринкові входи в Channel 20/10.
 * У Volume Profile вид ордера залежить від налаштування (лімітки або стоп-ордери), тож там слова нейтральні.
 * Бот подій входить за ринком одразу, ордерів у нього немає — лише позиції.
 */
export const WORD: Record<BotMode, { one: string; many: string; gen: string; near: string; far: string; Many: string }> = {
  fade: { one: "лімітка", many: "лімітки", gen: "ліміток", near: "ближча лімітка", far: "дальня лімітка", Many: "Лімітки" },
  breakout: { one: "стоп-ордер", many: "стоп-ордери", gen: "стоп-ордерів", near: "ближчий стоп-ордер", far: "дальній стоп-ордер", Many: "Стоп-ордери" },
  channel: { one: "вхід", many: "входи", gen: "входів", near: "вхід", far: "вхід", Many: "Входи" },
  trend: { one: "позиція", many: "позиції", gen: "позицій", near: "позиція", far: "позиція", Many: "Позиції" },
  carry: { one: "позиція", many: "позиції", gen: "позицій", near: "позиція", far: "позиція", Many: "Позиції" },
  profile: { one: "ордер", many: "ордери", gen: "ордерів", near: "ордер", far: "ордер", Many: "Ордери" },
  counter: { one: "лімітка", many: "лімітки", gen: "ліміток", near: "лімітка", far: "лімітка", Many: "Лімітки" },
  event: { one: "позиція", many: "позиції", gen: "позицій", near: "позиція", far: "позиція", Many: "Позиції" },
  spike: { one: "позиція", many: "позиції", gen: "позицій", near: "позиція", far: "позиція", Many: "Позиції" },
  retest: { one: "лімітка", many: "лімітки", gen: "ліміток", near: "лімітка", far: "лімітка", Many: "Лімітки" },
};

/** Підсумок групи ордерів бота (як TubeGroup у рушії): R після комісій. */
export interface Group {
  orders: number;
  filled: number;
  cancelled: number;
  pending: number;
  open: number;
  closed: number;
  wins: number;
  losses: number;
  target: number;
  stop: number;
  timeout: number;
  winRate: number | null;
  avgR: number | null;
  totalR: number;
  fillRate: number | null;
}

export const SIDE = { long: { text: "Лонг", icon: "▲", color: c.up }, short: { text: "Шорт", icon: "▼", color: c.down } } as const;

export const OUTCOME: Record<Outcome, { text: string; icon: string; color: string }> = {
  win: { text: "у плюсі", icon: "✓", color: c.up },
  loss: { text: "у мінусі", icon: "✗", color: c.down },
  open: { text: "відкрита", icon: "◷", color: c.blue },
  pending: { text: "чекає", icon: "◷", color: c.blue },
  cancelled: { text: "знята", icon: "–", color: c.faint },
};

/**
 * Опис стратегії на сторінці бота: згорнутий за замовчуванням.
 *
 * Правила бота — це кілька абзаців, які читають один раз, а далі вони лише відсувають униз те, заради чого сторінку відкривають: позиції,
 * ордери й результат. Тож згорнутим лишається короткий опис (перші рядки), а повний текст із числами налаштувань розгортається дотиком.
 */
export function Fold({ brief, children }: { brief: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const clamp = { display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical" as const, overflow: "hidden" };
  return (
    <>
      <p style={{ ...dim, fontSize: 13, margin: 0, ...(open ? {} : clamp) }}>{brief}</p>
      {open && <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>{children}</div>}
      <button
        type="button"
        className="press"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        style={{ alignSelf: "flex-start", border: 0, background: "transparent", color: c.blue, padding: "6px 0", minHeight: 32, font: "600 13px Inter, system-ui, sans-serif", cursor: "pointer" }}
      >
        {open ? "Згорнути ▴" : "Як це працює ▾"}
      </button>
    </>
  );
}

/**
 * Шапка сторінки бота: назва й рядок стану, більше нічого.
 *
 * Сторінку бота відкривають заради того, що він наторгував, а не заради його опису й перемикачів.
 * Тому вгорі лишилась сама назва зі станом останнього кроку, правила стратегії переїхали в `BotBottom`
 * разом з усіма перемикачами, а першими двома віджетами йдуть закриті угоди й те, що стоїть зараз.
 */
export function BotHead({ name, badge, children }: { name: string; badge?: ReactNode; children?: ReactNode }) {
  return (
    <section style={{ ...card, gap: 6 }} className="rise">
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 24, fontWeight: 800 }}>{name}</span>
        {badge}
      </div>
      {children}
    </section>
  );
}

/**
 * Низ сторінки бота: правила стратегії (згорнуті), перемикач бота, реальна торгівля й налаштування.
 *
 * Усе це читають або міняють рідко, а місця воно займає більше за будь-який інший блок, тож стоїть
 * під результатом, а не над ним.
 */
export function BotBottom({ id, enabled, brief, live = true, children }: { id: BotId | AiBotId; enabled: boolean; brief: string; live?: boolean; children?: ReactNode }) {
  return (
    <>
      <section style={card}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <h2 style={h2}>Стратегія</h2>
          <BotPower id={id} enabled={enabled} />
        </div>
        <Fold brief={brief}>{children}</Fold>
      </section>
      {live && !isAiBot(id) && <LiveSwitch id={id} />}
      <BotSettings id={id} />
    </>
  );
}

/** Кнопка «показати ще» під скороченим списком: списки на сторінках ботів усі довгі. */
export function More({ rest, onMore, word = "Показати ще" }: { rest: number; onMore: () => void; word?: string }) {
  if (rest <= 0) return null;
  return (
    <button type="button" className="press" onClick={onMore} style={{ ...secondary, minHeight: 40, fontSize: 14 }}>
      {word} ({rest})
    </button>
  );
}

export function GroupLine({ name, g }: { name: string; g: Group }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 5, padding: "8px 0", borderBottom: `1px solid ${c.line}` }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 14 }}>
        <span style={{ fontWeight: 600 }}>{name}</span>
        <span style={{ ...num, fontWeight: 700, color: g.closed ? tone(g.totalR) : c.dim }}>{g.closed ? `${signed(g.totalR)}R` : "—"}</span>
      </div>
      {g.closed > 0 ? (
        <>
          <div style={{ display: "flex", height: 6, borderRadius: 3, overflow: "hidden", gap: 2 }} aria-hidden>
            {g.wins > 0 && <div style={{ width: `${(g.wins / g.closed) * 100}%`, background: c.up }} />}
            {g.losses > 0 && <div style={{ flex: 1, background: `${c.down}AA` }} />}
          </div>
          <span style={{ ...num, fontSize: 12, color: c.dim }}>
            ✓ {g.wins} · ✗ {g.losses} · {pct(g.winRate)} у плюсі · середнє {g.avgR === null ? "—" : `${signed(g.avgR, 3)}R`}
          </span>
        </>
      ) : (
        <span style={{ fontSize: 12, color: c.dim }}>{g.filled ? `${g.filled} угод, жодна ще не закрилась` : "угод немає"}</span>
      )}
    </div>
  );
}

/** Бектест стратегії на історії: ті самі правила й код виконання, що в боті (npm run backtest:tube, backtest:channel). */
export function Backtest({ id, mode }: { id: Exclude<BotId, "carry" | "trend" | CounterBotId>; mode: BotMode }) {
  const b = BOT_BACKTESTS[id];
  const [open, setOpen] = useState(false);
  const row = (s: (typeof b.periods)[number]) => (
    <div key={s.key} style={{ display: "flex", flexDirection: "column", gap: 2, padding: "6px 0", borderBottom: `1px solid ${c.line}` }}>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 52px 44px 64px", gap: 6, fontSize: 13 }}>
        <span style={{ fontWeight: 600 }}>{s.label}</span>
        <span style={{ ...num, textAlign: "right" }}>{s.trades}</span>
        <span style={{ ...num, textAlign: "right" }}>{pct(s.winRate)}</span>
        <span style={{ ...num, textAlign: "right", fontWeight: 700, color: tone(s.avgR) }}>{signed(s.avgR, 3)}R</span>
      </div>
      <span style={{ fontSize: 11, color: c.dim }}>{s.note}</span>
    </div>
  );
  const full = b.periods.find((x) => x.key === "full")!;
  return (
    <section style={card}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <h2 style={h2}>Бектест</h2>
        <span style={{ fontSize: 12, color: c.dim, marginLeft: "auto" }}>
          {b.from} — {b.to}
        </span>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10 }}>
        {full.perDay < 0.5 ? <Stat label="Угод на місяць" value={(full.perDay * 30).toFixed(1)} /> : <Stat label="Угод на добу" value={full.perDay.toFixed(1)} />}
        <Stat label="У плюсі" value={pct(full.winRate)} />
        <Stat label="Середнє" value={`${signed(full.avgR, 3)}R`} color={tone(full.avgR)} sub={full.ci ? `95%: ${signed(full.ci[0])}…${signed(full.ci[1])}` : undefined} />
        <Stat label="Разом" value={`${signed(full.totalR, 0)}R`} color={tone(full.totalR)} />
        <Stat label="Просадка" value={`${full.maxDrawdownR.toFixed(0)}R`} color={c.down} />
        {full.fillRate === null ? <Stat label="Угод" value={String(full.trades)} /> : <Stat label="Виконалось" value={pct(full.fillRate)} sub={WORD[mode].gen} />}
      </div>
      <p style={{ ...p, fontSize: 13 }}>{b.verdict}</p>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 52px 44px 64px", gap: 6, fontSize: 11, color: c.faint }}>
        <span />
        <span style={{ textAlign: "right" }}>угод</span>
        <span style={{ textAlign: "right" }}>у плюсі</span>
        <span style={{ textAlign: "right" }}>середнє</span>
      </div>
      {b.periods.filter((x) => x.key !== "full").map(row)}
      <button type="button" onClick={() => setOpen(!open)} style={{ background: "none", border: 0, color: c.blue, font: "600 13px Inter, system-ui, sans-serif", textAlign: "left", padding: 0, minHeight: 32, cursor: "pointer" }}>
        {open ? "Сховати ▴" : "Що ще перевірено ▾"}
      </button>
      {open && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {b.findings.map((f) => (
            <p key={f} style={{ ...dim, fontSize: 12 }}>
              • {f}
            </p>
          ))}
        </div>
      )}
      <p style={{ ...dim, fontSize: 11 }}>{b.source}</p>
    </section>
  );
}

export type Period = "all" | "30" | "7";
export const PERIODS: [Period, string][] = [["all", "Увесь час"], ["30", "30 днів"], ["7", "7 днів"]];

// ── Реальна торгівля ────────────────────────────────────────────────────────

/**
 * Перемикач реальної торгівлі на сторінці бота. Вмикає не стратегію, а її повторення на біржі:
 * бот однаково рахує той самий намір, просто з увімкненим перемикачем ордери йдуть на рахунок.
 * Гроші, плече й біржу бот отримує в розділі «Трейдінг» — сюди винесено лише сам стан.
 */
/**
 * Перемикач бота: «працює» або «вимкнено», на його ж сторінці.
 *
 * Пише той самий ключ `<префікс>_enabled`, що й форма «Налаштувань» (`PUT /api/settings`) — просто тут
 * він на видноті, а не серед сотні полів, і видно, кого саме вмикаєш. Два сегменти замість однієї
 * кнопки навмисно: тиснеш той стан, який хочеш, тож випадковий дотик не міняє нічого.
 *
 * Що означає «вимкнено», зі слова не видно, тож рядок під перемикачем каже прямо: нових ордерів бот
 * не ставить, а відкриті позиції доводить до виходу сам. Рішення доходить до рушія не миттєво:
 * налаштування кешуються на хвилину, а кроки ботів плануються з початком циклу (о :03 і :33).
 *
 * Реальної торгівлі це не стосується — вона має власний вимикач (`LiveSwitch`) і власні запобіжники.
 */
export function BotPower({ id, enabled, onChange }: { id: BotId | AiBotId; enabled: boolean; onChange?: (on: boolean) => void }) {
  const [on, setOn] = useState(enabled);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => setOn(enabled), [enabled]);

  const choose = async (next: boolean) => {
    if (busy || next === on) return;
    setBusy(true);
    setNote(null);
    try {
      const key = isAiBot(id) ? aiKeys(id).enabled : botEnabledKey(id);
      await api("/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ [key]: next ? "on" : "off" }) });
      setOn(next);
      onChange?.(next);
      setNote(next ? "Увімкнено. Нові ордери з'являться з найближчим циклом — о :03 і :33." : "Вимкнено. Нових ордерів не буде; відкриті позиції бот доведе до виходу сам.");
    } catch (e) {
      setNote(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4, marginLeft: "auto", opacity: busy ? 0.6 : 1 }}>
      <Segmented
        size="sm"
        options={[
          ["on", "працює"],
          ["off", "вимкнено"],
        ]}
        value={on ? "on" : "off"}
        onChange={(v) => void choose(v === "on")}
      />
      {note && <span style={{ ...dim, fontSize: 11, textAlign: "right", maxWidth: 280 }}>{note}</span>}
    </div>
  );
}

export function LiveSwitch({ id }: { id: BotId }) {
  const [state, setState] = useState<{ status: LiveStatus; exchange: LiveExchange; keyReady: boolean; master: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const blocked = LIVE_BOT_BLOCKED[id];

  useEffect(() => {
    if (blocked) return;
    api<{ live: { status: LiveStatus; exchange: LiveExchange }; keyReady: boolean; enabled: boolean }>(`/api/live/${id}`).then(
      (d) => setState({ status: d.live.status, exchange: d.live.exchange, keyReady: d.keyReady, master: d.enabled }),
      (e) => setNote(String(e)),
    );
  }, [id, blocked]);

  if (blocked) {
    return (
      <section style={card}>
        <h2 style={h2}>Реальна торгівля</h2>
        <p style={{ ...dim, fontSize: 13 }}>{blocked}</p>
      </section>
    );
  }

  const choose = async (status: LiveStatus) => {
    if (!state) return;
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch(`/api/live/${id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ status }) });
      const data = (await res.json()) as { live?: { status: LiveStatus; exchange: LiveExchange }; error?: string };
      if (!res.ok || !data.live) {
        setNote(data.error ?? `HTTP ${res.status}`);
        return;
      }
      setState({ ...state, status: data.live.status, exchange: data.live.exchange });
      setNote(status === "off" ? "Бота знято з реальної торгівлі. Позиції, які вже стоять на біржі, цим не закрились." : "Збережено.");
    } catch (e) {
      setNote(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section style={{ ...card, borderColor: state && state.status !== "off" ? `${c.orange}66` : c.line }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <h2 style={h2}>Реальна торгівля</h2>
        {state && state.status !== "off" && (
          <span style={{ marginLeft: "auto" }}>
            <Pill color={state.status === "running" ? c.up : c.orange}>{STATUS_NAME[state.status]}</Pill>
          </span>
        )}
      </div>
      {!state && <Skeleton height={44} />}
      {state && (
        <>
          <p style={{ ...dim, fontSize: 13 }}>
            Увімкнено — бот з'являється в розділі «Трейдінг» і той самий намір іде справжніми ордерами на {EXCHANGE_NAME[state.exchange]}. Правила, пороги й розміри в R
            лишаються ті самі; гроші, плече й біржу задає сторінка бота в «Трейдінгу».
          </p>
          <Segmented options={LIVE_STATUSES.map((v) => [v, STATUS_NAME[v]] as [LiveStatus, string])} value={state.status} onChange={(v) => void choose(v)} />
          {busy && <p style={{ ...dim, fontSize: 12 }}>Зберігаю…</p>}
          {state.status !== "off" && !state.master && (
            <p style={{ ...dim, fontSize: 13, color: c.orange }}>Головний вимикач «Реальна торгівля» в «Налаштуваннях» стоїть off: на біржу поки не йде нічого.</p>
          )}
          {state.status !== "off" && !state.keyReady && (
            <p style={{ ...dim, fontSize: 13, color: c.orange }}>
              Ключі {EXCHANGE_NAME[state.exchange]} не задано: бот нічого не виставить. Додай їх у «Ключах бірж» — у «Трейдінгу» або в «Налаштуваннях».
            </p>
          )}
          {state.status !== "off" && (
            <button type="button" className="press" style={{ ...secondary, alignSelf: "flex-start" }} onClick={() => goLive(id)}>
              Налаштування грошей і плеча →
            </button>
          )}
          {note && <p style={{ ...dim, fontSize: 13 }}>{note}</p>}
        </>
      )}
    </section>
  );
}

/**
 * Налаштування одного бота на його ж сторінці: ті самі поля схеми, що колись були на спільному
 * екрані «Налаштування», тільки свої (`spec.bot`). На спільному екрані їх 128 на шістнадцять ботів,
 * і знайти серед них потрібне можна було лише прокруткою — назви сусідніх ботів відрізняються
 * самим префіксом. Згорнуто за замовчуванням: сторінку відкривають заради позицій і результату,
 * а не заради форми, і розгорнутий список полів відсував би їх униз.
 *
 * Схема вантажиться лише після розгортання, бо `GET /api/settings` віддає всі значення разом.
 */
export function BotSettings({ id }: { id: BotId | AiBotId }) {
  const [open, setOpen] = useState(false);
  // Вимикач у формі був би другим перемикачем того самого ключа поруч із тим, що в шапці, — і до
  // того ж таким, що діє лише після «Зберегти». Тому поле бота зі списку прибирається.
  const ai = isAiBot(id);
  const name = ai ? aiBotInfo(id).name : botInfo(id).name;
  const enabledKey = ai ? aiKeys(id).enabled : botEnabledKey(id);
  return (
    <section style={card}>
      <h2 style={h2}>Налаштування бота</h2>
      <p style={{ ...dim, fontSize: 13 }}>
        Правила стратегії: що бот шукає і якими ордерами торгує. Скільки грошей він ставить і на якій біржі — у розділі «Трейдінг». Зміни діють з
        наступного кроку: налаштування кешуються в рушії на хвилину.
      </p>
      {open ? (
        <SettingsForm pick={(s) => s.bot === id && s.key !== enabledKey} flat strip={`${name}: `} />
      ) : (
        <button
          type="button"
          className="press"
          onClick={() => setOpen(true)}
          style={{ alignSelf: "flex-start", border: 0, background: "transparent", color: c.blue, padding: "6px 0", minHeight: 32, font: "600 13px Inter, system-ui, sans-serif", cursor: "pointer" }}
        >
          Показати поля ▾
        </button>
      )}
    </section>
  );
}
