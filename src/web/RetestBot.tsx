import { useEffect, useState } from "react";
import type { BotInfo, RetestConfig } from "../shared/bots";
import { positionSize } from "../shared/risk";
import { Backtest, BotBottom, BotHead, type Group, GroupLine, More, OUTCOME, type Outcome, type Period, PERIODS, SIDE, type Side } from "./botParts";
import { fmtPrice, useLivePrice } from "./live";
import { EquityCurve } from "./Stats";
import { api, c, card, coin, dim, h2, label, num, p, pct, secondary, signed, time, tone } from "./ui";
import { LiveDot, Pill, PriceChart, Ring, Segmented, Skeleton, Stat, useCandles } from "./viz";

/**
 * Сторінка бота Breakout Retest. Від решти сторінок відрізняється блоком «Що сталося з пробоями»:
 * у цього бота одне місце на всіх, тож головне питання не «як пішла угода», а «чому саме ця монета».
 */

type Status = "pending" | "cancelled" | "open" | "target" | "stop" | "timeout";
type Decision = "placed" | "stale" | "no_side" | "no_slot" | "cooldown" | "missed" | "no_candles" | "disabled" | "error";

/** Сам сетап у момент постановки ордера: bot_orders.body. */
interface Body {
  v: 1;
  setup: {
    at: string;
    ageBars: number;
    prevHigh: number;
    peak: number;
    rangeAtr: number;
    breakPct: number;
    price: number;
    gapPct: number;
    turnoverM: number | null;
    targetR: number;
  };
  cfg: { lookback: number; entryPullback: number; targetGap: number; stopAtr: number; maxHoldHours: number; hardHoldHours: number };
}

interface Order {
  id: number;
  created_at: string;
  symbol: string;
  side: Side;
  rank: number;
  price: number;
  atr: number;
  entry: number;
  stop: number;
  target: number;
  status: Status;
  filled_at: string | null;
  resolved_at: string | null;
  exit_price: number | null;
  result_r: number | null;
  fee_r: number | null;
}
interface Trade extends Order { outcome: Outcome; net_r: number | null }
interface ActiveOrder extends Order { body: Body }
interface OrderFull extends Trade { body: Body }

/** Рядок блоку «Що сталося з пробоями»: RetestCycleDetail.setups. */
interface Setup {
  symbol: string;
  rank: number;
  side: Side;
  at: string;
  ageBars: number;
  rangeAtr: number;
  breakPct: number;
  gapPct: number | null;
  targetR: number | null;
  turnoverM: number | null;
  decision: Decision;
}

interface Cycle {
  at: string;
  status: string;
  error: string | null;
  chosen: string[];
  placed: number;
  resolved: { target: number; stop: number; timeout: number; cancelled: number };
  open: number;
  note: string | null;
}

interface Page {
  bot: BotInfo;
  enabled: boolean;
  config: RetestConfig;
  riskPct: number;
  depositUsd: number | null;
  from: string | null;
  last: { at: string; status: string; error: string | null; detail: { setups?: Setup[]; universe?: { size: number; at: string | null; top: string[]; error: string | null }; note: string | null } } | null;
  cycles: Cycle[];
  active: ActiveOrder[];
  summary: { all: Group; bySide: Record<Side, Group>; bySymbol: ({ symbol: string } & Group)[] };
  trades: Trade[];
}

const STATUS: Record<Status, { text: string; color: string }> = {
  pending: { text: "лімітка чекає", color: c.blue },
  cancelled: { text: "знята", color: c.faint },
  open: { text: "позиція", color: c.blue },
  target: { text: "тейк ✓", color: c.up },
  stop: { text: "стоп", color: c.down },
  timeout: { text: "за часом", color: c.dim },
};

/** Чому пробій став або не став ліміткою. Текст пояснює правило, а не повторює код. */
const DECISION: Record<Decision, { text: string; color: string }> = {
  placed: { text: "лімітка поставлена", color: c.up },
  missed: { text: "ціна вже нижче лімітки", color: c.faint },
  no_slot: { text: "місце зайняте", color: c.dim },
  cooldown: { text: "пауза по монеті", color: c.dim },
  stale: { text: "пробій застарів", color: c.faint },
  no_side: { text: "цей бік вимкнено", color: c.faint },
  no_candles: { text: "немає свічок", color: c.orange },
  disabled: { text: "бот вимкнено", color: c.faint },
  error: { text: "помилка", color: c.orange },
};

