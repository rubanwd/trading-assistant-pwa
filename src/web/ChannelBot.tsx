import { useEffect, useState } from "react";
import type { BotId, BotInfo, ChannelConfig, CounterBotId } from "../shared/bots";
import { positionSize } from "../shared/risk";
import { Backtest, BotBottom, BotHead, type Group, GroupLine, More, OUTCOME, type Outcome, type Period, PERIODS, SIDE, type Side } from "./botParts";
import { fmtPrice, useLivePrice } from "./live";
import { EquityCurve } from "./Stats";
import { api, c, card, coin, day, dim, h2, label, num, p, pct, secondary, signed, time, tone } from "./ui";
import { LiveDot, Pill, PriceChart, Ring, Segmented, Skeleton, Stat, useCandles } from "./viz";

/**
 * Сторінка ботів родини Channel: денний пробій каналу (Channel 20/10 на BTC, Channel Multi на кількох монетах).
 * Стоп підтягується щодня, тейка немає; з пірамідингом у монеті може бути кілька позицій.
 */

type Action = "placed" | "ignored" | "expired" | "disabled" | "none" | "no_slot";
interface Levels { upper: number; lower: number; longStop: number | null; shortStop: number | null }
interface SignalInfo { day: string; side: Side | null; close: number; upper: number; lower: number; action: Action; note: string | null }
interface PositionInfo { id: number; side: Side; status: "pending" | "open"; entry: number; stop: number; initialStop: number; filledAt: string | null; r: number | null }
interface CoinState {
  symbol: string;
  price: number | null;
  levels: Levels | null;
  signal: SignalInfo | null;
  positions: PositionInfo[];
}
interface Detail {
  coins: CoinState[];
  note: string | null;
  errors: string[];
}
interface Body {
  signal: { day: number; close: number; upper: number; lower: number };
  cfg: { entryDays: number; exitDays: number };
  atrPct: number | null;
  trailed: { day: string; stop: number }[];
  exit: { price: number; from: number; to: number; gap: boolean; daily: boolean } | null;
  funding: { r: number; events: number; ambiguous: number } | null;
  skip: "beyond_stop" | "no_price" | null;
}
interface Order {
  id: number;
  created_at: string;
  symbol: string;
  side: Side;
  price: number;
  entry: number;
  stop: number;
  trail_stop: number | null;
  status: "pending" | "cancelled" | "open" | "stop";
  filled_at: string | null;
  resolved_at: string | null;
  exit_price: number | null;
  result_r: number | null;
  fee_r: number | null;
}
interface Trade extends Order { outcome: Outcome; net_r: number | null }
interface Cycle { at: string; status: string; error: string | null; placed: number; open: number; note: string | null; coins: CoinState[]; trailed: { symbol: string; day: string; stop: number }[]; errors: string[] }
interface Page {
  bot: BotInfo;
  enabled: boolean;
  config: ChannelConfig;
  riskPct: number;
  depositUsd: number | null;
  last: { at: string; status: string; error: string | null; detail: Detail } | null;
  cycles: Cycle[];
  active: (Order & { body: Body })[];
  summary: { all: Group; bySide: Record<Side, Group> };
  trades: Trade[];
}

const ACTION: Record<Action, string> = {
  placed: "вхід за ринком",
  ignored: "проігноровано: у монеті вже стеля позицій",
  no_slot: "пропущено: усі місця бота зайняті",
  expired: "прострочено",
  disabled: "бот вимкнено",
  none: "пробою немає",
};

