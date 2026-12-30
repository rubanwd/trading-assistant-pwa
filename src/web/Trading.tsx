import { useCallback, useEffect, useState } from "react";
import { BOTS, botResultPct, type BotId, type BotMode, type BotRankInput } from "../shared/bots";
import {
  CAPITAL_MODE_NAME,
  EXCHANGE_NAME,
  LIVE_CAPITAL_MODES,
  LIVE_ENABLED_KEY,
  LIVE_EXCHANGES,
  LIVE_STATUSES,
  MARGIN_MODES,
  STATUS_NAME,
  type ExchangeKeyState,
  type LiveCapitalMode,
  type LiveConfig,
  type LiveExchange,
  type LiveStatus,
} from "../shared/live";
import { ExchangeKeys } from "./ExchangeKeys";
import { api, c, card, coin, dim, h2, label, num, p, primary, secondary, signed, STRATEGY, time, tone } from "./ui";
import { Pill, Segmented, Skeleton, Stat } from "./viz";

/**
 * Розділ «Трейдінг»: боти, які торгують реальними грошима на біржі.
 *
 * Відмінність від розділу «Боти» одна, але вона міняє все: там показано, що БУЛО Б, якби ордери
 * пішли на біржу, а тут — що справді пішло на рахунок. Стратегія та сама: бот рахує намір, а шар
 * реальної торгівлі його повторює (див. `src/worker/live/`). Тому всі налаштування тут — про
 * гроші й розмір, а не про правила: правила редагуються на сторінці бота в розділі «Боти».
 */

interface LiveCycle {
  /** `runs.id`: курсор сторінки журналу. Немає лише в старих відповідях із кеша застосунку. */
  id?: number;
  at: string;
  status: string;
  error: string | null;
  detail: {
    bot?: BotId;
    exchange?: string;
    intents?: number;
    placed?: number;
    cancelled?: number;
    protectedCount?: number;
    resized?: number;
    closed?: number;
    skipped?: Record<string, number>;
    positions?: number;
    availableUsd?: number | null;
    equityUsd?: number | null;
    capitalUsd?: number;
    deferred?: number;
    claims?: string[];
    open?: { symbol: string; side: "long" | "short"; qty: number; entry: number; pnlUsd: number }[];
    errors?: string[];
    note?: string;
  };
}

interface LiveBotItem {
  id: BotId;
  name: string;
  mode: BotMode;
  summary: string;
  live: LiveConfig;
  paperEnabled: boolean;
  last: LiveCycle | null;
  /** Паперовий результат бота за 30 днів у формі `/api/bots`: з нього `botResultPct` рахує відсоток. */
  rank: BotRankInput;
}

interface LiveList {
  enabled: boolean;
  /** Ризик на угоду: переводить R у % капіталу, щоб ботів обох обліків можна було ставити поруч. */
  riskPct: number;
  keys: Record<LiveExchange, ExchangeKeyState>;
  bots: LiveBotItem[];
  blocked: { id: string; name: string; why: string }[];
}

interface LiveOrderRow {
  id: number;
  ts: string;
  exchange: string;
  action: string;
  symbol: string;
  side: "long" | "short" | null;
  kind: string | null;
  client_id: string | null;
  qty: number | null;
  price: number | null;
  stop: number | null;
  target: number | null;
  status: string;
  note: string | null;
}

/** Закрита позиція очима біржі: ці числа порахував рахунок, а не паперовий облік бота. */
interface ClosedPnlRow {
  id: string;
  symbol: string;
  side: "long" | "short";
  qty: number;
  entry: number;
  exit: number;
  pnlUsd: number;
  feeUsd: number;
  leverage: number;
  openedAt: string;
  closedAt: string;
  /** Чи надсилав цей бот ордери по цій монеті: біржа закриті позиції ботами не підписує. */
  mine: boolean;
}

interface ClosedPnlPage {
  exchange: LiveExchange;
  error: string | null;
  rows: ClosedPnlRow[];
}

interface LiveBotPage {
  bot: { id: BotId; name: string; mode: BotMode; summary: string };
  enabled: boolean;
  paperEnabled: boolean;
  keyReady: boolean;
  keyDemo: boolean;
  live: LiveConfig;
  limits: Record<string, { min: number; max: number; integer: boolean }>;
  last: LiveCycle | null;
  cycles: LiveCycle[];
  orders: LiveOrderRow[];
}

const STATUS_COLOR: Record<LiveStatus, string> = { off: c.faint, running: c.up, paused: c.orange };

const ACTION: Record<string, string> = {
  place: "поставлено",
  cancel: "знято",
  protect: "стоп і тейк",
  resize: "розмір",
  close: "закрито",
  skip: "пропущено",
};

/** Те саме для рядка, що впав: «поставлено» під червоним текстом помилки читалось як «ордер усе-таки стоїть». */
const FAILED: Record<string, string> = {
  place: "не поставив",
  cancel: "не зняв",
  protect: "без стопа",
  resize: "не змінив",
  close: "не закрив",
};

const usd = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `$${v.toFixed(2)}`);

/**
 * Значок стану для картки бота. Вживається і тут, і в розділі «Боти»: там він показує, що бот
 * узятий у реальну торгівлю, і веде на цю сторінку.
 */