const distPct = (from: number, to: number) => ((to - from) / from) * 100;

/** Правила бота одним абзацом — з налаштувань, а не з тексту, щоб не розходились. */
function rule(cfg: RetestConfig): string {
  const side = cfg.sides === "long" ? "лонг" : cfg.sides === "short" ? "шорт" : "обидва боки";
  return (
    `Щопівгодини ${cfg.topN} найгарячіших монет за обігом за добу · пробій максимуму ${cfg.lookback} свічок 15m закриттям за рівнем ≥ ${cfg.minBreakPct}% ` +
    `· висота ≥ ${cfg.minRangeAtr} ATR, не старший за ${cfg.maxAgeBars} свічки · лімітка на ${cfg.entryPullback} висоти нижче максимуму (живе ${cfg.orderTtlMin} хв) ` +
    `· тейк на максимумі · стоп ${cfg.stopAtr} ATR 15m (не ближче ${cfg.minStopPct}%) · у плюсі вихід через ${cfg.maxHoldHours} год, у мінусі — до стопа` +
    `${cfg.hardHoldHours > 0 ? ` (жорсткий вихід через ${cfg.hardHoldHours} год)` : ""} · ${side} · до ${cfg.maxPositions} ${cfg.maxPositions === 1 ? "монети" : "монет"} одночасно · пауза ${cfg.cooldownHours} год`
  );
}

/** Шапка: назва й стан останнього циклу. Правила й перемикачі — унизу сторінки (`Rules`). */
function Header({ d }: { d: Page }) {
  const last = d.last;
  const stale = last ? Date.now() - Date.parse(last.at) > 2 * 3_600_000 : false;
  return (
    <BotHead name={d.bot.name}>
      {last ? (
        <span style={{ fontSize: 12, color: stale ? c.orange : c.dim }}>
          Останній цикл: {time(last.at)} · монет {last.detail.universe?.size ?? "—"}
          {d.enabled ? "" : " · бот вимкнено"}
          {stale ? " · цикл, схоже, не запускався" : ""}
          {last.detail.note ? ` · ${last.detail.note}` : ""}
        </span>
      ) : (
        <span style={{ fontSize: 12, color: c.dim }}>Бот ще не працював: перший цикл почнеться з найближчим запуском рушія.</span>
      )}
    </BotHead>
  );
}

/** Правила стратегії, перемикач бота, реальна торгівля й налаштування — унизу сторінки. */
function Rules({ d }: { d: Page }) {
  const u = d.last?.detail.universe;
  return (
    <BotBottom id={d.bot.id} enabled={d.enabled} brief={d.bot.summary}>
      <p style={{ ...dim, fontSize: 12 }}>
        {rule(d.config)} · ризик {d.riskPct}% на угоду
      </p>
      <p style={{ ...p, fontSize: 12, color: c.orange }}>
        Перевіреної переваги в цих правилах немає: бектест за три роки дав −0.305R на угоду, і довірчий інтервал нуля не накриває (картка бектесту вище). Бот працює як
        форвард-тест ідеї, а не як ставка на дохід.
      </p>
      {u && (
        <p style={{ ...dim, fontSize: 11 }}>
          Список: топ-{d.config.topN} за обігом за добу з тікерів Bybit, {u.size} монет{u.top.length ? ` · найгарячіші ${u.top.slice(0, 5).map(coin).join(", ")}` : ""}
          {u.error ? ` · оновити список не вдалося: ${u.error}` : ""}.
        </p>
      )}
    </BotBottom>
  );
}