const distPct = (from: number, to: number) => ((to - from) / from) * 100;
const days = (from: string, to: string | null) => Math.max(0, ((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 86_400_000);

/** До закриття доби UTC: «через 5 год 12 хв». */
function untilClose(now = Date.now()): string {
  const left = 86_400_000 - (now % 86_400_000);
  const h = Math.floor(left / 3_600_000);
  const m = Math.floor((left % 3_600_000) / 60_000);
  return h ? `через ${h} год ${m} хв` : `через ${m} хв`;
}

/** Шапка: назва й стан останньої години. Правила й перемикачі — унизу сторінки (`Rules`). */
function Header({ d }: { d: Page }) {
  const stale = d.last ? Date.now() - Date.parse(d.last.at) > 2 * 3_600_000 : false;
  return (
    <BotHead name={d.bot.name}>
      {d.last ? (
        <span style={{ fontSize: 12, color: stale ? c.orange : c.dim }}>
          Остання година: {day(d.last.at)}, {time(d.last.at)}
          {d.enabled ? "" : " · бот вимкнено"}
          {stale ? " · цикл, схоже, не запускався" : ""}
          {d.last.detail.note ? ` · ${d.last.detail.note}` : ""}
        </span>
      ) : (
        <span style={{ fontSize: 12, color: c.dim }}>Бот ще не працював: перша година почнеться з найближчим запуском рушія.</span>
      )}
    </BotHead>
  );
}

/** Правила стратегії, перемикач бота, реальна торгівля й налаштування — унизу сторінки. */
function Rules({ d }: { d: Page }) {
  const cfg = d.config;
  const list = cfg.symbols.map(coin);
  return (
    <BotBottom id={d.bot.id} enabled={d.enabled} brief={d.bot.summary}>
      <p style={{ ...dim, fontSize: 12 }}>
        {list.length === 1 ? list[0] : `${list.length} монет: ${list.join(", ")}`} · свічки 1d UTC · вхід: закриття доби за каналом {cfg.entryDays} діб · стоп: канал {cfg.exitDays} діб, лише в бік
        зменшення ризику · без тейка · {cfg.maxUnits === 1 ? "одна позиція на монету" : `до ${cfg.maxUnits} позицій на монету`}, разом до {cfg.maxPositions} · вікно входу {cfg.entryWindowHours} год ·
        ризик {d.riskPct}% на угоду
      </p>
      {cfg.maxUnits > 1 && (
        <p style={{ ...dim, fontSize: 11 }}>
          Пірамідинг: кожен наступний пробій того самого тренду додає позицію зі своїм входом, стопом і своїм R. Стопи стоять близько один до одного, тож спрацьовують разом — ризик
          множиться на кількість позицій (до {(cfg.maxPositions * d.riskPct).toFixed(1)}% депозиту одночасно).
        </p>
      )}
    </BotBottom>
  );
}

/** Одна монета: позиції або межі каналу, з якими порівнюватиметься наступне закриття доби. */
function CoinCard({ d, state, orders }: { d: Page; state: CoinState; orders: (Order & { body: Body })[] }) {
  const symbol = state.symbol;
  const live = useLivePrice(symbol);
  const { candles } = useCandles(symbol, "1d", 60);
  const price = live ?? state.price ?? null;
  const lv = state.levels;
  const levels: { price: number; color: string; label: string }[] = [];
  for (const [i, o] of orders.entries()) {
    const stop = o.trail_stop ?? o.stop;
    if (o.status === "open") levels.push({ price: o.entry, color: c.blue, label: `вхід ${i + 1} ${fmtPrice(o.entry)}` });
    levels.push({ price: stop, color: c.down, label: `стоп ${orders.length > 1 ? i + 1 : ""} ${fmtPrice(stop)}`.replace("  ", " ") });
  }
  if (!orders.length && lv) {
    levels.push({ price: lv.upper, color: c.up, label: `лонг вище ${fmtPrice(lv.upper)}` }, { price: lv.lower, color: c.down, label: `шорт нижче ${fmtPrice(lv.lower)}` });
  }
  const openR = orders.reduce((sum, o) => {
    const risk = Math.abs(o.entry - o.stop);
    return o.status === "open" && price !== null && risk > 0 ? sum + ((price - o.entry) / risk) * (o.side === "long" ? 1 : -1) : sum;
  }, 0);
  const anyOpen = orders.some((o) => o.status === "open");
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, paddingTop: 10, borderTop: `1px solid ${c.line}` }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span style={{ fontSize: 18, fontWeight: 800 }}>{coin(symbol)}</span>
        {orders.map((o) => (
          <Pill key={o.id} color={SIDE[o.side].color}>
            {SIDE[o.side].icon} {SIDE[o.side].text} · {o.status === "open" ? "позиція" : "вхід за ринком"}
          </Pill>
        ))}
        <span style={{ ...num, marginLeft: "auto", fontSize: 16, fontWeight: 600 }}>{price === null ? "—" : fmtPrice(price)}</span>
        {live !== null && <LiveDot />}
      </div>
      {candles?.length ? <PriceChart candles={candles} live={live} height={150} levels={levels} /> : <Skeleton height={160} />}
      {orders.length ? (
        <>
          {anyOpen && orders.length > 1 && (
            <p style={{ ...num, fontSize: 13 }}>
              Разом <span style={{ color: tone(openR), fontWeight: 700 }}>{signed(openR)}R</span> у {orders.length} позиціях
            </p>
          )}
          {orders.map((o, i) => {
            const stop = o.trail_stop ?? o.stop;
            const risk = Math.abs(o.entry - o.stop);
            const r = o.status === "open" && price !== null && risk > 0 ? ((price - o.entry) / risk) * (o.side === "long" ? 1 : -1) : null;
            const locked = o.status === "open" && risk > 0 ? ((stop - o.entry) / risk) * (o.side === "long" ? 1 : -1) : null;
            const size = d.depositUsd ? positionSize(d.depositUsd, d.riskPct, o.entry, o.stop) : null;
            return (
              <div key={o.id} style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10 }}>
                <Stat
                  label={orders.length > 1 ? `Позиція ${i + 1}` : "Зараз"}
                  value={r === null ? "—" : `${signed(r)}R`}
                  color={r === null ? undefined : tone(r)}
                  sub={o.filled_at ? `з ${day(o.filled_at)}` : "чекає входу"}
                />
                <Stat label="Стоп" value={fmtPrice(stop)} color={c.down} sub={locked === null ? undefined : `гарантує ${signed(locked)}R`} />
                <Stat label="Вхід" value={fmtPrice(o.entry)} sub={size ? `розмір $${Math.round(size.notionalUsd).toLocaleString("uk-UA")}` : o.status === "open" ? `${days(o.filled_at!, null).toFixed(0)} дн` : "за ринком"} />
              </div>
            );
          })}
          {orders.some((o) => o.body.trailed.length > 0) && (
            <p style={{ ...dim, fontSize: 12 }}>Стоп підтягується після кожного закриття доби й діє з наступної доби.</p>
          )}
        </>
      ) : lv && price !== null ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span style={{ ...num, fontSize: 13 }}>
            <span style={{ color: c.up, fontWeight: 700 }}>▲ Лонг</span>, якщо доба закриється вище {fmtPrice(lv.upper)} ({signed(distPct(price, lv.upper))}%), стоп {lv.longStop === null ? "—" : fmtPrice(lv.longStop)}
          </span>
          <span style={{ ...num, fontSize: 13 }}>
            <span style={{ color: c.down, fontWeight: 700 }}>▼ Шорт</span>, якщо нижче {fmtPrice(lv.lower)} ({signed(distPct(price, lv.lower))}%), стоп {lv.shortStop === null ? "—" : fmtPrice(lv.shortStop)}
          </span>
        </div>
      ) : (
        <p style={dim}>Межі каналу з'являться після першої години бота.</p>
      )}
    </div>
  );
}

