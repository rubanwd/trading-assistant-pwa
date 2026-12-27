import { useCallback, useEffect, useState } from "react";
import { BOTS, type BotId, type BotMode } from "../shared/bots";
import {
  EXCHANGE_NAME,
  LIVE_EXCHANGES,
  LIVE_STATUSES,
  MARGIN_MODES,
  STATUS_NAME,
  type ExchangeKeyState,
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
}

interface LiveList {
  enabled: boolean;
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

/** Сторінка одного бота в розділі: стан, гроші, журнал дій на біржі. */
function BotView({ id, onBack }: { id: BotId; onBack: () => void }) {
  const [page, setPage] = useState<LiveBotPage | null>(null);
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
  const s = STRATEGY[page.bot.mode];
  const d = page.last?.detail;
  const mine = (d?.open ?? []).filter((o) => (d?.claims ?? []).includes(o.symbol));

  return (
    <>
      <button type="button" style={{ ...secondary, alignSelf: "flex-start" }} onClick={onBack}>← Усі боти</button>

      <section style={{ ...card, borderColor: `${STATUS_COLOR[draft.status]}55` }} className="rise">
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 24, fontWeight: 800 }}>{page.bot.name}</span>
          <Pill color={s.color}>{s.text}</Pill>
          <span style={{ marginLeft: "auto" }}>
            <LiveBadge status={draft.status} exchange={draft.exchange} />
          </span>
        </div>
        <p style={{ ...dim, fontSize: 13 }}>{page.bot.summary}</p>
        <p style={label}>Стан у реальній торгівлі</p>
        <Segmented
          options={LIVE_STATUSES.map((v) => [v, STATUS_NAME[v]] as [LiveStatus, string])}
          value={draft.status}
          onChange={(v) => void save({ status: v })}
        />
        <p style={{ ...dim, fontSize: 12 }}>
          <b>працює</b> — намір бота повторюється на біржі повністю. <b>на паузі</b> — відкрите ведеться далі (стоп підтягується, вихід виконується), нових входів немає.
          <b> вимкнено</b> — бота в розділі немає; позиції, які вже стоять на біржі, цим не закриваються.
        </p>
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
        <h2 style={h2}>Гроші й розмір</h2>
        <p style={{ ...dim, fontSize: 12 }}>
          Правила бота тут не редагуються — вони в розділі «Боти». Тут лише те, скільки грошей бот ставить і на якій біржі.
        </p>
        <NumField
          label="Капітал бота, $"
          value={draft.capitalUsd}
          limit={page.limits.capitalUsd}
          help="Скільки коштів рахунку виділено цьому боту. Від цього числа рахується розмір кожної позиції."
          onChange={(v) => setDraft({ ...draft, capitalUsd: v })}
        />
        {errors.capitalUsd && <span style={{ ...dim, color: c.orange }}>{errors.capitalUsd}</span>}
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
          <span style={{ ...dim, fontSize: 12 }}>Ізольована: збиток позиції обмежений її маржею. Крос: усім балансом рахунку.</span>
        </div>
        <button type="button" style={primary} disabled={busy} onClick={() => void save({})}>Зберегти</button>
        {note && <p style={{ ...dim, fontSize: 13 }}>{note}</p>}
      </section>

      <section style={card}>
        <h2 style={h2}>Що пішло на біржу</h2>
        {page.orders.length === 0 && <p style={dim}>Жодної дії ще не було.</p>}
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {page.orders.map((o) => (
            <div key={o.id} style={{ display: "flex", gap: 8, alignItems: "baseline", fontSize: 13, paddingBottom: 8, borderBottom: `1px solid ${c.line}` }}>
              <span style={{ ...num, color: c.dim, width: 44 }}>{time(o.ts)}</span>
              <span style={{ fontWeight: 600, width: 60 }}>{coin(o.symbol)}</span>
              <span style={{ color: o.status === "error" ? c.down : o.status === "skipped" ? c.orange : c.dim, width: 84 }}>{ACTION[o.action] ?? o.action}</span>
              <span style={{ ...num, flex: 1, minWidth: 0, color: c.dim }}>
                {o.qty !== null ? `${o.qty}` : ""} {o.price !== null ? `@ ${o.price}` : ""}
              </span>
              {o.note && <span style={{ ...dim, fontSize: 12, maxWidth: 160, textAlign: "right" }}>{o.note}</span>}
            </div>
          ))}
        </div>
      </section>