export function LiveBadge({ status, exchange, onClick }: { status: LiveStatus; exchange: LiveExchange; onClick?: () => void }) {
  const color = STATUS_COLOR[status];
  const icon = status === "running" ? "●" : status === "paused" ? "❙❙" : "○";
  const text = `${icon} ${EXCHANGE_NAME[exchange]}`;
  if (!onClick) return <Pill color={color}>{text}</Pill>;
  return (
    <button
      type="button"
      className="press"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      aria-label={`Реальна торгівля на ${EXCHANGE_NAME[exchange]}: ${STATUS_NAME[status]}. Відкрити в розділі «Трейдінг»`}
      title={`Реальна торгівля: ${STATUS_NAME[status]} · ${EXCHANGE_NAME[exchange]}`}
      style={{ border: 0, background: "transparent", padding: 0, font: "inherit", cursor: "pointer" }}
    >
      <Pill color={color}>{text}</Pill>
    </button>
  );
}

/** Рядок циклу: що саме пішло на біржу за останній крок. */
function CycleLine({ cycle }: { cycle: LiveCycle }) {
  const d = cycle.detail;
  const parts = [
    d.placed ? `поставлено ${d.placed}` : null,
    d.cancelled ? `знято ${d.cancelled}` : null,
    d.protectedCount ? `стоп/тейк ${d.protectedCount}` : null,
    d.resized ? `розмір ${d.resized}` : null,
    d.closed ? `закрито ${d.closed}` : null,
    d.deferred ? `відкладено ${d.deferred}` : null,
  ].filter(Boolean);
  const skipped = Object.entries(d.skipped ?? {});
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2, paddingBottom: 8, borderBottom: `1px solid ${c.line}` }}>
      <div style={{ display: "flex", gap: 8, alignItems: "baseline", fontSize: 13 }}>
        <span style={{ ...num, color: c.dim, width: 44 }}>{time(cycle.at)}</span>
        <span style={{ flex: 1, minWidth: 0 }}>{parts.length ? parts.join(" · ") : d.note ?? "без змін"}</span>
        {cycle.status !== "ok" && <span style={{ color: c.down, fontSize: 12 }}>помилка</span>}
      </div>
      {!!skipped.length && (
        <span style={{ ...dim, fontSize: 12 }}>
          пропуски: {skipped.map(([reason, n]) => `${reason} ${n}`).join(", ")}
        </span>
      )}
      {cycle.error && <span style={{ ...dim, fontSize: 12, color: c.down }}>{cycle.error}</span>}
    </div>
  );
}

/** Рядок журналу дій на біржі. Спільний для хвоста на сторінці бота й для повного списку. */
function OrderLine({ o }: { o: LiveOrderRow }) {
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "baseline", fontSize: 13, paddingBottom: 8, borderBottom: `1px solid ${c.line}` }}>
      <span style={{ ...num, color: c.dim, width: 44 }}>{time(o.ts)}</span>
      <span style={{ fontWeight: 600, width: 60 }}>{coin(o.symbol)}</span>
      <span style={{ color: o.status === "error" ? c.down : o.status === "skipped" ? c.orange : c.dim, width: 84 }}>
        {(o.status === "error" ? FAILED[o.action] : ACTION[o.action]) ?? o.action}
      </span>
      <span style={{ ...num, flex: 1, minWidth: 0, color: c.dim }}>
        {o.qty !== null ? `${o.qty}` : ""} {o.price !== null ? `@ ${o.price}` : ""}
      </span>
      {o.note && <span style={{ ...dim, fontSize: 12, maxWidth: 160, textAlign: "right" }}>{o.note}</span>}
    </div>
  );
}

/**
 * Повний журнал бота: ті самі рядки, що в хвості на його сторінці, але сторінками по 100.
 *
 * Чому окрема сторінка, а не довший список у картці: на сторінку бота заходять подивитись, що
 * відбувається ЗАРАЗ, і 48 кроків на добу відсувають униз позиції й налаштування. Історію ж
 * гортають рідко й цілеспрямовано — за нею й кнопка.
 */
