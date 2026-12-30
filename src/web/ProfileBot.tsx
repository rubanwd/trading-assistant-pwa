import { useEffect, useState } from "react";
import type { BotInfo, ProfileConfig } from "../shared/bots";
import { positionSize } from "../shared/risk";
import { Backtest, BotBottom, BotHead, type Group, GroupLine, More, OUTCOME, type Outcome, type Period, PERIODS, SIDE, type Side } from "./botParts";
import { fmtPrice, useLivePrice } from "./live";
import { EquityCurve } from "./Stats";
import { api, c, card, coin, day, dim, h2, label, num, p, pct, secondary, signed, time, tone } from "./ui";
import { LiveDot, Meter, Pill, PriceChart, Ring, Segmented, Skeleton, Stat, useCandles } from "./viz";

/**
 * Сторінка бота Volume Profile. Поверх звичайних карток бота показує сам профіль обсягу: смуги за ціною,
 * POC і межі зони вартості, і де в ньому стоять ордери.
 */

type Bias = "bull" | "bear" | "neutral";
type Status = "pending" | "cancelled" | "open" | "target" | "stop" | "timeout";
type Zone = "above" | "inside" | "below";

/** Рівні профілю з bot_orders.body (сам масив смуг лежить окремо, у body.bins). */
interface Levels {
  low: number;
  high: number;
  step: number;
  pocIndex: number;
  poc: number;
  vah: number;
  val: number;
  valueShare: number;
}

interface Features {
  symbol: string;
  price: number;
  atr: number;
  atrPct: number;
  ema20: number;
  rsi: number | null;
  zone: Zone;
  vaWidthAtr: number;
  balance: number;
  edgeAtr: number;
  pocAtr: number;
  trend4h: "up" | "down" | "range" | null;
  profile: Levels;
}

interface Body {
  features: Features;
  /** Висоти смуг профілю, частка від найбільшої, від нижньої смуги. */
  bins: number[];
  offsetAtr: number;
  targetR: number;
  market: { mood: string; btcTrend: string | null; breadth: number | null };
  cfg: Pick<ProfileConfig, "entryMode" | "profileHours" | "bins" | "valueAreaPct">;
}