function OrderLine({ o, live, sizing }: { o: ActiveOrder; live: number | null; sizing: { depositUsd: number | null; riskPct: number } }) {
  const side = SIDE[o.side];
  const size = sizing.depositUsd ? positionSize(sizing.depositUsd, sizing.riskPct, o.entry, o.stop) : null;
  const isPos = o.status === "open";
  const risk = Math.abs(o.entry - o.stop);
  const pnl = isPos && live !== null && risk > 0 ? ((live - o.entry) / risk) * (o.side === "long" ? 1 : -1) : null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4, padding: "8px 0", borderTop: `1px solid ${c.line}` }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ color: side.color, fontWeight: 700, fontSize: 14 }}>
          {side.icon} {side.text}
        </span>
        <Pill color={STATUS[o.status].color} style={{ fontSize: 11 }}>
          {isPos ? `позиція з ${o.filled_at ? time(o.filled_at) : "—"}` : STATUS[o.status].text}
        </Pill>
        {pnl !== null && <span style={{ ...num, marginLeft: "auto", fontWeight: 700, color: tone(pnl) }}>{signed(pnl)}R</span>}
      </div>
      <span style={{ ...num, fontSize: 12, color: c.dim, display: "flex", flexWrap: "wrap", gap: "2px 10px" }}>
        <span>
          вхід <span style={{ color: c.blue }}>{fmtPrice(o.entry)}</span> ({signed(distPct(o.price, o.entry))}%)
        </span>
        <span>
          тейк <span style={{ color: c.up }}>{fmtPrice(o.target)}</span> ({o.body.setup.targetR.toFixed(2)}R)
        </span>
        <span>
          стоп <span style={{ color: c.down }}>{fmtPrice(o.stop)}</span> ({Math.abs(distPct(o.entry, o.stop)).toFixed(2)}%)
        </span>
        {size && <span>розмір ${Math.round(size.notionalUsd).toLocaleString("uk-UA")}</span>}
      </span>
      <span style={{ ...num, fontSize: 11, color: c.faint }}>
        пробитий максимум {fmtPrice(o.body.setup.prevHigh)} · новий {fmtPrice(o.body.setup.peak)} · висота {o.body.setup.rangeAtr.toFixed(2)} ATR
      </span>
    </div>
  );
}

/** Зараз: лімітка чи позиція з графіком 15m — саме на цьому таймфреймі бот і шукає пробій. */
function Now({ d }: { d: Page }) {
  const symbols = [...new Set(d.active.map((o) => o.symbol))];
  const [sel, setSel] = useState<string | null>(symbols[0] ?? null);
  const symbol = sel && symbols.includes(sel) ? sel : (symbols[0] ?? null);
  const live = useLivePrice(symbol);
  const { candles } = useCandles(symbol, "15m", 96);
  if (!symbol) {
    return (
      <section style={card}>
        <h2 style={h2}>Зараз</h2>
        <p style={dim}>Робочих ліміток і відкритих позицій немає.</p>
      </section>
    );
  }
  const orders = d.active.filter((o) => o.symbol === symbol);
  const lastPrice = orders.reduce((a, o) => (o.created_at > a.created_at ? o : a), orders[0]!).price;
  const levels = orders.flatMap((o) => [
    { price: o.entry, color: c.blue, label: `вхід ${fmtPrice(o.entry)}` },
    { price: o.target, color: c.up, label: "тейк (максимум)" },
    { price: o.stop, color: c.down, label: "стоп" },
    { price: o.body.setup.prevHigh, color: c.violet, label: "пробитий максимум" },
  ]);
  return (
    <section style={{ ...card, gap: 12 }} className="rise">
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <h2 style={h2}>Зараз</h2>
        <span style={{ fontSize: 12, color: c.dim, marginLeft: "auto" }}>
          ліміток {d.active.filter((o) => o.status === "pending").length} · позицій {d.active.filter((o) => o.status === "open").length}
        </span>
      </div>
      {symbols.length > 1 && <Segmented options={symbols.map((s) => [s, coin(s)] as [string, string])} value={symbol} onChange={setSel} size="sm" />}
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <span style={{ fontSize: 22, fontWeight: 800 }}>{coin(symbol)}</span>
        <Pill color={c.violet}>№{orders[0]!.rank} за обігом</Pill>
        <span style={{ ...num, marginLeft: "auto", fontSize: 16, fontWeight: 600 }}>{fmtPrice(live ?? lastPrice)}</span>
        {live !== null && <LiveDot />}
      </div>
      {candles?.length ? <PriceChart candles={candles} live={live} height={170} levels={levels} /> : <Skeleton height={190} />}
      <div>
        {orders.map((o) => (
          <OrderLine key={o.id} o={o} live={live} sizing={d} />
        ))}
      </div>
      <p style={{ ...dim, fontSize: 11 }}>
        Лімітка живе {d.config.orderTtlMin} хв і наново не переставляється: наступний цикл шукає пробій заново. Виконання паперове — вхід, коли ціна пройшла лімітку,
        тейк і стоп за свічками 15m.
      </p>
    </section>
  );
}