function LogView({ id, name, kind, onBack }: { id: BotId; name: string; kind: LogKind; onBack: () => void }) {
  const [cycles, setCycles] = useState<LiveCycle[]>([]);
  const [orders, setOrders] = useState<LiveOrderRow[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(true);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(
    async (before: number) => {
      setBusy(true);
      setNote(null);
      try {
        const q = before ? `?before=${before}` : "";
        if (kind === "cycles") {
          const d = await api<{ rows: LiveCycle[]; more: boolean }>(`/api/live/${id}/cycles${q}`);
          setCycles((prev) => [...prev, ...d.rows]);
          setMore(d.more);
        } else {
          const d = await api<{ rows: LiveOrderRow[]; more: boolean }>(`/api/live/${id}/orders${q}`);
          setOrders((prev) => [...prev, ...d.rows]);
          setMore(d.more);
        }
      } catch (e) {
        setNote(String(e));
      } finally {
        setBusy(false);
      }
    },
    [id, kind],
  );
  useEffect(() => {
    void load(0);
  }, [load]);

  const count = kind === "cycles" ? cycles.length : orders.length;
  const last = kind === "cycles" ? cycles.at(-1)?.id ?? 0 : orders.at(-1)?.id ?? 0;
  return (
    <>
      <button type="button" style={{ ...secondary, alignSelf: "flex-start" }} onClick={onBack}>← {name}</button>
      <section style={card}>
        <h2 style={h2}>{kind === "cycles" ? "Усі кроки" : "Усе, що пішло на біржу"}</h2>
        <p style={{ ...dim, fontSize: 12 }}>
          {kind === "cycles"
            ? "Кожен крок циклу реальної торгівлі: що звірка вирішила зробити й чим це скінчилось."
            : "Кожна дія, яку шар реальної торгівлі надіслав на біржу, зокрема пропуски й відмови."}
        </p>
        {!count && !busy && <p style={dim}>Журнал порожній.</p>}
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {kind === "cycles"
            ? cycles.map((x) => <CycleLine key={x.id ?? x.at} cycle={x} />)
            : orders.map((o) => <OrderLine key={o.id} o={o} />)}
        </div>
        {busy && <Skeleton height={40} />}
        {more && !busy && (
          <button type="button" className="press" onClick={() => void load(last)} style={secondary}>
            Показати ще
          </button>
        )}
        {!!count && !more && !busy && <p style={{ ...dim, fontSize: 12 }}>Це весь журнал: {count} рядків.</p>}
        {note && <p style={{ ...dim, color: c.down }}>{note}</p>}
      </section>
    </>
  );
}

/** Картка бота в списку розділу. */
function BotCard({ b, onOpen }: { b: LiveBotItem; onOpen: () => void }) {
  const s = STRATEGY[b.mode];
  const d = b.last?.detail;
  const mine = (d?.open ?? []).filter((o) => (d?.claims ?? []).includes(o.symbol));
  const pnl = mine.reduce((sum, o) => sum + o.pnlUsd, 0);
  return (
    <button
      type="button"
      className="press rise"
      onClick={onOpen}
      style={{ ...card, color: c.ink, textAlign: "left", font: "inherit", cursor: "pointer", borderColor: `${STATUS_COLOR[b.live.status]}55` }}
    >
      <span style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 18, fontWeight: 700 }}>{b.name}</span>
        <Pill color={s.color}>{s.text}</Pill>
        <span style={{ marginLeft: "auto" }}>
          <LiveBadge status={b.live.status} exchange={b.live.exchange} />
        </span>
      </span>
      <span style={{ display: "flex", gap: 14 }}>
        <Stat label="Капітал" value={usd(b.live.capitalUsd)} />
        <Stat label="Плече" value={`×${b.live.leverage}`} />
        <Stat label="Позицій" value={String(mine.length)} sub={mine.length ? <span style={{ color: tone(pnl) }}>{signed(pnl)}$</span> : undefined} />
      </span>
      {!b.paperEnabled && <span style={{ ...dim, fontSize: 12, color: c.orange }}>Сам бот вимкнений у розділі «Боти»: нового наміру він не створює, тож на біржу не піде нічого.</span>}
      {b.last ? <span style={{ ...dim, fontSize: 12 }}>Останній крок {time(b.last.at)} · намірів {d?.intents ?? 0}{d?.availableUsd != null ? ` · вільно ${usd(d.availableUsd)}` : ""}</span> : <span style={{ ...dim, fontSize: 12 }}>Кроку ще не було.</span>}
    </button>
  );
}

/** Поле налаштування: число з межами. */
function NumField({ label: name, value, limit, help, onChange }: { label: string; value: number; limit?: { min: number; max: number }; help?: string; onChange: (v: number) => void }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <span style={{ fontSize: 14 }}>{name}</span>
      <input
        type="number"
        inputMode="decimal"
        value={value}
        min={limit?.min}
        max={limit?.max}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ minHeight: 44, borderRadius: 10, border: `1px solid ${c.line}`, background: c.bg, color: c.ink, padding: "0 12px", font: "600 15px Inter, system-ui, sans-serif", ...num }}
      />
      {help && <span style={{ ...dim, fontSize: 12 }}>{help}</span>}
    </label>
  );
}

/** Який журнал відкрито на весь екран: кроки циклу чи дії на біржі. */
type LogKind = "cycles" | "orders";

/** Скільки рядків журналу показує сама сторінка бота; стільки ж віддає `/api/live/:id`. */
/** Дата рядка списку: «30.12». Повна («30 грудня») у рядок із числами позиції не вміщається. */
const shortDay = (iso: string) => new Date(iso).toLocaleDateString("uk-UA", { day: "2-digit", month: "2-digit" });