/** Зараз: по монеті на картку, з позиціями або межами каналу. У багатомонетних ботів монета вибирається перемикачем. */
function Now({ d }: { d: Page }) {
  const coins = d.last?.detail.coins?.length ? d.last.detail.coins : d.config.symbols.map((symbol) => ({ symbol, price: null, levels: null, signal: null, positions: [] }));
  const withPos = coins.filter((x) => d.active.some((o) => o.symbol === x.symbol));
  const [pick, setPick] = useState<string>(withPos[0]?.symbol ?? coins[0]?.symbol ?? "");
  const many = coins.length > 1;
  const shown = many ? coins.filter((x) => x.symbol === pick) : coins;
  const taken = d.active.length;
  return (
    <section style={{ ...card, gap: 12 }} className="rise">
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <h2 style={h2}>Зараз</h2>
        {many && (
          <span style={{ fontSize: 12, color: c.dim }}>
            {taken} з {d.config.maxPositions} місць зайнято
          </span>
        )}
        <span style={{ fontSize: 12, color: c.dim, marginLeft: "auto" }}>закриття доби {untilClose()}</span>
      </div>
      {many && (
        <Segmented
          options={coins.map((x): [string, string] => {
            const n = d.active.filter((o) => o.symbol === x.symbol).length;
            return [x.symbol, `${coin(x.symbol)}${n ? ` ·${n}` : ""}`];
          })}
          value={pick}
          onChange={setPick}
        />
      )}
      {shown.map((x) => (
        <CoinCard key={x.symbol} d={d} state={x} orders={d.active.filter((o) => o.symbol === x.symbol)} />
      ))}
      <p style={{ ...dim, fontSize: 11 }}>
        Межі — найбільший High і найменший Low останніх {d.config.entryDays} діб; сигнал дає лише закриття доби за ними, не дотик. Виконання паперове: вхід за першою ціною 15m після
        закриття доби, стоп за свічками 15m Bybit.
      </p>
    </section>
  );
}