/** Що сталося з пробоями останнього циклу: у бота одне місце, тож відмов більше, ніж входів. */
function Setups({ d }: { d: Page }) {
  const setups = d.last?.detail.setups ?? [];
  const [all, setAll] = useState(false);
  if (!setups.length) return null;
  const shown = all ? setups : setups.slice(0, 8);
  return (
    <section style={card}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <h2 style={h2}>Що сталося з пробоями</h2>
        <span style={{ fontSize: 12, color: c.dim, marginLeft: "auto" }}>{d.last ? time(d.last.at) : ""}</span>
      </div>
      {shown.map((s) => (
        <div key={`${s.symbol}-${s.at}`} style={{ display: "flex", flexDirection: "column", gap: 3, padding: "6px 0", borderBottom: `1px solid ${c.line}` }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, flexWrap: "wrap" }}>
            <span style={{ ...num, width: 24, color: c.faint }}>№{s.rank}</span>
            <span style={{ fontWeight: 700, width: 56 }}>{coin(s.symbol)}</span>
            <span style={{ color: SIDE[s.side].color, fontSize: 12 }}>{SIDE[s.side].icon}</span>
            <Pill color={DECISION[s.decision].color} style={{ fontSize: 11, marginLeft: "auto" }}>
              {DECISION[s.decision].text}
            </Pill>
          </div>
          <span style={{ ...num, fontSize: 11, color: c.dim, paddingLeft: 32, display: "flex", flexWrap: "wrap", gap: "0 10px" }}>
            <span>пробій {time(s.at)}</span>
            <span>за рівнем {s.breakPct.toFixed(2)}%</span>
            <span>висота {s.rangeAtr.toFixed(2)} ATR</span>
            {s.gapPct !== null && <span>відкат до лімітки {s.gapPct.toFixed(2)}%</span>}
            {s.targetR !== null && <span>тейк {s.targetR.toFixed(2)}R</span>}
            {s.turnoverM !== null && <span>обіг ${s.turnoverM.toFixed(0)} млн</span>}
          </span>
        </div>
      ))}
      {setups.length > 8 && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          style={{ background: "none", border: 0, color: c.blue, font: "600 13px Inter, system-ui, sans-serif", textAlign: "left", padding: 0, minHeight: 32, cursor: "pointer" }}
        >
          {all ? "Сховати ▴" : `Усі ${setups.length} ▾`}
        </button>
      )}
      <p style={{ ...dim, fontSize: 11 }}>
        «Ціна вже нижче лімітки» — відкат стався до того, як бот побачив пробій: наздоганяти його за ринком бот не буде. «Місце зайняте» — одночасно працює лише{" "}
        {d.config.maxPositions} монета.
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
            після комісій · {g.closed} закритих угод
            {g.closed ? ` · ${signed(pctDeposit)}% депозиту` : ""}
            {g.closed && d.depositUsd ? ` (${signed((pctDeposit / 100) * d.depositUsd, 0)} $)` : ""}
          </span>
        </div>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10 }}>
        <Stat label="Тейк" value={String(g.target)} color={c.up} />
        <Stat label="Стоп" value={String(g.stop)} color={c.down} />
        <Stat label="За часом" value={String(g.timeout)} sub="лише в плюсі" />
        <Stat label="Середнє" value={g.avgR === null ? "—" : `${signed(g.avgR, 3)}R`} color={g.avgR === null ? undefined : tone(g.avgR)} sub="на угоду" />
        <Stat label="Відкрито" value={String(g.open)} color={c.blue} />
        <Stat label="Виконалось" value={pct(g.fillRate)} sub={`${g.filled} з ${g.filled + g.cancelled} ліміток`} />
      </div>
      <p style={{ ...dim, fontSize: 11 }}>
        У плюсі — тейк або закриття за часом (воно тут буває лише в плюсі). Зняті без виконання лімітки зберігаються 30 днів, тож частка виконаних — за останній місяць.
      </p>
    </section>
  );
}