/** Скільки тривала позиція: «4 хв», «2 год 13 хв» — у списку це часто головне число після результату. */
function held(fromIso: string, toIso: string): string {
  const min = Math.max(0, Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 60_000));
  if (min < 60) return `${min} хв`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} год ${min % 60} хв` : `${h} год`;
}

/**
 * Закриті позиції з біржі: єдине місце в застосунку, де показано справжні гроші рахунку, а не
 * паперовий облік бота.
 *
 * Дві речі тут навмисні. Перша: список вантажиться окремо від сторінки й лише коли сторінку
 * відкрили, бо це єдиний запит сторінки, який іде в біржу. Друга: за замовчуванням показано
 * монети цього бота, але перемикач показує й увесь рахунок, бо Bybit закриті позиції ботами не
 * підписує — «чий рядок» тут вирішує наш журнал, і позиція, відкрита руками або давнішим за
 * журнал ботом, інакше просто зникла б із очей.
 */
function ClosedPnlView({ id, exchange }: { id: BotId; exchange: LiveExchange }) {
  const [data, setData] = useState<ClosedPnlPage | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [all, setAll] = useState(false);

  useEffect(() => {
    let alive = true;
    setData(null);
    setFailed(null);
    api<ClosedPnlPage>(`/api/live/${id}/pnl`)
      .then((d) => alive && setData(d))
      .catch((e) => alive && setFailed(String(e)));
    return () => {
      alive = false;
    };
  }, [id]);

  const rows = data ? (all ? data.rows : data.rows.filter((r) => r.mine)) : [];
  const total = rows.reduce((a, r) => a + r.pnlUsd, 0);
  const fees = rows.reduce((a, r) => a + r.feeUsd, 0);
  const others = data ? data.rows.length - data.rows.filter((r) => r.mine).length : 0;

  return (
    <section style={card}>
      <h2 style={h2}>Закриті позиції на {EXCHANGE_NAME[exchange]}</h2>
      <p style={{ ...dim, fontSize: 12 }}>Порахувала біржа: справжні ціни виконання й усі комісії всередині. Віддає останні 7 діб.</p>
      {!data && !failed && <Skeleton height={60} />}
      {failed && <p style={{ ...dim, color: c.orange }}>{failed}</p>}
      {data?.error && <p style={{ ...dim, color: c.orange }}>{data.error}</p>}
      {data && !data.error && (
        <>
          {!!others && (
            <Segmented
              options={[
                ["mine", "монети бота"],
                ["all", `увесь рахунок (+${others})`],
              ]}
              value={all ? "all" : "mine"}
              onChange={(v) => setAll(v === "all")}
            />
          )}
          {rows.length === 0 && (
            <p style={dim}>{data.rows.length === 0 ? "За останні 7 діб на рахунку не закрилось жодної позиції." : "Серед них немає монет цього бота — подивись увесь рахунок."}</p>
          )}
          {!!rows.length && (
            <>
              <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
                <Stat label="Разом" value={`${signed(total)}$`} color={tone(total)} />
                <Stat label="Позицій" value={String(rows.length)} />
                <Stat label="Комісії" value={`${fees.toFixed(2)}$`} />
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {rows.map((r) => (
                  <div key={r.id + r.closedAt} style={{ display: "flex", flexDirection: "column", gap: 2, opacity: r.mine ? 1 : 0.65 }}>
                    <div style={{ display: "flex", gap: 8, alignItems: "baseline", fontSize: 14 }}>
                      <span style={{ fontWeight: 600 }}>{coin(r.symbol)}</span>
                      <span style={{ color: r.side === "long" ? c.up : c.down, fontSize: 13 }}>{r.side === "long" ? "▲ лонг" : "▼ шорт"}</span>
                      {!r.mine && <span style={{ ...dim, fontSize: 11 }}>не з журналу бота</span>}
                      <span style={{ ...num, marginLeft: "auto", color: tone(r.pnlUsd), fontWeight: 700 }}>{signed(r.pnlUsd, 4)}$</span>
                    </div>
                    <div style={{ ...dim, ...num, fontSize: 12, display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <span>{r.qty} @ {r.entry} → {r.exit}</span>
                      <span>×{r.leverage}</span>
                      <span>комісія {r.feeUsd.toFixed(4)}$</span>
                      <span style={{ marginLeft: "auto" }}>{shortDay(r.closedAt)}, {time(r.closedAt)} · {held(r.openedAt, r.closedAt)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
          <p style={{ ...dim, fontSize: 11 }}>
            Паперова крива бота в «Статистиці» рахує те саме за правилами стратегії, і різниця між нею та цим списком — це вартість виконання.
          </p>
        </>
      )}
    </section>
  );
}

const TAIL = 20;

/** Сторінка одного бота в розділі: стан, гроші, журнал дій на біржі. */
function BotView({ id, onBack }: { id: BotId; onBack: () => void }) {
  const [page, setPage] = useState<LiveBotPage | null>(null);
  const [log, setLog] = useState<LogKind | null>(null);
  const [draft, setDraft] = useState<LiveConfig | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    const d = await api<LiveBotPage>(`/api/live/${id}`);
    setPage(d);
    setDraft(d.live);
  }, [id]);
  useEffect(() => {
    void load().catch((e) => setNote(String(e)));
  }, [load]);

  // Зберігаємо прямим fetch, а не через api(): помилки приходять по кожному полю окремо,
  // а api() лишає від відповіді лише текст.
  const save = async (patch: Partial<LiveConfig>) => {
    if (!draft) return;
    setBusy(true);
    setNote(null);
    setErrors({});
    try {
      const res = await fetch(`/api/live/${id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...draft, ...patch }),
      });
      const data = (await res.json()) as { live?: LiveConfig; errors?: Record<string, string>; error?: string };
      if (!res.ok) {
        setErrors(data.errors ?? {});
        setNote(data.error ?? `HTTP ${res.status}`);
        return;
      }
      if (data.live) {
        setDraft(data.live);
        setPage((prev) => (prev ? { ...prev, live: data.live! } : prev));
      }
      setNote("Збережено. Рушій візьме нові значення на наступному кроці.");
    } catch (e) {
      setNote(String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!page || !draft) {
    return (
      <>
        <button type="button" style={{ ...secondary, alignSelf: "flex-start" }} onClick={onBack}>← Усі боти</button>
        <section style={card}><Skeleton height={80} /></section>
      </>
    );
  }
  if (log) return <LogView id={id} name={page.bot.name} kind={log} onBack={() => setLog(null)} />;
  const s = STRATEGY[page.bot.mode];
  const d = page.last?.detail;
  const mine = (d?.open ?? []).filter((o) => (d?.claims ?? []).includes(o.symbol));

  return (
    <>
      <button type="button" style={{ ...secondary, alignSelf: "flex-start" }} onClick={onBack}>← Усі боти</button>

      {/* Шапка: назва, стан і застереження. Перемикач стану й гроші переїхали вниз сторінки: їх
          міняють раз, а дивляться сюди заради грошей рахунку. */}
      <section style={{ ...card, gap: 6, borderColor: `${STATUS_COLOR[draft.status]}55` }} className="rise">
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 24, fontWeight: 800 }}>{page.bot.name}</span>
          <Pill color={s.color}>{s.text}</Pill>
          <span style={{ marginLeft: "auto" }}>
            <LiveBadge status={draft.status} exchange={draft.exchange} />
          </span>
        </div>
        {!page.enabled && <p style={{ ...dim, fontSize: 13, color: c.orange }}>Головний вимикач «Реальна торгівля» в «Налаштуваннях» стоїть off: на біржу не йде нічого, хоч би що стояло тут.</p>}
        {!page.keyReady && (
          <p style={{ ...dim, fontSize: 13, color: c.orange }}>
            Ключі {EXCHANGE_NAME[draft.exchange]} не задано: бот нічого не виставить. Додай їх у «Ключах бірж» — на початку цього розділу або в «Налаштуваннях».
          </p>
        )}
        {page.keyReady && page.keyDemo && (
          <p style={{ ...dim, fontSize: 13, color: c.orange }}>Ключ {EXCHANGE_NAME[draft.exchange]} — від демо-рахунку: ордери йдуть на демо-біржу, не на справжні гроші.</p>
        )}
        {!page.paperEnabled && <p style={{ ...dim, fontSize: 13, color: c.orange }}>Сам бот вимкнений у розділі «Боти»: нового наміру він не створює.</p>}
      </section>

      <ClosedPnlView id={id} exchange={draft.exchange} />

      {!!mine.length && (
        <section style={card}>
          <h2 style={h2}>Позиції на біржі</h2>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {mine.map((o) => (
              <div key={o.symbol} style={{ display: "flex", gap: 10, alignItems: "baseline", fontSize: 14 }}>
                <span style={{ fontWeight: 600, width: 64 }}>{coin(o.symbol)}</span>
                <span style={{ color: o.side === "long" ? c.up : c.down }}>{o.side === "long" ? "▲ лонг" : "▼ шорт"}</span>
                <span style={{ ...num, color: c.dim }}>{o.qty} @ {o.entry}</span>
                <span style={{ ...num, marginLeft: "auto", color: tone(o.pnlUsd), fontWeight: 600 }}>{signed(o.pnlUsd)}$</span>
              </div>
            ))}
          </div>
          <p style={{ ...dim, fontSize: 12 }}>Числа з останнього кроку ({page.last ? time(page.last.at) : "—"}), а не живі: сторінка не ходить у біржу сама.</p>
        </section>
      )}

      <section style={card}>
        <h2 style={h2}>Що пішло на біржу</h2>
        {page.orders.length === 0 && <p style={dim}>Жодної дії ще не було.</p>}
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {page.orders.map((o) => (
            <OrderLine key={o.id} o={o} />
          ))}
        </div>
        {page.orders.length >= TAIL && (
          <button type="button" className="press" onClick={() => setLog("orders")} style={{ ...secondary, minHeight: 40, fontSize: 14 }}>
            Усі дії на біржі →
          </button>
        )}
      </section>

      <section style={card}>
        <h2 style={h2}>Кроки</h2>
        {page.cycles.length === 0 && <p style={dim}>Кроку ще не було.</p>}
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {page.cycles.map((x) => (
            <CycleLine key={x.id ?? x.at} cycle={x} />
          ))}
        </div>
        {page.cycles.length >= TAIL && (
          <button type="button" className="press" onClick={() => setLog("cycles")} style={{ ...secondary, minHeight: 40, fontSize: 14 }}>
            Усі кроки →
          </button>
        )}
      </section>

      <section style={card}>
        <h2 style={h2}>Стан у реальній торгівлі</h2>
        <p style={{ ...dim, fontSize: 13 }}>{page.bot.summary}</p>
        <Segmented
          options={LIVE_STATUSES.map((v) => [v, STATUS_NAME[v]] as [LiveStatus, string])}
          value={draft.status}
          onChange={(v) => void save({ status: v })}
        />
        <p style={{ ...dim, fontSize: 12 }}>
          <b>працює</b> — намір бота повторюється на біржі повністю. <b>на паузі</b> — відкрите ведеться далі (стоп підтягується, вихід виконується), нових входів немає.
          <b> вимкнено</b> — бота в розділі немає; позиції, які вже стоять на біржі, цим не закриваються.
        </p>
      </section>

      <section style={card}>
        <h2 style={h2}>Гроші й розмір</h2>
        <p style={{ ...dim, fontSize: 12 }}>
          Правила бота тут не редагуються — вони в розділі «Боти». Тут лише те, скільки грошей бот ставить і на якій біржі.
        </p>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span style={{ fontSize: 14 }}>Капітал бота</span>
          <Segmented
            options={LIVE_CAPITAL_MODES.map((v) => [v, CAPITAL_MODE_NAME[v]] as [LiveCapitalMode, string])}
            value={draft.capitalMode}
            onChange={(v) => setDraft({ ...draft, capitalMode: v })}
          />
          <span style={{ ...dim, fontSize: 12 }}>
            {draft.capitalMode === "fixed"
              ? "Фіксований: розмір рахується від числа нижче, хай що на рахунку."
              : "Кошти рахунку: розмір рахується від грошей на рахунку разом із відкритим результатом, тобто сам іде за ним у обидва боки — заробив, і наступна позиція більша; просів, і менша. Вільна маржа тут не береться навмисно: вона падає, щойно відкрито позицію, і кожна наступна виходила б меншою за попередню. На спільному рахунку боти бачать ту саму суму й про наміри сусіда не знають."}
          </span>
        </div>
        {draft.capitalMode === "fixed" ? (
          <>
            <NumField
              label="Капітал бота, $"
              value={draft.capitalUsd}
              limit={page.limits.capitalUsd}
              help="Скільки коштів рахунку виділено цьому боту. Від цього числа рахується розмір кожної позиції."
              onChange={(v) => setDraft({ ...draft, capitalUsd: v })}
            />
            {errors.capitalUsd && <span style={{ ...dim, color: c.orange }}>{errors.capitalUsd}</span>}
          </>
        ) : (
          <p style={{ ...dim, fontSize: 12 }}>
            На останньому кроці капіталом було {usd(d?.equityUsd)} (вільна маржа {usd(d?.availableUsd)}). Якщо біржа грошей не віддала, бот входів не ставить і пише це в
            журнал. Стеля обсягу ордера діє так само, як і в фіксованому режимі.
          </p>
        )}
        <NumField
          label="Плече"
          value={draft.leverage}
          limit={page.limits.leverage}
          help="Плече множить і прибуток, і збиток, і наближає ціну ліквідації. Правил бота воно не міняє."
          onChange={(v) => setDraft({ ...draft, leverage: v })}
        />
        {errors.leverage && <span style={{ ...dim, color: c.orange }}>{errors.leverage}</span>}
        <NumField
          label="Ризик на угоду, % капіталу бота"
          value={draft.riskPct}
          limit={page.limits.riskPct}
          help="Для ботів в R: розмір позиції — ризик поділити на відстань до стопа, тож 1R на біржі дорівнює 1R на папері. Контртрендові боти й кошик беруть частку з правил стратегії."
          onChange={(v) => setDraft({ ...draft, riskPct: v })}
        />
        {errors.riskPct && <span style={{ ...dim, color: c.orange }}>{errors.riskPct}</span>}
        <NumField
          label="Стеля обсягу ордера, $"
          value={draft.maxOrderUsd}
          limit={page.limits.maxOrderUsd}
          help="Запобіжник: більший обсяг (ціна × кількість) зрізається до цієї межі."
          onChange={(v) => setDraft({ ...draft, maxOrderUsd: v })}
        />
        {errors.maxOrderUsd && <span style={{ ...dim, color: c.orange }}>{errors.maxOrderUsd}</span>}
        <NumField
          label="Вікно запізнілого входу, хв"
          value={draft.entryGraceMin}
          limit={page.limits.entryGraceMin}
          help="Лише для ботів, які входять за ринком: скільки хвилин після паперового входу ще можна увійти на біржі. Лімітку не наздоганяють ніколи."
          onChange={(v) => setDraft({ ...draft, entryGraceMin: v })}
        />
        {errors.entryGraceMin && <span style={{ ...dim, color: c.orange }}>{errors.entryGraceMin}</span>}
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span style={{ fontSize: 14 }}>Біржа</span>
          <Segmented options={LIVE_EXCHANGES.map((v) => [v, EXCHANGE_NAME[v]] as [LiveExchange, string])} value={draft.exchange} onChange={(v) => setDraft({ ...draft, exchange: v })} />
          <span style={{ ...dim, fontSize: 12 }}>Binance відповідає рушію в ЄС 451, тож робоча біржа — Bybit.</span>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span style={{ fontSize: 14 }}>Маржа</span>
          <Segmented
            options={MARGIN_MODES.map((v) => [v, v === "isolated" ? "ізольована" : "крос"] as [LiveConfig["margin"], string])}
            value={draft.margin}
            onChange={(v) => setDraft({ ...draft, margin: v })}
          />
          <span style={{ ...dim, fontSize: 12 }}>
            Ізольована: збиток позиції обмежений її маржею. Крос: усім балансом рахунку. На єдиному рахунку Bybit (unified) режим задається на весь рахунок у застосунку біржі,
            а не на символ: якщо тут стоїть ізольована, а рахунок перехресний, бот входів не ставить і пише це в журнал.
          </span>
        </div>
        <button type="button" style={primary} disabled={busy} onClick={() => void save({})}>Зберегти</button>
        {note && <p style={{ ...dim, fontSize: 13 }}>{note}</p>}
      </section>

    </>
  );
}