function SummaryCard({ d }: { d: Page }) {
  const g = d.summary.all;
  const pctDeposit = g.totalR * d.riskPct;
  return (
    <section style={card} className="rise">
      <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
        <Ring value={g.winRate} size={88} stroke={8} color={c.up} track={g.closed ? `${c.down}88` : c.line} label="частка угод у плюсі">
          <span style={{ ...num, fontSize: 20, fontWeight: 700 }}>{pct(g.winRate)}</span>
          <span style={{ fontSize: 9, color: c.dim }}>у плюсі</span>
        </Ring>
        <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
          <span style={{ ...num, fontSize: 26, fontWeight: 700, color: g.closed ? tone(g.totalR) : c.dim }}>{g.closed ? `${signed(g.totalR)}R` : "—"}</span>
          <span style={{ fontSize: 12, color: c.dim }}>
            після комісій і фандингу · {g.closed} закритих угод
            {g.closed ? ` · ${signed(pctDeposit)}% депозиту` : ""}
            {g.closed && d.depositUsd ? ` (${signed((pctDeposit / 100) * d.depositUsd, 0)} $)` : ""}
          </span>
        </div>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10 }}>
        <Stat label="Середнє" value={g.avgR === null ? "—" : `${signed(g.avgR, 3)}R`} color={g.avgR === null ? undefined : tone(g.avgR)} sub="на угоду" />
        <Stat label="Відкрито" value={String(g.open)} color={c.blue} />
        <Stat label="Без входу" value={String(g.cancelled)} sub="ціна вже за стопом" />
      </div>
      <GroupLine name="▲ Лонг" g={d.summary.bySide.long} />
      <GroupLine name="▼ Шорт" g={d.summary.bySide.short} />
      <p style={{ ...dim, fontSize: 11 }}>R рахується від стопа на момент входу; вихід за підтягнутим стопом може бути в плюсі. Результат — у R, тож від розміру депозиту не залежить.</p>
    </section>
  );
}