      <section style={card}>
        <h2 style={h2}>Кроки</h2>
        {page.cycles.length === 0 && <p style={dim}>Кроку ще не було.</p>}
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {page.cycles.map((x) => (
            <CycleLine key={x.at} cycle={x} />
          ))}
        </div>
      </section>
    </>
  );
}

/** Розділ «Трейдінг». */
export function Trading({ openId, onOpen }: { openId: string | null; onOpen: (id: string | null) => void }) {
  const [list, setList] = useState<LiveList | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (openId) return;
    api<LiveList>("/api/live").then(setList, (e) => setError(String(e)));
  }, [openId]);

  if (openId && BOTS.some((b) => b.id === openId)) return <BotView key={openId} id={openId as BotId} onBack={() => onOpen(null)} />;
  if (error) return <section style={card}><p style={{ ...p, color: c.down }}>{error}</p></section>;
  if (!list) return <section style={card}><Skeleton height={80} /></section>;

  const on = list.bots.filter((b) => b.live.status !== "off");
  const off = list.bots.filter((b) => b.live.status === "off");

  return (
    <>
      <section style={{ ...card, borderColor: list.enabled ? `${c.up}55` : c.line }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <h2 style={h2}>Реальні гроші</h2>
          <span style={{ marginLeft: "auto" }}>
            <Pill color={list.enabled ? c.up : c.faint} solid={list.enabled}>{list.enabled ? "увімкнено" : "вимкнено"}</Pill>
          </span>
        </div>
        <p style={{ ...dim, fontSize: 13 }}>
          Тут боти торгують на справжньому рахунку. Правила ті самі, що в розділі «Боти»: бот рахує намір, а цей розділ його повторює на біржі — ті самі ордери, ті самі стопи й тейки.
          Головний вимикач — у «Налаштуваннях» → «Трейдінг».
        </p>
        <p style={{ ...dim, fontSize: 12, color: c.orange }}>
          Жоден бот проєкту не має підтвердженої переваги: за перший місяць форвард-тесту чотири R-боти дали −37.33R на 365 угодах. Увімкнення реальної торгівлі не робить стратегію
          прибутковою — воно робить збиток справжнім. Починай з одного бота, найменшого капіталу й стану «на паузі».
        </p>
        <div style={{ display: "flex", gap: 14 }}>
          {LIVE_EXCHANGES.map((x) => (
            <Stat
              key={x}
              label={EXCHANGE_NAME[x]}
              value={list.keys[x].set ? (list.keys[x].demo ? "демо-ключ" : "ключі є") : "без ключів"}
              color={list.keys[x].set ? (list.keys[x].demo ? c.orange : c.up) : c.faint}
            />
          ))}
        </div>
      </section>

      <ExchangeKeys />

      {on.length === 0 && (
        <section style={card}>
          <h2 style={h2}>Поки жодного бота</h2>
          <p style={dim}>
            Відкрий бота в розділі «Боти» й увімкни там «Реальна торгівля» — він з'явиться тут. Нижче видно всіх, хто це вміє.
          </p>
        </section>
      )}

      {on.map((b) => (
        <BotCard key={b.id} b={b} onOpen={() => onOpen(b.id)} />
      ))}

      {!!off.length && (
        <section style={card}>
          <p style={label}>Можуть торгувати, але вимкнені</p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {off.map((b) => (
              <button
                key={b.id}
                type="button"
                className="press"
                onClick={() => onOpen(b.id)}
                style={{ border: `1px solid ${c.line}`, background: "transparent", color: c.dim, borderRadius: 999, padding: "6px 12px", font: "600 13px Inter, system-ui, sans-serif" }}
              >
                {b.name}
              </button>
            ))}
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