function Breakdown({ d }: { d: Page }) {
  const s = d.summary;
  const [more, setMore] = useState(false);
  const coins = more ? s.bySymbol : s.bySymbol.slice(0, 6);
  return (
    <section style={card}>
      <h2 style={h2}>Розріз</h2>
      <span style={{ ...label, marginTop: 4 }}>Напрямок</span>
      <GroupLine name="▲ Лонг" g={s.bySide.long} />
      <GroupLine name="▼ Шорт" g={s.bySide.short} />
      {s.bySymbol.length > 0 && (
        <>
          <span style={{ ...label, marginTop: 4 }}>Монети</span>
          {coins.map((x) => (
            <GroupLine key={x.symbol} name={coin(x.symbol)} g={x} />
          ))}
          {s.bySymbol.length > 6 && (
            <button
              type="button"
              onClick={() => setMore(!more)}
              style={{ background: "none", border: 0, color: c.blue, font: "600 13px Inter, system-ui, sans-serif", textAlign: "left", padding: 0, minHeight: 32, cursor: "pointer" }}
            >
              {more ? "Сховати ▴" : `Усі ${s.bySymbol.length} монет ▾`}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function TradeRow({ t }: { t: Trade }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<OrderFull | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toggle = () => {
    setOpen(!open);
    if (!detail && !open) api<OrderFull>(`/api/bots/rts/orders/${t.id}`).then(setDetail, (e) => setError(String(e)));
  };
  const side = SIDE[t.side];
  const o = OUTCOME[t.outcome];
  const s = detail?.body.setup;
  return (
    <div style={{ borderBottom: `1px solid ${c.line}` }}>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        style={{ width: "100%", background: "none", border: 0, color: c.ink, font: "inherit", textAlign: "left", padding: "10px 0", display: "flex", flexDirection: "column", gap: 4, cursor: "pointer" }}
      >
        <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <span style={{ ...num, fontSize: 12, color: c.dim, flex: "none" }}>{time(t.filled_at ?? t.created_at)}</span>
          <span style={{ fontWeight: 700, fontSize: 15 }}>{coin(t.symbol)}</span>
          <span style={{ color: side.color, fontSize: 13, fontWeight: 600, whiteSpace: "nowrap" }}>
            {side.icon} {side.text}
          </span>
          <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 6, flex: "none" }}>
            <Pill color={o.color} style={{ fontSize: 11 }}>
              {o.icon} {STATUS[t.status].text}
            </Pill>
            {t.net_r !== null && <span style={{ ...num, fontWeight: 700, fontSize: 14, color: tone(t.net_r), minWidth: 56, textAlign: "right" }}>{signed(t.net_r)}R</span>}
          </span>
        </span>
        <span style={{ ...num, fontSize: 12, color: c.dim, display: "flex", flexWrap: "wrap", gap: "2px 10px" }}>
          <span>
            вхід <span style={{ color: c.blue }}>{fmtPrice(t.entry)}</span>
          </span>
          <span>
            тейк <span style={{ color: c.up }}>{fmtPrice(t.target)}</span>
          </span>
          <span>
            стоп <span style={{ color: c.down }}>{fmtPrice(t.stop)}</span>
          </span>
          {t.exit_price !== null && t.resolved_at && (
            <span>
              вихід {fmtPrice(t.exit_price)} о {time(t.resolved_at)}
            </span>
          )}
          <span style={{ marginLeft: "auto", color: c.blue }}>{open ? "▴" : "▾"}</span>
        </span>
      </button>
      {open && (
        <div style={{ padding: "0 0 12px", display: "flex", flexDirection: "column", gap: 8 }}>
          {error ? (
            <p style={{ ...dim, color: c.orange }}>{error}</p>
          ) : !s ? (
            <Skeleton height={40} />
          ) : (
            <>
              <span style={{ ...num, fontSize: 12, color: c.dim, display: "flex", flexWrap: "wrap", gap: "2px 10px" }}>
                <span>пробій {time(s.at)} ({s.ageBars} свічок до рішення)</span>
                <span>пробитий максимум {fmtPrice(s.prevHigh)}</span>
                <span>новий {fmtPrice(s.peak)}</span>
                <span>висота {s.rangeAtr.toFixed(2)} ATR</span>
                <span>за рівнем {s.breakPct.toFixed(2)}%</span>
                <span>відкат до лімітки {s.gapPct.toFixed(2)}%</span>
                <span>тейк {s.targetR.toFixed(2)}R</span>
                {s.turnoverM !== null && <span>обіг ${s.turnoverM.toFixed(0)} млн</span>}
              </span>
              {t.result_r !== null && (
                <span style={{ ...num, fontSize: 12, color: c.dim }}>
                  результат {signed(t.result_r)}R до комісій, комісії {t.fee_r === null ? "—" : t.fee_r.toFixed(3)}R
                </span>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Перший віджет сторінки: угоди бота. Перемикач періоду стоїть тут, бо фільтрує саме цей список. */
function Trades({ d, period, onPeriod }: { d: Page; period: Period; onPeriod: (p: Period) => void }) {
  const [limit, setLimit] = useState(12);
  const g = d.summary.all;
  const sorted = [...d.trades].sort((a, b) => (b.filled_at ?? b.created_at).localeCompare(a.filled_at ?? a.created_at));
  return (
    <section style={card} className="rise">
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <h2 style={h2}>Угоди</h2>
        <span style={{ ...num, marginLeft: "auto", fontSize: 18, fontWeight: 800, color: g.closed ? tone(g.totalR) : c.dim }}>{g.closed ? `${signed(g.totalR)}R` : "—"}</span>
      </div>
      <Segmented options={PERIODS} value={period} onChange={onPeriod} size="sm" />
      {g.closed > 0 && (
        <span style={{ ...num, fontSize: 12, color: c.dim }}>
          {g.closed} закритих · у плюсі {pct(g.winRate)} · середнє {g.avgR === null ? "—" : `${signed(g.avgR, 3)}R`} · після комісій
        </span>
      )}
      {!sorted.length && <p style={dim}>За цей період жодна лімітка не налилась.</p>}
      {sorted.slice(0, limit).map((t) => (
        <TradeRow key={t.id} t={t} />
      ))}
      <More rest={sorted.length - limit} onMore={() => setLimit(limit + 20)} />
    </section>
  );
}

function Cycles({ cycles }: { cycles: Cycle[] }) {
  const [all, setAll] = useState(false);
  if (!cycles.length) return null;
  const shown = all ? cycles : cycles.slice(0, 8);
  return (
    <section style={card}>
      <h2 style={h2}>Цикли</h2>
      {shown.map((x) => (
        <div key={x.at} style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 0", borderBottom: `1px solid ${c.line}`, fontSize: 12, flexWrap: "wrap" }}>
          <span style={{ ...num, color: c.dim }}>{time(x.at)}</span>
          <span style={{ color: x.status === "ok" ? c.up : c.orange }}>{x.status === "ok" ? "✓" : "✕"}</span>
          <span style={{ color: c.dim }}>
            ліміток {x.placed} · позицій {x.open}
            {x.resolved.target ? ` · тейк ${x.resolved.target}` : ""}
            {x.resolved.stop ? ` · стоп ${x.resolved.stop}` : ""}
            {x.resolved.timeout ? ` · за часом ${x.resolved.timeout}` : ""}
            {x.resolved.cancelled ? ` · знято ${x.resolved.cancelled}` : ""}
          </span>
          {x.chosen.length > 0 && <span style={{ color: c.violet }}>{x.chosen.map(coin).join(", ")}</span>}
          {(x.error ?? x.note) && <span style={{ color: c.orange, width: "100%" }}>{x.error ?? x.note}</span>}
        </div>
      ))}
      {cycles.length > 8 && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          style={{ background: "none", border: 0, color: c.blue, font: "600 13px Inter, system-ui, sans-serif", textAlign: "left", padding: 0, minHeight: 32, cursor: "pointer" }}
        >
          {all ? "Сховати ▴" : `Усі ${cycles.length} ▾`}
        </button>
      )}
    </section>
  );
}

export function RetestView({ onBack }: { onBack: () => void }) {
  const [period, setPeriod] = useState<Period>("all");
  const [data, setData] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Page>(`/api/bots/rts?period=${period}`).then(
      (d) => {
        setData(d);
        setError(null);
      },
      (e) => setError(String(e)),
    );
  }, [period]);
  const curve = (data?.trades ?? [])
    .filter((t) => t.net_r !== null)
    .map((t) => ({ r: t.net_r!, at: t.resolved_at ?? t.created_at, symbol: t.symbol }))
    .sort((a, b) => a.at.localeCompare(b.at));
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
          <Trades d={data} period={period} onPeriod={setPeriod} />
          <Now d={data} />
          <SummaryCard d={data} />
          <EquityCurve trades={curve} title="Крива результату бота" />
          <Setups d={data} />
          <Breakdown d={data} />
          <Backtest id="rts" mode="retest" />
          <Cycles cycles={data.cycles} />
          <Rules d={data} />
          <p style={{ ...dim, fontSize: 11 }}>
            Паперова торгівля: ордери на біржу не йдуть, торгових ключів немає. Виконання рахує код за свічками 15m Bybit: лімітка виконується, лише коли ціна її
            пройшла, у свічці входу тейк не зараховується. R — після комісій (вхід і тейк maker, стоп і закриття за часом taker).
          </p>
        </>
      )}
    </>
  );
}