/** Підсумок по монетах: у багатомонетних ботів видно, чи тримається результат на одній монеті. */
function ByCoin({ trades }: { trades: Trade[] }) {
  const rows = [...new Set(trades.map((t) => t.symbol))]
    .map((symbol) => {
      const own = trades.filter((t) => t.symbol === symbol && t.net_r !== null);
      const total = own.reduce((s, t) => s + t.net_r!, 0);
      return { symbol, closed: own.length, total, avg: own.length ? total / own.length : null, wins: own.filter((t) => t.net_r! > 0).length };
    })
    .filter((x) => x.closed > 0)
    .sort((a, b) => b.total - a.total);
  if (rows.length < 2) return null;
  return (
    <section style={card}>
      <h2 style={h2}>По монетах</h2>
      {rows.map((x) => (
        <div key={x.symbol} style={{ display: "flex", alignItems: "baseline", gap: 8, padding: "6px 0", borderTop: `1px solid ${c.line}`, fontSize: 13 }}>
          <span style={{ fontWeight: 700, minWidth: 56 }}>{coin(x.symbol)}</span>
          <span style={{ ...num, color: c.dim, fontSize: 12 }}>
            {x.closed} угод · у плюсі {pct(x.closed ? x.wins / x.closed : null)}
          </span>
          <span style={{ ...num, marginLeft: "auto", color: c.dim, fontSize: 12 }}>{x.avg === null ? "" : `${signed(x.avg, 3)}R на угоду`}</span>
          <span style={{ ...num, fontWeight: 700, color: tone(x.total), minWidth: 60, textAlign: "right" }}>{signed(x.total)}R</span>
        </div>
      ))}
      <p style={{ ...dim, fontSize: 11 }}>У бектесті підсумок часто тримався на одній-двох монетах. Якщо так само вийде й тут, ширина списку переваги не дає.</p>
    </section>
  );
}