/** Стан розділу одним рядком: що зараз відбувається з реальними грошима. */
function liveState(list: LiveList) {
  const ready = list.bots.filter((b) => b.live.status !== "off");
  const running = ready.filter((b) => b.live.status === "running");
  const paused = ready.filter((b) => b.live.status === "paused");
  const noKey = ready.filter((b) => !list.keys[b.live.exchange].set);
  if (!list.enabled) return { ready, running, paused, noKey, color: c.faint, word: "вимкнено", short: ready.length ? `${ready.length} налаштовано, ордери не йдуть` : "жодного бота" };
  if (noKey.length === ready.length && ready.length) return { ready, running, paused, noKey, color: c.orange, word: "без ключів", short: "ордери не йдуть" };
  if (running.length) return { ready, running, paused, noKey, color: c.up, word: "торгує", short: `${running.length} на біржі${paused.length ? `, ${paused.length} на паузі` : ""}` };
  if (paused.length) return { ready, running, paused, noKey, color: c.orange, word: "на паузі", short: "лише супровід відкритого" };
  return { ready, running, paused, noKey, color: c.orange, word: "увімкнено", short: "жодного бота не взято" };
}

/**
 * Індикатор угорі списку: один рядок, що веде на сторінку налаштувань розділу.
 *
 * Чому саме так, а не картка з текстом: стан тут складається з двох незалежних речей — головного
 * вимикача й станів окремих ботів, — і пояснювати їх щоразу на головному екрані зайве. Рядок каже,
 * чи йдуть ордери на біржу; усе, чим це змінюється (вимикач і ключі), живе за одним дотиком.
 */