interface Order {
  id: number;
  created_at: string;
  symbol: string;
  side: Side;
  bias: Bias;
  rank: number;
  price: number;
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

interface Ranked {
  symbol: string;
  price: number;
  atrPct: number;
  zone: Zone;
  balance: number;
  edgeAtr: number;
  pocAtr: number;
  vaWidthAtr: number;
  poc: number;
  vah: number;
  val: number;
}

interface Cycle {
  at: string;
  status: string;
  error: string | null;
  bias: Bias | null;
  chosen: string[];
  placed: number;
  resolved: Record<"filled" | "target" | "stop" | "timeout" | "cancelled", number>;
  open: number;
  note: string | null;
}

interface Page {
  bot: BotInfo;
  enabled: boolean;
  config: ProfileConfig;
  riskPct: number;
  depositUsd: number | null;
  from: string | null;
  last: {
    at: string;
    status: string;
    error: string | null;
    detail: {
      bias: Bias | null;
      market: { mood: string; btcTrend: string | null; breadth: number | null } | null;
      universe: { source: string; at: string | null; size: number; error: string | null };
      ranked: Ranked[];
      chosen: string[];
      placed: number;
      skipped: { symbol: string; side: Side; reason: string }[];
      note: string | null;
      errors: string[];
    };
  } | null;
  cycles: Cycle[];
  active: ActiveOrder[];
  summary: { all: Group; bySide: Record<Side, Group>; byBias: Record<Bias, Group>; bySymbol: ({ symbol: string } & Group)[] };
  trades: Trade[];
}

const BIAS: Record<Bias, { text: string; icon: string; color: string }> = {
  bull: { text: "бичачий", icon: "▲", color: c.up },
  bear: { text: "ведмежий", icon: "▼", color: c.down },
  neutral: { text: "без напрямку", icon: "•", color: c.dim },
};
const STATUS: Record<Status, { text: string; color: string }> = {
  pending: { text: "ордер чекає", color: c.blue },
  cancelled: { text: "знятий", color: c.faint },
  open: { text: "позиція", color: c.blue },
  target: { text: "тейк ✓", color: c.up },
  stop: { text: "стоп", color: c.down },
  timeout: { text: "за часом", color: c.dim },
};
const ZONE: Record<Zone, string> = { above: "вище зони", inside: "у зоні", below: "нижче зони" };
const TREND = { up: "▲ вгору", down: "▼ вниз", range: "боковик" } as const;

const distPct = (from: number, to: number) => ((to - from) / from) * 100;
/** Слова для ордерів: у режимі fade це лімітки, у break — стоп-ордери. */
const words = (mode: ProfileConfig["entryMode"]) =>
  mode === "fade"
    ? { one: "лімітка", many: "лімітки", gen: "ліміток", Many: "Лімітки" }
    : { one: "стоп-ордер", many: "стоп-ордери", gen: "стоп-ордерів", Many: "Стоп-ордери" };

const rule = (cfg: ProfileConfig) =>
  cfg.entryMode === "fade"
    ? `Лімітка в лонг стоїть на нижній межі зони вартості (VAL), у шорт — на верхній (VAH); тейк обох — POC, найбільш «наторгований» рівень. Ставка на те, що в балансі ціна вертається до центру.`
    : `Стоп-ордер у лонг стоїть над верхньою межею зони вартості (VAH), у шорт — під нижньою (VAL); тейк — ${cfg.targetR}R. Ставка на те, що за межею зони ціна проходить швидко: там мало торгували.`;

// ── Профіль обсягу ──────────────────────────────────────────────────────────

/**
 * Сам профіль: смуги від верхньої ціни до нижньої, довжина смуги — її обсяг. Зона вартості підсвічена,
 * POC виділений, збоку — де стоять вхід, тейк і стоп.
 */
function ProfileChart({ body, marks }: { body: Body; marks: { price: number; color: string; text: string }[] }) {
  const { bins, features } = body;
  const lv = features.profile;
  const count = bins.length;
  if (!count) return null;
  const rows = [...bins.entries()].reverse();
  const priceOf = (i: number) => lv.low + (i + 0.5) * lv.step;
  const inVa = (i: number) => priceOf(i) >= lv.val && priceOf(i) <= lv.vah;
  const rowFor = (price: number) => Math.min(count - 1, Math.max(0, Math.floor((price - lv.low) / lv.step)));
  const byRow = new Map<number, typeof marks>();
  for (const m of marks) byRow.set(rowFor(m.price), [...(byRow.get(rowFor(m.price)) ?? []), m]);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
      {rows.map(([i, v]) => {
        const here = byRow.get(i) ?? [];
        const poc = i === lv.pocIndex;
        return (
          <div key={i} style={{ display: "flex", alignItems: "center", gap: 6, height: 4 }}>
            <span style={{ ...num, width: 62, fontSize: 9, color: poc ? c.violet : c.faint, textAlign: "right", lineHeight: "4px" }}>
              {poc || i === rowFor(lv.vah) || i === rowFor(lv.val) ? fmtPrice(priceOf(i)) : ""}
            </span>
            <span
              style={{
                width: `${Math.max(1, v * 100)}%`,
                height: 4,
                borderRadius: 2,
                background: poc ? c.violet : inVa(i) ? `${c.blue}CC` : `${c.faint}99`,
              }}
            />
            {here.length > 0 && (
              <span style={{ fontSize: 9, whiteSpace: "nowrap", lineHeight: "4px", display: "flex", gap: 4 }}>
                {here.map((m) => (
                  <span key={m.text} style={{ color: m.color, fontWeight: 700 }}>
                    {m.text}
                  </span>
                ))}
              </span>
            )}
          </div>
        );
      })}
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", fontSize: 11, color: c.dim, paddingTop: 6 }}>
        <span style={{ color: c.violet }}>■ POC {fmtPrice(lv.poc)}</span>
        <span style={{ color: c.blue }}>
          ■ зона вартості {body.cfg.valueAreaPct}% · {fmtPrice(lv.val)} — {fmtPrice(lv.vah)}
        </span>
        <span>профіль за {body.cfg.profileHours} год · {body.cfg.bins} смуг</span>
      </div>
    </div>
  );
}