function TradeRow({ t, id, many }: { t: Trade; id: BotId; many: boolean }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<(Order & { body: Body }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toggle = () => {
    setOpen(!open);
    if (!detail && !open) api<Order & { body: Body }>(`/api/bots/${id}/orders/${t.id}`).then(setDetail, (e) => setError(String(e)));
  };
  const side = SIDE[t.side];
  const o = OUTCOME[t.outcome];
  const b = detail?.body;
  return (
    <div style={{ borderBottom: `1px solid ${c.line}` }}>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        style={{ width: "100%", background: "none", border: 0, color: c.ink, font: "inherit", textAlign: "left", padding: "10px 0", display: "flex", flexDirection: "column", gap: 4, cursor: "pointer" }}
      >
        <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <span style={{ ...num, fontSize: 12, color: c.dim, flex: "none" }}>{day(t.filled_at ?? t.created_at)}</span>
          {many && <span style={{ fontWeight: 700, fontSize: 13, flex: "none" }}>{coin(t.symbol)}</span>}
          <span style={{ color: side.color, fontSize: 14, fontWeight: 700, whiteSpace: "nowrap" }}>
            {side.icon} {side.text}
          </span>
          <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 6, flex: "none" }}>
            <Pill color={o.color} style={{ fontSize: 11 }}>
              {o.icon} {t.status === "open" ? "позиція" : t.status === "stop" ? "вихід за стопом" : o.text}
            </Pill>
            {t.net_r !== null && <span style={{ ...num, fontWeight: 700, fontSize: 14, color: tone(t.net_r), minWidth: 56, textAlign: "right" }}>{signed(t.net_r)}R</span>}
          </span>
        </span>
        <span style={{ ...num, fontSize: 12, color: c.dim, display: "flex", flexWrap: "wrap", gap: "2px 10px" }}>
          <span>
            вхід <span style={{ color: c.blue }}>{fmtPrice(t.entry)}</span>
          </span>
          <span>
            стоп <span style={{ color: c.down }}>{fmtPrice(t.stop)}</span>
            {t.trail_stop !== null && t.trail_stop !== t.stop ? ` → ${fmtPrice(t.trail_stop)}` : ""}
          </span>
          {t.exit_price !== null && t.resolved_at && <span>вихід {fmtPrice(t.exit_price)} {day(t.resolved_at)}</span>}
          {t.filled_at && <span>{days(t.filled_at, t.resolved_at).toFixed(0)} дн</span>}
          <span style={{ marginLeft: "auto", color: c.blue }}>{open ? "▴" : "▾"}</span>
        </span>
      </button>
      {open && (
        <div style={{ padding: "0 0 12px" }}>
          {error ? (
            <p style={{ ...dim, color: c.orange }}>{error}</p>
          ) : !detail || !b ? (
            <Skeleton height={60} />
          ) : (
            <p style={{ ...num, ...dim, fontSize: 12 }}>
              Сигнал {day(new Date(b.signal.day).toISOString())}: закриття {fmtPrice(b.signal.close)} при каналі {fmtPrice(b.signal.lower)} … {fmtPrice(b.signal.upper)} ({b.cfg.entryDays}/{b.cfg.exitDays})
              {b.atrPct !== null ? ` · ATR 1d ${b.atrPct.toFixed(1)}%` : ""} · стоп на вході {Math.abs(distPct(t.entry, t.stop)).toFixed(1)}%
              {b.trailed.length ? ` · стоп підтягнуто ${b.trailed.length} раз` : ""}
              {b.exit ? ` · вихід ${b.exit.gap ? "за Open (геп за стопом)" : "за стопом"}${b.exit.daily ? ", перевірено денною свічкою" : ""}` : ""}
              {detail.result_r !== null ? ` · ${signed(detail.result_r)}R до витрат` : ""}
              {b.funding ? ` · фандинг ${signed(b.funding.r, 3)}R (${b.funding.events} нарахувань${b.funding.ambiguous ? `, ${b.funding.ambiguous} неоднозначних` : ""})` : ""}
              {detail.fee_r !== null && b.funding ? ` · комісії ${(detail.fee_r + b.funding.r).toFixed(3)}R` : ""}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Перший віджет сторінки: угоди бота. Перемикач періоду стоїть тут, бо фільтрує саме цей список
 * і підсумки під ним.
 */
function Trades({ d, many, period, onPeriod }: { d: Page; many: boolean; period: Period; onPeriod: (p: Period) => void }) {
  const [limit, setLimit] = useState(12);
  const trades = d.trades;
  const g = d.summary.all;
  return (
    <section style={card} className="rise">
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <h2 style={h2}>Угоди</h2>
        <span style={{ ...num, marginLeft: "auto", fontSize: 18, fontWeight: 800, color: g.closed ? tone(g.totalR) : c.dim }}>{g.closed ? `${signed(g.totalR)}R` : "—"}</span>
      </div>
      <Segmented options={PERIODS} value={period} onChange={onPeriod} size="sm" />
      {g.closed > 0 && (
        <span style={{ ...num, fontSize: 12, color: c.dim }}>
          {g.closed} закритих · у плюсі {pct(g.winRate)} · середнє {g.avgR === null ? "—" : `${signed(g.avgR, 3)}R`} · після комісій і фандингу
        </span>
      )}
      {!trades.length && <p style={dim}>За цей період угод не було: бот входить лише після закриття доби за межею каналу, у середньому раз на місяць на монету.</p>}
      {trades.slice(0, limit).map((t) => (
        <TradeRow key={t.id} t={t} id={d.bot.id} many={many} />
      ))}
      <More rest={trades.length - limit} onMore={() => setLimit(limit + 30)} />
    </section>
  );
}

/** Журнал: денні сигнали всіх монет, перерахунки стопа й збої. Порожні години не показуються. */
function Journal({ cycles }: { cycles: Cycle[] }) {
  const [open, setOpen] = useState(false);
  const rows = cycles
    .map((x) => ({ ...x, signals: (x.coins ?? []).filter((co) => co.signal) }))
    .filter((x) => x.signals.length || x.trailed.length || x.note || x.error || x.errors.length);
  if (!rows.length) return null;
  return (
    <section style={card}>
      <button type="button" onClick={() => setOpen(!open)} style={{ background: "none", border: 0, color: c.ink, font: "inherit", textAlign: "left", padding: 0, display: "flex", alignItems: "baseline", gap: 8, cursor: "pointer" }}>
        <h2 style={h2}>Журнал</h2>
        <span style={{ fontSize: 12, color: c.blue, marginLeft: "auto" }}>{open ? "сховати ▴" : `${rows.length} подій ▾`}</span>
      </button>
      {open &&
        rows.map((x) => (
          <div key={x.at} style={{ display: "flex", flexDirection: "column", gap: 2, padding: "6px 0", borderTop: `1px solid ${c.line}`, fontSize: 12 }}>
            <span style={{ ...num, color: c.dim }}>
              {day(x.at)} {time(x.at)}
            </span>
            {x.signals.map((co) => (
              <span key={co.symbol}>
                <span style={label}>
                  {coin(co.symbol)} · доба {co.signal!.day}
                </span>{" "}
                {co.signal!.side ? (
                  <span style={{ color: SIDE[co.signal!.side].color, fontWeight: 600 }}>
                    {SIDE[co.signal!.side].icon} {SIDE[co.signal!.side].text}
                  </span>
                ) : null}{" "}
                закриття {fmtPrice(co.signal!.close)}, канал {fmtPrice(co.signal!.lower)} … {fmtPrice(co.signal!.upper)} · {ACTION[co.signal!.action]}
                {co.signal!.note ? ` (${co.signal!.note})` : ""}
              </span>
            ))}
            {x.trailed.map((t, i) => (
              <span key={`${t.symbol ?? ""}${t.day}${i}`} style={{ color: c.dim }}>
                {t.symbol ? `${coin(t.symbol)}: ` : ""}стоп після закриття {t.day}: {fmtPrice(t.stop)}
              </span>
            ))}
            {(x.note || x.error) && <span style={{ color: c.orange }}>{x.note ?? x.error}</span>}
            {x.errors.map((e) => (
              <span key={e} style={{ color: c.orange }}>
                {e}
              </span>
            ))}
          </div>
        ))}
    </section>
  );
}

export function ChannelView({ id, onBack }: { id: Exclude<BotId, "carry" | "trend" | CounterBotId>; onBack: () => void }) {
  const [period, setPeriod] = useState<Period>("all");
  const [data, setData] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Page>(`/api/bots/${id}?period=${period}`).then(
      (d) => {
        setData(d);
        setError(null);
      },
      (e) => setError(String(e)),
    );
  }, [id, period]);
  const curve = (data?.trades ?? [])
    .filter((t) => t.net_r !== null)
    .map((t) => ({ r: t.net_r!, at: t.resolved_at ?? t.created_at, symbol: t.symbol }))
    .sort((a, b) => a.at.localeCompare(b.at));
  const many = (data?.config.symbols.length ?? 1) > 1;
  return (
    <>
      <button type="button" style={{ ...secondary, alignSelf: "flex-start" }} onClick={onBack}>
        ← Усі боти
      </button>
      {error && <p style={{ ...p, color: c.orange }}>{error}</p>}
      {!data && !error && (
        <>
          <Skeleton height={100} />
          <Skeleton height={320} />
        </>
      )}
      {data && (
        <>
          <Header d={data} />
          <Trades d={data} many={many} period={period} onPeriod={setPeriod} />
          <Now d={data} />
          <SummaryCard d={data} />
          {many && <ByCoin trades={data.trades} />}
          <EquityCurve trades={curve} title="Крива результату бота" />
          <Backtest id={id} mode="channel" />
          <Journal cycles={data.cycles} />
          <Rules d={data} />
          <p style={{ ...dim, fontSize: 11 }}>
            Паперова торгівля: ордери на біржу не йдуть, торгових ключів немає. Вхід і вихід за ринком (taker), R — після комісій і фандингу за історичними ставками Bybit.
          </p>
        </>
      )}
    </>
  );
}