function LiveBar({ list, onOpen }: { list: LiveList; onOpen: () => void }) {
  const st = liveState(list);
  return (
    <button
      type="button"
      className="press"
      onClick={onOpen}
      aria-label={`Реальні гроші: ${st.word}. Відкрити налаштування розділу`}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        width: "100%",
        minHeight: 56,
        padding: "10px 14px",
        borderRadius: 14,
        border: `1px solid ${st.color}55`,
        background: `${st.color}14`,
        color: c.ink,
        font: "inherit",
        textAlign: "left",
        cursor: "pointer",
      }}
    >
      <span aria-hidden style={{ width: 9, height: 9, borderRadius: 999, background: st.color, boxShadow: list.enabled ? `0 0 8px ${st.color}` : undefined, flex: "0 0 auto" }} />
      <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0, flex: 1 }}>
        <span style={{ fontSize: 15, fontWeight: 700 }}>
          Реальні гроші: <span style={{ color: st.color }}>{st.word}</span>
        </span>
        <span style={{ ...dim, fontSize: 12 }}>{st.short} · ключі й вимикач тут</span>
      </span>
      <span aria-hidden style={{ color: c.faint, fontSize: 20 }}>›</span>
    </button>
  );
}

/**
 * Сторінка налаштувань розділу: головний вимикач і ключі бірж.
 *
 * Вимикач один на всіх ботів і стоїть окремо від їхніх станів навмисно: у кожного бота свій стан
 * (працює / на паузі / вимкнено), і налаштовувати їх можна заздалегідь, не ризикуючи грошима. Цей
 * вимикач — останні двері перед біржею й аварійна зупинка: глушить усіх одразу, не чіпаючи
 * налаштувань. Тому «вимкнено» — нормальний стан і для рахунку з уже доданим ботом.
 */