/** Шапка: назва й стан останньої години. Правила й перемикачі — унизу сторінки (`Rules`). */
function Header({ d }: { d: Page }) {
  const last = d.last;
  const bias = last?.detail.bias ?? null;
  const stale = last ? Date.now() - Date.parse(last.at) > 2 * 3_600_000 : false;
  return (
    <BotHead
      name={d.bot.name}
      badge={
        <>
          <Pill color={d.config.entryMode === "fade" ? c.blue : c.orange}>{d.config.entryMode === "fade" ? "оберт до POC" : "вихід із зони"}</Pill>
          {bias && (
            <Pill color={BIAS[bias].color}>
              {BIAS[bias].icon} ринок {BIAS[bias].text}
            </Pill>
          )}
        </>
      }
    >
      {last ? (
        <span style={{ fontSize: 12, color: stale ? c.orange : c.dim }}>
          Остання година: {day(last.at)}, {time(last.at)}
          {d.enabled ? "" : " · бот вимкнено"}
          {stale ? " · цикл, схоже, не запускався" : ""}
          {last.detail.note ? ` · ${last.detail.note}` : ""}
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
  const w = words(cfg.entryMode);
  return (
    <BotBottom id={d.bot.id} enabled={d.enabled} brief={d.bot.summary}>
      <p style={{ ...dim, fontSize: 12 }}>
        Щогодини {cfg.pickN} з {cfg.topN} монет · профіль за {cfg.profileHours} год ({cfg.bins} смуг, зона {cfg.valueAreaPct}%) · стоп {cfg.stopAtr} ATR 1h · {w.one} не далі{" "}
        {cfg.maxEdgeAtr} ATR від ціни · {cfg.entryMode === "fade" ? `тейк POC, не менше ${cfg.minTargetR}R` : `тейк ${cfg.targetR}R`} · до {cfg.maxHoldHours} год · до{" "}
        {cfg.maxPositions} позицій · ризик {d.riskPct}% на угоду
        {cfg.balanceMax > 0 ? ` · зона не ширша за ${Math.round(cfg.balanceMax * 100)}% діапазону` : ""}
        {cfg.trendOnly ? " · лише в бік руху" : ""}
        {cfg.skipNeutral ? " · без ринку без напрямку" : ""}
      </p>
      <p style={{ ...p, fontSize: 13 }}>{rule(cfg)}</p>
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
        <span style={{ fontSize: 11, color: c.dim }}>
          {o.body.cfg.entryMode === "fade" ? (o.side === "long" ? "на VAL" : "на VAH") : o.side === "long" ? "за VAH" : "за VAL"} · тейк {o.body.targetR}R
        </span>
        {pnl !== null && <span style={{ ...num, marginLeft: "auto", fontWeight: 700, color: tone(pnl) }}>{signed(pnl)}R</span>}
      </div>
      <span style={{ ...num, fontSize: 12, color: c.dim, display: "flex", flexWrap: "wrap", gap: "2px 10px" }}>
        <span>
          вхід <span style={{ color: c.blue }}>{fmtPrice(o.entry)}</span> ({signed(distPct(o.price, o.entry))}%)
        </span>
        <span>
          тейк <span style={{ color: c.up }}>{fmtPrice(o.target)}</span>
        </span>
        <span>
          стоп <span style={{ color: c.down }}>{fmtPrice(o.stop)}</span> ({Math.abs(distPct(o.entry, o.stop)).toFixed(2)}%)
        </span>
        {size && <span>розмір ${Math.round(size.notionalUsd).toLocaleString("uk-UA")}</span>}
      </span>
    </div>
  );
}

/** Зараз: робочі ордери, профіль обсягу монети й графік ціни з рівнями профілю. */
function Now({ d }: { d: Page }) {
  const symbols = [...new Set(d.active.map((o) => o.symbol))];
  const [sel, setSel] = useState<string | null>(symbols[0] ?? null);
  const symbol = sel && symbols.includes(sel) ? sel : (symbols[0] ?? null);
  const live = useLivePrice(symbol);
  const { candles } = useCandles(symbol, "1h", 72);
  const w = words(d.config.entryMode);
  if (!symbols.length) {
    return (
      <section style={card}>
        <h2 style={h2}>Зараз</h2>
        <p style={dim}>Робочих {w.gen} і відкритих позицій немає.</p>
      </section>
    );
  }
  const orders = d.active.filter((o) => o.symbol === symbol);
  const newest = orders.reduce((a, o) => (o.created_at > a.created_at ? o : a), orders[0]!);
  const lv = newest.body.features.profile;
  const levels = [
    { price: lv.poc, color: c.violet, label: `POC ${fmtPrice(lv.poc)}` },
    { price: lv.vah, color: `${c.blue}`, label: `VAH ${fmtPrice(lv.vah)}` },
    { price: lv.val, color: `${c.blue}`, label: `VAL ${fmtPrice(lv.val)}` },
    ...orders.flatMap((o) => {
      const s = o.side === "long" ? "Л" : "Ш";
      return [
        { price: o.entry, color: c.ink, label: `${s} вхід` },
        { price: o.stop, color: c.down, label: `${s} стоп` },
      ];
    }),
  ];
  const marks = orders.flatMap((o) => {
    const s = o.side === "long" ? "▲" : "▼";
    return [
      { price: o.entry, color: c.ink, text: `${s} вхід` },
      { price: o.target, color: c.up, text: `${s} тейк` },
      { price: o.stop, color: c.down, text: `${s} стоп` },
    ];
  });
  const f = newest.body.features;
  return (
    <section style={{ ...card, gap: 12 }} className="rise">
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <h2 style={h2}>Зараз</h2>
        <span style={{ fontSize: 12, color: c.dim, marginLeft: "auto" }}>
          {w.gen} {d.active.filter((o) => o.status === "pending").length} · позицій {d.active.filter((o) => o.status === "open").length}
        </span>
      </div>
      {symbols.length > 1 && <Segmented options={symbols.map((s) => [s, coin(s)] as [string, string])} value={symbol!} onChange={setSel} size="sm" />}
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <span style={{ fontSize: 22, fontWeight: 800 }}>{coin(symbol!)}</span>
        <Pill color={f.zone === "inside" ? c.blue : c.orange}>{ZONE[f.zone]}</Pill>
        <span style={{ ...num, marginLeft: "auto", fontSize: 16, fontWeight: 600 }}>{fmtPrice(live ?? f.price)}</span>
        {live !== null && <LiveDot />}
      </div>
      <ProfileChart body={newest.body} marks={[...marks, { price: live ?? f.price, color: c.blue, text: "● ціна" }]} />
      {candles?.length ? <PriceChart candles={candles} live={live} height={170} levels={levels} /> : <Skeleton height={190} />}
      <div>
        {orders.map((o) => (
          <OrderLine key={o.id} o={o} live={live} sizing={d} />
        ))}
      </div>
      <p style={{ ...dim, fontSize: 11 }}>
        {w.Many} знімаються й ставляться заново щогодини за свіжим профілем. Виконання паперове:{" "}
        {d.config.entryMode === "fade" ? "вхід, коли ціна пройшла лімітку" : "вхід, коли ціна торкнулась стоп-ордера"}, тейк і стоп — за свічками 15m.
      </p>
    </section>
  );
}

/** Монети години в порядку вибору: де ціна відносно зони вартості й наскільки ринок у балансі. */
function Ranking({ d }: { d: Page }) {
  const [all, setAll] = useState(false);
  const last = d.last;
  if (!last?.detail.ranked.length) return null;
  const ranked = last.detail.ranked;
  const chosen = new Set(last.detail.chosen);
  const shown = all ? ranked : ranked.slice(0, 8);
  const u = last.detail.universe;
  const maxEdge = Math.max(d.config.maxEdgeAtr, ...ranked.map((r) => r.edgeAtr));
  return (
    <section style={card}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <h2 style={h2}>Профілі монет</h2>
        <span style={{ fontSize: 12, color: c.dim, marginLeft: "auto" }}>{time(last.at)}</span>
      </div>
      <p style={{ ...dim, fontSize: 12 }}>
        Бот бере {d.config.pickN} монети, у яких ціна найближче до краю зони вартості: саме там ордер має шанс виконатись за годину. Смуга — відстань до краю в ATR 1h
        (коротша краще).
      </p>
      {shown.map((r, i) => (
        <div key={r.symbol} style={{ display: "flex", flexDirection: "column", gap: 4, padding: "6px 0", borderBottom: `1px solid ${c.line}` }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            <span style={{ ...num, width: 20, color: c.faint }}>{i + 1}</span>
            <span style={{ fontWeight: 700, width: 52 }}>{coin(r.symbol)}</span>
            <Meter value={maxEdge > 0 ? Math.min(1, r.edgeAtr / maxEdge) : 0} color={chosen.has(r.symbol) ? c.violet : c.blue} />
            <span style={{ ...num, width: 44, textAlign: "right", fontWeight: 600 }}>{r.edgeAtr.toFixed(2)}</span>
          </div>
          <span style={{ ...num, fontSize: 11, color: c.dim, paddingLeft: 28, display: "flex", flexWrap: "wrap", gap: "0 10px" }}>
            <span>{ZONE[r.zone]}</span>
            <span>
              POC {fmtPrice(r.poc)} ({signed(r.pocAtr)} ATR)
            </span>
            <span>
              зона {fmtPrice(r.val)} — {fmtPrice(r.vah)}
            </span>
            <span>баланс {Math.round(r.balance * 100)}%</span>
            <span>ATR {r.atrPct.toFixed(2)}%</span>
            {chosen.has(r.symbol) && <span style={{ color: c.violet, fontWeight: 600 }}>у роботі</span>}
          </span>
        </div>
      ))}
      {ranked.length > 8 && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          style={{ background: "none", border: 0, color: c.blue, font: "600 13px Inter, system-ui, sans-serif", textAlign: "left", padding: 0, minHeight: 32, cursor: "pointer" }}
        >
          {all ? "Сховати ▴" : `Усі ${ranked.length} монет ▾`}
        </button>
      )}
      <p style={{ ...dim, fontSize: 11 }}>
        «Баланс» — яку частку діапазону профілю займає зона вартості: менше означає, що обсяг зібрався у вузькому піку.
        {d.config.balanceMax > 0 ? ` Монети з балансом понад ${Math.round(d.config.balanceMax * 100)}% бот пропускає.` : ""} Список:{" "}
        {u.source === "coingecko" ? "топ за капіталізацією CoinGecko" : "стартовий топ-20"} з контрактом на Bybit, {u.size} монет з профілем
        {u.error ? ` · оновити список не вдалося: ${u.error}` : ""}.
      </p>
    </section>
  );
}

function SummaryCard({ d }: { d: Page }) {
  const g = d.summary.all;
  const w = words(d.config.entryMode);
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
        <Stat label="За часом" value={String(g.timeout)} />
        <Stat label="Середнє" value={g.avgR === null ? "—" : `${signed(g.avgR, 3)}R`} color={g.avgR === null ? undefined : tone(g.avgR)} sub="на угоду" />
        <Stat label="Відкрито" value={String(g.open)} color={c.blue} />
        <Stat label="Виконалось" value={pct(g.fillRate)} sub={`${g.filled} з ${g.filled + g.cancelled} ${w.gen}`} />
      </div>
      <p style={{ ...dim, fontSize: 11 }}>
        У плюсі — тейк або закриття за часом у плюсі після комісій. Зняті без виконання ордери зберігаються 30 днів, тож частка виконаних — за останній місяць.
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
      <span style={{ ...label, marginTop: 4 }}>Ринок у момент постановки</span>
      <GroupLine name="▲ Бичачий" g={s.byBias.bull} />
      <GroupLine name="▼ Ведмежий" g={s.byBias.bear} />
      <GroupLine name="• Без напрямку" g={s.byBias.neutral} />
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
    if (!detail && !open) api<OrderFull>(`/api/bots/vp/orders/${t.id}`).then(setDetail, (e) => setError(String(e)));
  };
  const side = SIDE[t.side];
  const o = OUTCOME[t.outcome];
  const f = detail?.body.features;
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
          ) : !detail || !f ? (
            <Skeleton height={60} />
          ) : (
            <>
              <p style={{ ...num, ...dim, fontSize: 12 }}>
                Ринок {BIAS[t.bias].text} · №{t.rank} за близькістю краю · поставлено {day(detail.created_at)} о {time(detail.created_at)} за ціни {fmtPrice(detail.price)} · {ZONE[f.zone]} · POC {fmtPrice(f.profile.poc)} · зона{" "}
                {fmtPrice(f.profile.val)} — {fmtPrice(f.profile.vah)} (баланс {Math.round(f.balance * 100)}%) · край за {detail.body.offsetAtr} ATR від ціни · тейк{" "}
                {detail.body.targetR}R · ATR 1h {fmtPrice(f.atr)} ({f.atrPct.toFixed(2)}%)
                {f.rsi !== null ? ` · RSI 1h ${Math.round(f.rsi)}` : ""}
                {f.trend4h ? ` · тренд 4h ${TREND[f.trend4h]}` : ""}
                {detail.result_r !== null ? ` · ${signed(detail.result_r)}R до комісій, комісії ${(detail.fee_r ?? 0).toFixed(3)}R` : ""}
              </p>
              <ProfileChart
                body={detail.body}
                marks={[
                  { price: detail.entry, color: c.ink, text: "вхід" },
                  { price: detail.target, color: c.up, text: "тейк" },
                  { price: detail.stop, color: c.down, text: "стоп" },
                  ...(detail.exit_price !== null ? [{ price: detail.exit_price, color: c.violet, text: "вихід" }] : []),
                ]}
              />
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
  const trades = d.trades;
  const g = d.summary.all;
  const days: { day: string; rows: Trade[] }[] = [];
  for (const t of trades.slice(0, limit)) {
    const dd = day(t.filled_at ?? t.created_at);
    const last = days[days.length - 1];
    if (last?.day === dd) last.rows.push(t);
    else days.push({ day: dd, rows: [t] });
  }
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
      {!trades.length && <p style={dim}>За цей період жоден ордер не виконався.</p>}
      {days.map((x) => (
        <div key={x.day} style={{ display: "flex", flexDirection: "column" }}>
          <span style={{ ...label, paddingTop: 8 }}>{x.day}</span>
          {x.rows.map((t) => (
            <TradeRow key={t.id} t={t} />
          ))}
        </div>
      ))}
      <More rest={trades.length - limit} onMore={() => setLimit(limit + 40)} />
    </section>
  );
}

function Cycles({ cycles, gen }: { cycles: Cycle[]; gen: string }) {
  const [open, setOpen] = useState(false);
  if (!cycles.length) return null;
  return (
    <section style={card}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        style={{ background: "none", border: 0, color: c.ink, font: "inherit", textAlign: "left", padding: 0, display: "flex", alignItems: "baseline", gap: 8, cursor: "pointer" }}
      >
        <h2 style={h2}>Журнал годин</h2>
        <span style={{ fontSize: 12, color: c.blue, marginLeft: "auto" }}>{open ? "сховати ▴" : `${cycles.length} останніх ▾`}</span>
      </button>
      {open &&
        cycles.map((x) => {
          const r = x.resolved;
          return (
            <div key={x.at} style={{ display: "flex", flexDirection: "column", gap: 2, padding: "6px 0", borderTop: `1px solid ${c.line}`, fontSize: 12 }}>
              <span style={{ display: "flex", gap: 8 }}>
                <span style={{ ...num, color: c.dim }}>
                  {day(x.at)} {time(x.at)}
                </span>
                <span style={{ fontWeight: 600 }}>{x.chosen.map(coin).join(", ") || "—"}</span>
                {x.bias && <span style={{ color: BIAS[x.bias].color, marginLeft: "auto" }}>{BIAS[x.bias].text}</span>}
              </span>
              <span style={{ ...num, color: c.dim }}>
                {gen} {x.placed} · виконалось {r.filled} · тейк {r.target} · стоп {r.stop} · за часом {r.timeout} · знято {r.cancelled} · позицій {x.open}
              </span>
              {(x.note || x.error) && <span style={{ color: c.orange }}>{x.note ?? x.error}</span>}
            </div>
          );
        })}
    </section>
  );
}

/** Сторінка бота Volume Profile: профіль обсягу зараз, як торгував, бектест і кожна угода. */
export function ProfileView({ onBack }: { onBack: () => void }) {
  const [period, setPeriod] = useState<Period>("all");
  const [data, setData] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Page>(`/api/bots/vp?period=${period}`).then(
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
          <Ranking d={data} />
          <Breakdown d={data} />
          <Backtest id="vp" mode="profile" />
          <Cycles cycles={data.cycles} gen={words(data.config.entryMode).gen} />
          <Rules d={data} />
          <p style={{ ...dim, fontSize: 11 }}>
            Паперова торгівля: ордери на біржу не йдуть, торгових ключів немає. Профіль обсягу рахує код зі свічок 1h Bybit: обсяг кожної свічки розкладається по смугах,
            які накриває її діапазон (тікових даних немає). Виконання — за свічками 15m; R після комісій.
          </p>
        </>
      )}
    </>
  );
}