function SetupView({ list, onSaved, onBack }: { list: LiveList; onSaved: (list: LiveList) => void; onBack: () => void }) {
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const st = liveState(list);
  const names = (xs: LiveBotItem[]) => xs.map((b) => b.name).join(", ");

  const flip = async (value: boolean) => {
    setBusy(true);
    setNote(null);
    try {
      await api("/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ [LIVE_ENABLED_KEY]: value ? "on" : "off" }),
      });
      onSaved({ ...list, enabled: value });
      setConfirm(false);
    } catch (e) {
      setNote(String(e));
    } finally {
      setBusy(false);
    }
  };

  const text = !list.enabled
    ? st.ready.length
      ? `Ордери на біржу не йдуть — навіть від ${st.ready.length === 1 ? "бота" : `ботів (${st.ready.length})`} ${names(st.ready)}, ${st.ready.length === 1 ? "якого ти вже налаштував" : "яких ти вже налаштував"}. Налаштувати бота й пустити його гроші на біржу — два різні кроки, і другий робиться цим вимикачем.`
      : "Ордери на біржу не йдуть, і жоден бот не взятий у реальну торгівлю. Спершу ввімкни реальну торгівлю в потрібного бота на його сторінці, потім поверни цей вимикач."
    : st.running.length
      ? `${st.running.length === 1 ? "Бот" : `Боти (${st.running.length})`} ${names(st.running)} ${st.running.length === 1 ? "шле" : "шлють"} ордери на справжній рахунок.${st.paused.length ? ` ${names(st.paused)} на паузі: відкрите ведеться, нових входів немає.` : ""}`
      : st.paused.length
        ? `Усі боти розділу на паузі (${names(st.paused)}): відкрите на біржі ведеться далі — стоп підтягується, вихід виконується, — а нових входів немає.`
        : "Вимикач увімкнено, але жоден бот не взятий у реальну торгівлю, тож на біржу все одно нічого не йде.";

  return (
    <>
      <button type="button" style={{ ...secondary, alignSelf: "flex-start" }} onClick={onBack}>← Усі боти</button>

      <section style={{ ...card, borderColor: `${st.color}55` }} className="rise">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <h2 style={h2}>Головний вимикач</h2>
          <span style={{ marginLeft: "auto" }}>
            <Pill color={st.color} solid={!!st.running.length}>{list.enabled ? "увімкнено" : "вимкнено"}</Pill>
          </span>
        </div>
        <p style={{ ...dim, fontSize: 13 }}>
          Один вимикач на весь розділ: поки він вимкнений, жоден бот не виставить ордера, хоч би що стояло в нього на сторінці. Він же аварійна зупинка — глушить усіх одразу, не
          змінюючи їхніх налаштувань. Той самий вимикач є в «Налаштуваннях» → «Трейдінг».
        </p>
        <p style={{ ...p, fontSize: 13, color: list.enabled ? st.color : c.ink }}>{text}</p>
        {!!st.noKey.length && <p style={{ ...dim, fontSize: 13, color: c.orange }}>Без ключів біржі: {names(st.noKey)}. Такий бот нічого не виставить, поки ключі не додані нижче.</p>}

        {list.enabled ? (
          <button type="button" style={{ ...secondary, color: c.down, borderColor: `${c.down}55` }} disabled={busy} onClick={() => void flip(false)}>
            Зупинити все
          </button>
        ) : confirm ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <p style={{ ...p, fontSize: 13, color: c.orange }}>
              Після цього {st.ready.length ? `${names(st.ready)} почне ставити ордери` : "боти, яких ти ввімкнеш, ставитимуть ордери"} справжніми грошима з рахунку біржі.
              Виконаний ордер цей вимикач уже не скасує — він лише припиняє нові.
            </p>
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" style={{ ...primary, background: c.down, flex: 1 }} disabled={busy} onClick={() => void flip(true)}>Так, реальні гроші</button>
              <button type="button" style={secondary} disabled={busy} onClick={() => setConfirm(false)}>Скасувати</button>
            </div>
          </div>
        ) : (
          <button type="button" style={secondary} disabled={busy} onClick={() => setConfirm(true)}>Увімкнути реальну торгівлю</button>
        )}
        {note && <p style={{ ...dim, fontSize: 13, color: c.down }}>{note}</p>}

        <p style={{ ...dim, fontSize: 12, color: c.orange }}>
          Жоден бот проєкту не має підтвердженої переваги: за перший місяць форвард-тесту чотири R-боти дали −37.33R на 365 угодах. Увімкнення реальної торгівлі не робить
          стратегію прибутковою — воно робить збиток справжнім. Починай з одного бота, найменшого капіталу й стану «на паузі».
        </p>
      </section>

      <ExchangeKeys />
    </>
  );
}
/** Сторінка налаштувань розділу відкривається тим самим роутером, що й боти: `?live=setup`. */
export const LIVE_SETUP_ID = "setup";

/** Розділ «Трейдінг». */
export function Trading({ openId, onOpen }: { openId: string | null; onOpen: (id: string | null) => void }) {
  const [list, setList] = useState<LiveList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const setup = openId === LIVE_SETUP_ID;
  useEffect(() => {
    if (openId && !setup) return;
    api<LiveList>("/api/live").then(setList, (e) => setError(String(e)));
  }, [openId, setup]);

  if (openId && !setup && BOTS.some((b) => b.id === openId)) return <BotView key={openId} id={openId as BotId} onBack={() => onOpen(null)} />;
  if (error) return <section style={card}><p style={{ ...p, color: c.down }}>{error}</p></section>;
  if (!list) return <section style={card}><Skeleton height={80} /></section>;
  if (setup) return <SetupView list={list} onSaved={setList} onBack={() => onOpen(null)} />;

  // Порядок усередині обох списків один: прибутковіші вище, боти без результату — після них.
  const byResult = (a: LiveBotItem, b: LiveBotItem) => {
    const x = botResultPct(a.rank, list.riskPct);
    const y = botResultPct(b.rank, list.riskPct);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return y - x;
  };
  const on = list.bots.filter((b) => b.live.status !== "off").sort(byResult);
  const off = list.bots.filter((b) => b.live.status === "off").sort(byResult);

  return (
    <>
      {/* Угорі — ті, хто справді торгує реальними грошима: заради них сюди й заходять. Стан розділу
          (вимикач і ключі) йде під ними одним рядком, бо він потрібен рідше, ніж сам список. */}
      {on.length === 0 ? (
        <section style={card}>
          <h2 style={h2}>Поки жодного бота</h2>
          <p style={dim}>Відкрий бота в розділі «Боти» й увімкни там «Реальна торгівля» — він з'явиться тут. Нижче видно всіх, хто це вміє.</p>
        </section>
      ) : (
        on.map((b) => <BotCard key={b.id} b={b} onOpen={() => onOpen(b.id)} />)
      )}

      <LiveBar list={list} onOpen={() => onOpen(LIVE_SETUP_ID)} />

      {!!off.length && (
        <section style={card}>
          <p style={label}>Можуть торгувати, але вимкнені</p>
          <p style={{ ...dim, fontSize: 12 }}>
            Відсоток — паперовий результат бота за 30 днів у % капіталу (боти в R переведені ризиком на угоду {list.riskPct}%). Порядок — від найкращого; «—» означає, що закритих
            угод за цей час не було.
          </p>
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            {off.map((b) => {
              const r = botResultPct(b.rank, list.riskPct);
              return (
                <button
                  key={b.id}
                  type="button"
                  className="press"
                  onClick={() => onOpen(b.id)}
                  style={{
                    display: "flex",
                    alignItems: "baseline",
                    gap: 10,
                    width: "100%",
                    minHeight: 40,
                    border: 0,
                    borderRadius: 10,
                    background: "transparent",
                    color: c.ink,
                    padding: "6px 8px",
                    font: "600 14px Inter, system-ui, sans-serif",
                    textAlign: "left",
                    cursor: "pointer",
                  }}
                >
                  <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{b.name}</span>
                  <span style={{ ...num, color: tone(r), fontWeight: 700 }}>{r === null ? "—" : `${signed(r, 1)}%`}</span>
                  <span aria-hidden style={{ color: c.faint }}>›</span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {!!list.blocked.length && (
        <section style={card}>
          <p style={label}>Не можуть торгувати реально</p>
          {list.blocked.map((b) => (
            <p key={b.id} style={{ ...dim, fontSize: 13 }}>
              <b style={{ color: c.ink }}>{b.name}.</b> {b.why}
            </p>
          ))}
        </section>
      )}
    </>
  );
}
