import { useEffect, useState, type ReactNode } from "react";
import { AI_BOT, BOT_IDS, botResultPct, isBotSort, isChannelBot, isCounterBot, sortBots, type BotId, type BotInfo, type BotMode, type BotRankInput, type BotSort, type CounterBotId, type TubeConfig } from "../shared/bots";
import { AI_EXTRA_IDS, aiBotInfo, isAiBot, isAiExtra, type AiBotId } from "../shared/aiBots";
import { AiBotView } from "./AiBot";
import { EXCHANGE_NAME, STATUS_NAME, type LiveExchange, type LiveStatus } from "../shared/live";
import { positionSize } from "../shared/risk";
import { Backtest, BotBottom, BotHead, type Group, GroupLine, More, OUTCOME, type Outcome, type Period, PERIODS, SIDE, type Side, WORD } from "./botParts";
import { CarryView } from "./CarryBot";
import { CounterView } from "./CounterBot";
import { EventView } from "./EventBot";
import { SpikeView } from "./SpikeBot";
import { ChannelView } from "./ChannelBot";
import { ProfileView } from "./ProfileBot";
import { RetestView } from "./RetestBot";
import { TrendView } from "./TrendBot";
import { fmtPrice, useLivePrice } from "./live";
import { type PickGroup } from "./Pick";
import { EquityCurve } from "./Stats";
import { Today } from "./Today";
import { api, c, card, coin, day, dim, goLive, h2, label, num, p, pct, resultCard, secondary, signed, STRATEGY, time, tone, useDesk } from "./ui";
import { LiveDot, Meter, Pill, PriceChart, Ring, Segmented, Skeleton, Stat, useCandles } from "./viz";

type Bias = "bull" | "bear" | "neutral";
type Status = "pending" | "cancelled" | "open" | "target" | "stop" | "timeout";

interface Features { symbol: string; price: number; atr: number; atrPct: number; ema20: number; rsi: number | null; volRatio: number | null; change24hPct: number | null; trend4h: "up" | "down" | "range" | null; score: number }
interface Order {
  id: number;
  created_at: string;
  symbol: string;
  side: Side;
  bias: Bias;
  near: 0 | 1 | null;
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
  expires_at?: string;
  max_hold_hours?: number;
}
interface Trade extends Order { outcome: Outcome; net_r: number | null }
interface OrderFull extends Trade { body: { features: Features; offsetAtr: number; market: { mood: string; btcTrend: string | null; breadth: number | null } } }
interface Ranked { symbol: string; price: number; atrPct: number; volRatio: number | null; score: number; trend4h: Features["trend4h"]; change24hPct: number | null; ema20?: number }
interface Cycle { at: string; status: string; error: string | null; bias: Bias | null; chosen: string[]; placed: number; resolved: Record<"filled" | "target" | "stop" | "timeout" | "cancelled", number>; open: number; note: string | null }
interface LastCycle {
  at: string;
  status: string;
  error: string | null;
  detail: { bias: Bias | null; market: { mood: string; btcTrend: string | null; breadth: number | null } | null; universe: { source: string; at: string | null; size: number; error: string | null }; ranked: Ranked[]; chosen: string[]; placed: number; skipped: { symbol: string; side: Side; reason: "position" | "slots" }[]; note: string | null; errors: string[] };
}
interface BotPage {
  bot: BotInfo;
  enabled: boolean;
  config: TubeConfig;
  riskPct: number;
  depositUsd: number | null;
  from: string | null;
  last: LastCycle | null;
  cycles: Cycle[];
  active: Order[];
  summary: { all: Group; bySide: Record<Side, Group>; byBias: Record<Bias, Group>; byDistance: Record<"near" | "far" | "neutral", Group>; bySymbol: ({ symbol: string } & Group)[] };
  trades: Trade[];
}
interface BotListItem extends BotInfo {
  enabled: boolean;
  /** Для ботів у R; у Funding Carry замість нього carry. */
  stats30?: Group;
  carry?: { days: number; netPct: number; aprPct: number | null; busyDays: number; open: string[] };
  counter?: {
    days: number;
    netPct: number;
    aprPct: number | null;
    trades: number;
    busyDays: number;
    open: { symbol: string; side: Side; adds: number; share: number; roiPct: number | null } | null;
  };
  trend?: { days: number; netPct: number; aprPct: number | null; exposure: number; weight: number; open: string[] };
  /** Event Driven: облік у R, але з лічильником подій — угод у нього мало, а подій багато. */
  event?: { days: number; netR: number; avgR: number | null; trades: number; events: number; traded: number; perDay: number | null; open: { symbol: string; side: Side }[] };
  /** Volume Spike: те саме, але лічильник стрибків замість подій. */
  spike?: { days: number; netR: number; avgR: number | null; trades: number; spikes: number; traded: number; perDay: number | null; open: { symbol: string; side: Side }[] };
  lastCycle: { at: string; bias: Bias | null; chosen: string[]; placed: number; open: number; note: string | null } | null;
  /** Стан реальної торгівлі; null — бот у ній не бере участі. `master` — головний вимикач. */
  live?: { status: LiveStatus; exchange: LiveExchange; leverage: number; master: boolean } | null;
}

const BIAS: Record<Bias, { text: string; icon: string; color: string }> = {
  bull: { text: "бичачий", icon: "▲", color: c.up },
  bear: { text: "ведмежий", icon: "▼", color: c.down },
  neutral: { text: "без напрямку", icon: "•", color: c.dim },
};
const STATUS: Record<Status, { text: string; color: string }> = {
  pending: { text: "ордер чекає", color: c.blue },
  cancelled: { text: "знята", color: c.faint },
  open: { text: "позиція", color: c.blue },
  target: { text: "тейк ✓", color: c.up },
  stop: { text: "стоп", color: c.down },
  timeout: { text: "за часом", color: c.dim },
};
const TREND = { up: "▲ вгору", down: "▼ вниз", range: "боковик" } as const;

const distPct = (from: number, to: number) => ((to - from) / from) * 100;
const times = (ratio: number) => (ratio === 2 ? "удвічі" : `у ${ratio} раза`);

/** Який ордер зараз ближче до ціни і чому. */
function biasRule(bias: Bias | null, cfg: TubeConfig, mode: BotMode): string {
  if (bias === null) return "Напрямок ринку ще не визначено.";
  if (bias === "neutral" && cfg.skipNeutral) return `Ринок без напрямку: нові ${WORD[mode].many} не ставляться.`;
  const filter = cfg.trendOnly ? ` Ставиться лише ${WORD[mode].one} у бік руху монети (ціна відносно EMA20 1h).` : "";
  if (bias === "neutral" || cfg.biasSide === "off" || cfg.biasRatio === 1) return `Обидва ордери на однаковій відстані від ціни.${filter}`;
  const near: Side = (bias === "bull") === (cfg.biasSide === "counter") ? "short" : "long";
  const far: Side = near === "long" ? "short" : "long";
  return `${SIDE[near].text} ${times(cfg.biasRatio)} ближче до ціни, ніж ${SIDE[far].text.toLowerCase()}.${filter}`;
}

// ── Асистент (AI Analyst) ───────────────────────────────────

const MOOD_TEXT: Record<string, { text: string; icon: string; color: string }> = {
  risk_on: { text: "ризик-он", icon: "▲", color: c.up },
  risk_off: { text: "ризик-оф", icon: "▼", color: c.down },
  mixed: { text: "змішаний", icon: "◆", color: c.yellow },
};

interface AiStatus {
  lastRun: { kind: string; started_at: string; detail: unknown } | null;
  /** Чи увімкнений сам режим (крипто завжди, акції — `stocks_enabled`). Це не вимикач бота. */
  enabled: boolean;
  /** Вимикач кожного бота родини: `pick_enabled` і `<префікс>_enabled` трьох інших. */
  ai?: Record<AiBotId, boolean>;
}

/** Підсумок ідей скану для картки: той самий `summarize`, що й на екрані «Історія ідей». */
interface AiPicks {
  summary: { all: PickGroup; calibration: { anchor: number } };
}

/** Числа картки асистента: підсумок його ідей і пульс системи. Завантажує список, щоб сортувати родину разом з рештою. */
interface AiData {
  picks: AiPicks | null;
  status: AiStatus | null;
}

/** Облік ідей у формі `BotRankInput`: ідеї рахуються в R, як у паперових ботів, тож сортування спільне. */
function aiRank(id: AiBotId, d: AiData | undefined): BotRankInput & { id: AiBotId } {
  const g = d?.picks?.summary.all ?? null;
  const closed = g ? g.wins + g.losses : 0;
  return {
    id,
    enabled: d?.status?.ai ? d.status.ai[id] : true,
    mode: "ai" as const,
    since: id === "ai" ? 1 : 35,
    stats30: { closed, totalR: g?.totalR ?? 0 },
  };
}

/**
 * Картка асистента в списку: його числа беруться не з `/api/bots` (там лише паперові боти),
 * а з обліку ідей скану (увесь час, вибір ШІ — те саме, що показує «Історія ідей») і пульсу системи режиму.
 * Сигнали в числа картки не йдуть: це інша сутність з іншим обліком, і два різні підсумки поруч лише плутали.
 */
function AiCard({ id = "ai", data, onOpen }: { id?: AiBotId; data?: AiData; onOpen: () => void }) {
  const desk = useDesk();
  const info = aiBotInfo(id);
  const [own, setOwn] = useState<AiData | null>(null);
  useEffect(() => {
    // Коли числа вже завантажив список (щоб сортувати за результатом), картка їх не перезапитує.
    if (data) return;
    Promise.all([
      api<AiPicks>(`/api/picks?period=all&verdict=pick&summary=1&bot=${id}`).catch(() => null),
      api<AiStatus>("/api/status").catch(() => null),
    ]).then(([picks, status]) => setOwn({ picks, status }));
  }, [desk, id, data]);
  const { picks, status } = data ?? own ?? { picks: null, status: null };
  const g = picks?.summary.all ?? null;
  const anchor = picks?.summary.calibration.anchor ?? 0;
  const closed = g ? g.wins + g.losses : 0;
  const run = status?.lastRun ?? null;
  const scan = run?.kind === "scan" && run.detail && !Array.isArray(run.detail) ? (run.detail as { market?: { mood?: string } }) : null;
  const mood = scan?.market?.mood ? MOOD_TEXT[scan.market.mood] : undefined;
  // Стан картки — власний вимикач бота (`/api/status` віддає їх для всієї родини), а не стан режиму.
  const off = status?.ai ? !status.ai[id] : false;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="press rise"
      style={{ ...resultCard(closed ? g!.totalR : null, !off), color: c.ink, font: "inherit", textAlign: "left", cursor: "pointer" }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 23, fontWeight: 800, letterSpacing: -0.3 }}>{info.name}</span>
        <Pill color={off ? c.faint : c.up} style={{ marginLeft: "auto" }}>
          {off ? "вимкнено" : "працює"}
        </Pill>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <Pill color={STRATEGY.ai.color} solid style={{ fontSize: 11, letterSpacing: 0.2, textTransform: "uppercase" }}>
          {STRATEGY.ai.text}
        </Pill>
        <Pill color={c.blue} style={{ fontSize: 11 }}>
          рішення за тобою
        </Pill>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10 }}>
        <Stat label="Ідей зараз" value={g ? String(g.open) : "—"} sub={g ? `усього ${g.ideas}` : undefined} />
        <Stat
          label="Дійшли до цілі"
          value={g ? pct(g.targetRate) : "—"}
          color={g?.targetRate == null ? undefined : g.targetRate >= anchor ? c.up : c.orange}
          sub={closed ? `${g!.target} з ${closed}` : undefined}
        />
        <Stat
          label="Результат"
          value={closed ? `${signed(g!.totalR)}R` : "—"}
          color={closed ? tone(g!.totalR) : undefined}
          sub="усі ідеї, після комісій"
        />
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        {mood && (
          <Pill color={mood.color}>
            {mood.icon} ринок {mood.text}
          </Pill>
        )}
        {run && <span style={{ fontSize: 12, color: c.dim }}>останній крок {time(run.started_at)}</span>}
      </div>
      <span style={{ fontSize: 13, fontWeight: 600, color: c.blue }}>Відкрити →</span>
    </button>
  );
}

/**
 * Родина AI-ботів у режимі акцій, де паперових ботів немає: сталий порядок і власне завантаження чисел.
 * У крипто вони йдуть у спільному списку разом з усіма, за вибраним порядком.
 */
/** Ідентифікатори родини асистента: AI Analyst плюс три варіації. Потрібні лічильнику фільтра. */
const AI_IDS: AiBotId[] = [AI_BOT.id, ...AI_EXTRA_IDS];

function AiFamily({ onOpen }: { onOpen: (id: string) => void }) {
  return (
    <>
      <AiCard onOpen={() => onOpen(AI_BOT.id)} />
      {AI_EXTRA_IDS.map((id) => (
        <AiCard key={id} id={id} onOpen={() => onOpen(id)} />
      ))}
    </>
  );
}

/** Сторінка асистента: той самий огляд ринку, що був головним екраном, плюс шапка бота. */
function AiView({ enabled, onBack, onOpenPicks }: { enabled: boolean | null; onBack: () => void; onOpenPicks: () => void }) {
  return (
    <>
      <button type="button" style={{ ...secondary, alignSelf: "flex-start" }} onClick={onBack}>
        ← Усі боти
      </button>
      <BotHead name={AI_BOT.name} badge={<Pill color={c.blue}>рішення за тобою</Pill>} />
      <Today onOpenPicks={onOpenPicks} />
      {enabled !== null && (
        <BotBottom id={AI_BOT.id} enabled={enabled} brief={AI_BOT.summary} live={false}>
          <p style={{ ...dim, fontSize: 13 }}>Єдиний бот, який нічого не «виставляє» навіть на папері, і єдиний, що працює й у крипто, й в акціях.</p>
        </BotBottom>
      )}
    </>
  );
}

// ── Список ботів ────────────────────────────────────────────────────────────

/**
 * Спільна рамка картки бота: велика назва, кольоровий ярлик типу стратегії, стан, три числа
 * й рядок про останній крок. Опису стратегії в картці немає навмисно — він робив список
 * нечитабельно довгим і живе на сторінці бота. Фон картки задає результат (`resultCard`):
 * зелений відтінок у плюсі, червоний у мінусі, звичайний у вимкнених і в тих, у кого результату ще немає.
 */
/**
 * Ярлик реальної торгівлі на картці: кружечок стану, біржа й плече. Це кнопка — натиск веде на
 * сторінку бота в розділі «Трейдінг», а не відкриває паперову сторінку під нею.
 */
function LiveTag({ live }: { live: { id: BotId; status: LiveStatus; exchange: LiveExchange; leverage: number; master: boolean } }) {
  // Увімкнений бот при вимкненому головному перемикачі нічого не торгує, тож і ярлик не зелений.
  const running = live.status === "running" && live.master;
  const color = !live.master ? c.faint : live.status === "running" ? c.up : c.orange;
  const icon = running ? "●" : live.status === "paused" ? "❙❙" : "○";
  const what = !live.master ? "головний вимикач off" : STATUS_NAME[live.status];
  return (
    <button
      type="button"
      className="press"
      onClick={(e) => {
        e.stopPropagation();
        goLive(live.id);
      }}
      aria-label={`Реальна торгівля на ${EXCHANGE_NAME[live.exchange]}: ${what}. Відкрити в розділі «Трейдінг»`}
      title={`Реальна торгівля: ${what} · ${EXCHANGE_NAME[live.exchange]} · плече ×${live.leverage}`}
      style={{ border: 0, background: "transparent", padding: 0, font: "inherit", cursor: "pointer" }}
    >
      <Pill color={color} style={{ fontSize: 11, letterSpacing: 0.2 }}>
        {icon} {EXCHANGE_NAME[live.exchange]} ×{live.leverage}
      </Pill>
    </button>
  );
}

function CardFrame({
  name,
  mode,
  enabled,
  resultPct,
  tag,
  live,
  children,
  footer,
  onOpen,
}: {
  name: string;
  mode: BotMode;
  enabled: boolean;
  resultPct: number | null;
  /** Другий ярлик праворуч від типу: «рішення за тобою» в родини асистента. */
  tag?: ReactNode;
  /** Стан реальної торгівлі: ярлик веде на сторінку бота в розділі «Трейдінг». */
  live?: { id: BotId; status: LiveStatus; exchange: LiveExchange; leverage: number; master: boolean } | null;
  children: ReactNode;
  footer?: ReactNode;
  onOpen: () => void;
}) {
  const s = STRATEGY[mode];
  return (
    <button
      type="button"
      onClick={onOpen}
      className="press rise"
      style={{ ...resultCard(resultPct, enabled), color: c.ink, font: "inherit", textAlign: "left", cursor: "pointer" }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 23, fontWeight: 800, letterSpacing: -0.3 }}>{name}</span>
        <Pill color={enabled ? c.up : c.faint} style={{ marginLeft: "auto" }}>
          {enabled ? "працює" : "вимкнено"}
        </Pill>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <Pill color={s.color} solid style={{ fontSize: 11, letterSpacing: 0.2, textTransform: "uppercase" }}>
          {s.text}
        </Pill>
        {tag}
        {live && <LiveTag live={live} />}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10 }}>{children}</div>
      {footer}
      <span style={{ fontSize: 13, fontWeight: 600, color: c.blue }}>Відкрити →</span>
    </button>
  );
}

function TrendCard({ b, onOpen, resultPct }: { b: BotListItem; onOpen: () => void; resultPct: number | null }) {
  const s = b.trend!;
  const last = b.lastCycle;
  return (
    <CardFrame
      name={b.name}
      mode={b.mode}
      enabled={b.enabled}
      resultPct={resultPct}
      live={b.live ? { id: b.id, ...b.live } : null}
      onOpen={onOpen}
      footer={
        last && (
          <span style={{ fontSize: 12, color: c.dim }}>
            Остання доба {day(last.at)}: {s.open.map(coin).join(", ") || "без позицій"}
          </span>
        )
      }
    >
      <Stat label="Експозиція" value={`${Math.round(s.weight * 100)}%`} sub={s.open.length ? `${s.open.length} монет` : "капітал вільний"} />
      <Stat label="30 дн" value={s.days ? `${signed(s.netPct)}%` : "—"} color={s.days ? tone(s.netPct) : undefined} sub="капіталу" />
      <Stat label="Річних" value={s.aprPct === null ? "—" : `${signed(s.aprPct, 1)}%`} color={s.aprPct === null ? undefined : tone(s.aprPct)} sub="після комісій" />
    </CardFrame>
  );
}

function CarryCard({ b, onOpen, resultPct }: { b: BotListItem; onOpen: () => void; resultPct: number | null }) {
  const s = b.carry!;
  const last = b.lastCycle;
  return (
    <CardFrame
      name={b.name}
      mode={b.mode}
      enabled={b.enabled}
      resultPct={resultPct}
      live={b.live ? { id: b.id, ...b.live } : null}
      onOpen={onOpen}
      footer={
        last && (
          <span style={{ fontSize: 12, color: c.dim }}>
            Остання доба {day(last.at)}: {last.placed ? `нових позицій ${last.placed}` : "без нових позицій"} · відкрито {last.open}
          </span>
        )
      }
    >
      <Stat label="Позицій" value={String(s.open.length)} sub={s.open.map(coin).join(", ") || "капітал вільний"} />
      <Stat label="30 дн" value={s.days ? `${signed(s.netPct)}%` : "—"} color={s.days ? tone(s.netPct) : undefined} sub="капіталу" />
      <Stat label="Річних" value={s.aprPct === null ? "—" : `${signed(s.aprPct, 1)}%`} color={s.aprPct === null ? undefined : tone(s.aprPct)} sub="після комісій" />
    </CardFrame>
  );
}

/** Картка Counter Trend: одна позиція з плечем, облік у % капіталу. */
function CounterCard({ b, onOpen, resultPct }: { b: BotListItem; onOpen: () => void; resultPct: number | null }) {
  const s = b.counter!;
  const last = b.lastCycle;
  return (
    <CardFrame
      name={b.name}
      mode={b.mode}
      enabled={b.enabled}
      resultPct={resultPct}
      live={b.live ? { id: b.id, ...b.live } : null}
      onOpen={onOpen}
      footer={
        last && (
          <span style={{ fontSize: 12, color: c.dim }}>
            Остання година {time(last.at)}: {last.open ? "позиція відкрита" : `ліміток ${last.placed}`}
            {last.note ? ` · ${last.note}` : ""}
          </span>
        )
      }
    >
      <Stat
        label="Позиція"
        value={s.open ? coin(s.open.symbol) : "—"}
        color={s.open ? SIDE[s.open.side].color : undefined}
        sub={s.open ? `${SIDE[s.open.side].text}${s.open.adds ? ` +${s.open.adds}` : ""}${s.open.roiPct === null ? "" : ` · ${signed(s.open.roiPct, 1)}%`}` : "капітал вільний"}
      />
      <Stat label="30 дн" value={s.days ? `${signed(s.netPct)}%` : "—"} color={s.days ? tone(s.netPct) : undefined} sub={`капіталу · ${s.trades} угод`} />
      <Stat label="Річних" value={s.aprPct === null ? "—" : `${signed(s.aprPct, 1)}%`} color={s.aprPct === null ? undefined : tone(s.aprPct)} sub="після комісій" />
    </CardFrame>
  );
}

/** Картка Event Driven: подій багато, угод мало, тож на картці видно обидва числа. */
function EventCard({ b, onOpen, resultPct }: { b: BotListItem; onOpen: () => void; resultPct: number | null }) {
  const s = b.event!;
  const last = b.lastCycle;
  return (
    <CardFrame
      name={b.name}
      mode={b.mode}
      enabled={b.enabled}
      resultPct={resultPct}
      live={b.live ? { id: b.id, ...b.live } : null}
      onOpen={onOpen}
      footer={
        last && (
          <span style={{ fontSize: 12, color: c.dim }}>
            Останній крок {time(last.at)}: {last.chosen.map(coin).join(", ") || "без подій"}
            {last.placed ? ` · відкрито ${last.placed}` : ""}
            {last.note ? ` · ${last.note}` : ""}
          </span>
        )
      }
    >
      <Stat label="Позицій" value={String(s.open.length)} sub={s.open.map((o) => `${coin(o.symbol)} ${SIDE[o.side].icon}`).join(", ") || "капітал вільний"} />
      <Stat label="Подій · 30 дн" value={String(s.events)} sub={`в угоду ${s.traded}`} />
      <Stat label="Результат" value={s.trades ? `${signed(s.netR)}R` : "—"} color={s.trades ? tone(s.netR) : undefined} sub={s.trades ? `${s.trades} угод, після комісій` : "угод ще немає"} />
    </CardFrame>
  );
}

/** Картка Volume Spike: стрибків багато, угод мало — на картці видно обидва числа. */
function SpikeCard({ b, onOpen, resultPct }: { b: BotListItem; onOpen: () => void; resultPct: number | null }) {
  const s = b.spike!;
  const last = b.lastCycle;
  return (
    <CardFrame
      name={b.name}
      mode={b.mode}
      enabled={b.enabled}
      resultPct={resultPct}
      live={b.live ? { id: b.id, ...b.live } : null}
      onOpen={onOpen}
      footer={
        last && (
          <span style={{ fontSize: 12, color: c.dim }}>
            Останній крок {time(last.at)}: {last.chosen.map(coin).join(", ") || "без стрибків"}
            {last.placed ? ` · відкрито ${last.placed}` : ""}
            {last.note ? ` · ${last.note}` : ""}
          </span>
        )
      }
    >
      <Stat label="Позицій" value={String(s.open.length)} sub={s.open.map((o) => `${coin(o.symbol)} ${SIDE[o.side].icon}`).join(", ") || "капітал вільний"} />
      <Stat label="Стрибків · 30 дн" value={String(s.spikes)} sub={`в угоду ${s.traded}${s.perDay === null ? "" : ` · ${s.perDay}/добу`}`} />
      <Stat
        label="Результат"
        value={s.trades ? `${signed(s.netR)}R` : "—"}
        color={s.trades ? tone(s.netR) : undefined}
        sub={s.trades ? `${s.trades} угод, після комісій` : "угод ще немає"}
      />
    </CardFrame>
  );
}

function BotCard({ b, onOpen, riskPct }: { b: BotListItem; onOpen: () => void; riskPct: number }) {
  // Фон картки — за результатом у відсотках капіталу: той самий вимірник, що й у порядку списку.
  const resultPct = botResultPct(b, riskPct);
  if (b.event) return <EventCard b={b} onOpen={onOpen} resultPct={resultPct} />;
  if (b.spike) return <SpikeCard b={b} onOpen={onOpen} resultPct={resultPct} />;
  if (b.counter) return <CounterCard b={b} onOpen={onOpen} resultPct={resultPct} />;
  if (b.carry) return <CarryCard b={b} onOpen={onOpen} resultPct={resultPct} />;
  if (b.trend) return <TrendCard b={b} onOpen={onOpen} resultPct={resultPct} />;
  const s = b.stats30!;
  const last = b.lastCycle;
  return (
    <CardFrame
      name={b.name}
      mode={b.mode}
      enabled={b.enabled}
      resultPct={resultPct}
      live={b.live ? { id: b.id, ...b.live } : null}
      onOpen={onOpen}
      footer={
        last &&
        (b.mode === "channel" ? (
          <span style={{ fontSize: 12, color: c.dim }}>
            Остання година {time(last.at)}: {coin(last.chosen[0] ?? "BTCUSDT")} · {last.open ? "позиція відкрита" : "без позиції, чекає пробою"}
            {last.placed ? " · новий вхід" : ""}
          </span>
        ) : (
          <span style={{ fontSize: 12, color: c.dim }}>
            Остання година {time(last.at)}: {last.chosen.map(coin).join(", ") || "без монет"} · ринок {last.bias ? BIAS[last.bias].text : "—"} · {WORD[b.mode].gen} {last.placed}
          </span>
        ))
      }
    >
      <Stat label="Угод · 30 дн" value={String(s.filled)} sub={s.open ? `відкрито ${s.open}` : undefined} />
      <Stat label="У плюсі" value={pct(s.winRate)} color={s.winRate === null ? undefined : s.winRate >= 0.5 ? c.up : c.orange} sub={`${s.wins} з ${s.closed}`} />
      <Stat label="Результат" value={s.closed ? `${signed(s.totalR)}R` : "—"} color={s.closed ? tone(s.totalR) : undefined} sub="після комісій" />
    </CardFrame>
  );
}

/** Підписи й пояснення порядку списку; вибір живе в localStorage, бо це смак, а не стан даних. */
const SORT_OPTIONS: [BotSort, string][] = [
  ["result", "Прибутковість"],
  ["strategy", "Тип"],
  ["new", "Нові"],
];
const SORT_HINT: Record<BotSort, string> = {
  result: "Прибутковіші вище; боти без закритих угод — після тих, у кого результат уже є.",
  strategy: "Споріднені стратегії поруч, усередині типу — за результатом.",
  new: "Спершу боти, яких додали останніми, зокрема вимкнені.",
};
const SORT_STORAGE = "botSort";
const FILTER_STORAGE = "botFilter";
const ONLY_ON_STORAGE = "botOnlyOn";

/** Фільтр за типом стратегії: `all` — усі, решта — ключі `STRATEGY` (`BotMode` плюс `ai`). */
type BotFilter = "all" | BotMode | "ai";
const isFilter = (v: unknown): v is BotFilter => v === "all" || (typeof v === "string" && v in STRATEGY);
const isYesNo = (v: unknown): v is "1" | "0" => v === "1" || v === "0";

function stored<T>(key: string, ok: (v: unknown) => v is T, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return ok(v) ? v : fallback;
  } catch {
    return fallback;
  }
}
function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* приватний режим браузера: вибір живе до перезавантаження */
  }
}

/**
 * Порядок і фільтр списку — вгорі екрана, над усіма картками, щоб їх було видно без прокрутки.
 * Фільтр за типом стосується й родини асистента: її тип — `ai`.
 */
function ListControls({
  sort,
  onSort,
  filter,
  onFilter,
  onlyOn,
  onOnlyOn,
  counts,
  offCount,
}: {
  sort: BotSort;
  onSort: (v: BotSort) => void;
  filter: BotFilter;
  onFilter: (v: BotFilter) => void;
  onlyOn: boolean;
  onOnlyOn: (v: boolean) => void;
  /** Скільки ботів кожного типу зараз у списку (з урахуванням «лише працюючі»). */
  counts: Map<BotFilter, number>;
  offCount: number;
}) {
  const chips: BotFilter[] = ["all", ...(Object.keys(STRATEGY) as (BotMode | "ai")[]).filter((k) => (counts.get(k) ?? 0) > 0)];
  const chip = (on: boolean, col: string) => ({
    flex: "0 0 auto" as const,
    minHeight: 30,
    padding: "0 10px",
    borderRadius: 999,
    border: `1px solid ${on ? col : c.line}`,
    background: on ? `${col}22` : "transparent",
    color: on ? col : c.dim,
    font: "600 12px Inter, system-ui, sans-serif",
    cursor: "pointer",
  });
  return (
    <section style={{ ...card, gap: 8, padding: 12 }}>
      <Segmented options={SORT_OPTIONS} value={sort} onChange={onSort} size="sm" />
      <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 2 }}>
        {chips.map((k) => (
          <button key={k} type="button" onClick={() => onFilter(k)} className="press" style={chip(filter === k, k === "all" ? c.ink : STRATEGY[k].color)}>
            {k === "all" ? "Усі" : STRATEGY[k].text} {counts.get(k) ?? 0}
          </button>
        ))}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <button type="button" onClick={() => onOnlyOn(!onlyOn)} className="press" style={chip(onlyOn, c.up)}>
          {onlyOn ? "✓ " : ""}Лише працюючі{offCount ? ` · ${offCount} вимкнено` : ""}
        </button>
        <span style={{ fontSize: 11, color: c.faint, flex: 1, minWidth: 180 }}>{SORT_HINT[sort]}</span>
      </div>
    </section>
  );
}

/**
 * Розділ «Боти» — головний екран: список ботів, а вибраний бот відкривається окремою сторінкою.
 * Першим іде асистент (огляд ринку, ідея скану й сигнали), далі паперові боти — вони лише для крипто.
 * Порядок паперових ботів — за результатом (`sortBots`): увімкнені вище вимкнених, прибутковіші вище збиткових.
 */

export function Bots({
  openId,
  onOpen,
  onOpenPicks,
}: {
  openId: string | null;
  onOpen: (id: string | null) => void;
  onOpenPicks: () => void;
}) {
  const desk = useDesk();
  const [list, setList] = useState<{ bots: BotListItem[]; riskPct: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ai, setAi] = useState<Partial<Record<AiBotId, AiData>> | null>(null);
  const [sort, setSort] = useState<BotSort>(() => stored(SORT_STORAGE, isBotSort, "result"));
  const [filter, setFilter] = useState<BotFilter>(() => stored(FILTER_STORAGE, isFilter, "all"));
  const [onlyOn, setOnlyOn] = useState<boolean>(() => stored(ONLY_ON_STORAGE, isYesNo, "0") === "1");
  useEffect(() => {
    if (openId) return;
    if (desk === "crypto") {
      api<{ bots: BotListItem[]; riskPct: number }>("/api/bots").then((d) => setList({ bots: d.bots, riskPct: d.riskPct ?? 0.5 }), (e) => setError(String(e)));
    }
    // Числа родини асистента потрібні самому списку: без них його не впорядкувати за результатом.
    Promise.all([
      api<AiStatus>("/api/status").catch(() => null),
      ...AI_IDS.map((id) => api<AiPicks>(`/api/picks?period=all&verdict=pick&summary=1&bot=${id}`).catch(() => null)),
    ]).then(([status, ...picks]) => setAi(Object.fromEntries(AI_IDS.map((id, i) => [id, { picks: picks[i] as AiPicks | null, status: status as AiStatus | null }]))));
  }, [desk, openId]);
  const chooseSort = (v: BotSort) => {
    setSort(v);
    remember(SORT_STORAGE, v);
  };
  const chooseFilter = (v: BotFilter) => {
    setFilter(v);
    remember(FILTER_STORAGE, v);
  };
  const chooseOnlyOn = (v: boolean) => {
    setOnlyOn(v);
    remember(ONLY_ON_STORAGE, v ? "1" : "0");
  };
  // Асистент і решта родини працюють в обох режимах, тож їхні сторінки відкриваються до перевірки на крипто.
  if (openId === AI_BOT.id) {
    return <AiView key={AI_BOT.id} enabled={ai?.[AI_BOT.id]?.status?.ai?.[AI_BOT.id] ?? null} onBack={() => onOpen(null)} onOpenPicks={onOpenPicks} />;
  }
  if (isAiExtra(openId)) {
    return <AiBotView key={openId} id={openId} onBack={() => onOpen(null)} />;
  }
  if (desk !== "crypto") {
    return (
      <>
        <AiFamily onOpen={onOpen} />
        <section style={card}>
          <h2 style={h2}>Решта ботів — поки лише для крипто</h2>
          <p style={dim}>Паперові боти торгують ф’ючерсами крипто на Bybit. Перемкни ринок на «Крипто» вгорі, щоб побачити всіх.</p>
        </section>
      </>
    );
  }
  // Список беремо з BOT_IDS: свій перелік тут уже забували оновити, і сторінка нового бота не відкривалась.
  const bot = BOT_IDS.find((x) => x === openId);
  if (bot === "rts") return <RetestView key={bot} onBack={() => onOpen(null)} />;
  if (isChannelBot(bot)) return <ChannelView key={bot} id={bot} onBack={() => onOpen(null)} />;
  if (bot === "carry") return <CarryView key={bot} onBack={() => onOpen(null)} />;
  if (bot === "trend") return <TrendView key={bot} onBack={() => onOpen(null)} />;
  if (bot === "vp") return <ProfileView key={bot} onBack={() => onOpen(null)} />;
  if (isCounterBot(bot)) return <CounterView key={bot} id={bot} onBack={() => onOpen(null)} />;
  if (bot === "evt") return <EventView key={bot} onBack={() => onOpen(null)} />;
  if (bot === "spk") return <SpikeView key={bot} onBack={() => onOpen(null)} />;
  if (bot) return <BotView key={bot} id={bot} onBack={() => onOpen(null)} />;
  // Один список: родина асистента й паперові боти сортуються разом, бо ідеї теж рахуються в R.
  const riskPct = list?.riskPct ?? 0.5;
  const aiRanks = AI_IDS.map((id) => aiRank(id, ai?.[id]));
  const rows = [...aiRanks, ...(list?.bots ?? [])].filter((b) => !onlyOn || b.enabled);
  const counts = new Map<BotFilter, number>([["all", rows.length]]);
  for (const b of rows) counts.set((b.mode ?? "all") as BotFilter, (counts.get((b.mode ?? "all") as BotFilter) ?? 0) + 1);
  const offCount = [...aiRanks, ...(list?.bots ?? [])].filter((b) => !b.enabled).length;
  const shown: (BotRankInput & { id: string })[] = sortBots(rows.filter((b) => filter === "all" || b.mode === filter), riskPct, sort);
  const ready = list !== null && ai !== null;
  return (
    <>
      {ready && (
        <ListControls
          sort={sort}
          onSort={chooseSort}
          filter={filter}
          onFilter={chooseFilter}
          onlyOn={onlyOn}
          onOnlyOn={chooseOnlyOn}
          counts={counts}
          offCount={offCount}
        />
      )}
      {error && <p style={{ ...p, color: c.orange }}>{error}</p>}
      {!ready && !error && <Skeleton height={190} />}
      {ready &&
        shown.map((b) =>
          isAiBot(b.id) ? (
            <AiCard key={b.id} id={b.id} data={ai?.[b.id]} onOpen={() => onOpen(b.id)} />
          ) : (
            <BotCard key={b.id} b={b as BotListItem} onOpen={() => onOpen(b.id)} riskPct={riskPct} />
          ),
        )}
      {ready && !shown.length && <p style={{ ...dim, fontSize: 13 }}>Під цей фільтр не підпадає жоден бот.</p>}
      {ready && (
        <p style={{ ...dim, fontSize: 12 }}>
          Боти з ярликом «ідеї ШІ» лише пропонують угоду, решта «ставить» ордери сама. Усе це паперова торгівля на живих даних Bybit: ордери на біржу не йдуть,
          виконання рахує код за свічками.
        </p>
      )}
    </>
  );
}

// ── Сторінка бота ───────────────────────────────────────────────────────────

/** Шапка: назва й стан останньої години. Правила й перемикачі — унизу сторінки (`Rules`). */
function Header({ d }: { d: BotPage }) {
  const last = d.last;
  const bias = last?.detail.bias ?? null;
  const stale = last ? Date.now() - Date.parse(last.at) > 2 * 3_600_000 : false;
  return (
    <BotHead name={d.bot.name} badge={bias ? <Pill color={BIAS[bias].color}>{BIAS[bias].icon} ринок {BIAS[bias].text}</Pill> : undefined}>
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
function Rules({ d }: { d: BotPage }) {
  const cfg = d.config;
  const bias = d.last?.detail.bias ?? null;
  return (
    <BotBottom id={d.bot.id} enabled={d.enabled} brief={d.bot.summary}>
      <p style={{ ...dim, fontSize: 12 }}>
        Щогодини {cfg.pickN} з {cfg.topN} монет · {WORD[d.bot.mode].one} на {cfg.entryAtr} ATR 1h від ціни (ближчий ÷{cfg.biasRatio}) · стоп {cfg.stopAtr} ATR · тейк {cfg.targetR}R · до{" "}
        {cfg.maxHoldHours} год · до {cfg.maxPositions} позицій · ризик {d.riskPct}% на угоду
        {cfg.trendOnly ? " · лише в бік руху" : ""}
        {cfg.skipNeutral ? " · без ринку без напрямку" : ""}
      </p>
      <p style={{ ...p, fontSize: 13 }}>{biasRule(bias, cfg, d.bot.mode)}</p>
    </BotBottom>
  );
}

function OrderLine({ o, live, sizing }: { o: Order; live: number | null; sizing: { depositUsd: number | null; riskPct: number } }) {
  const side = SIDE[o.side];
  // Розмір позиції рахує код від ризику на угоду; без депозиту в налаштуваннях не показується.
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
        {o.near !== null && <span style={{ fontSize: 11, color: c.dim }}>{o.near ? "ближчий" : "дальній"}</span>}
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

/** Зараз: робочі ордери й відкриті позиції, графік «труби» вибраної монети. */
function Now({ d }: { d: BotPage }) {
  const symbols = [...new Set([...(d.last?.detail.chosen ?? []), ...d.active.map((o) => o.symbol)])].filter((s) => d.active.some((o) => o.symbol === s));
  const [sel, setSel] = useState<string | null>(symbols[0] ?? null);
  const symbol = sel && symbols.includes(sel) ? sel : (symbols[0] ?? null);
  const live = useLivePrice(symbol);
  const { candles } = useCandles(symbol, "1h", 48);
  if (!symbols.length) {
    return (
      <section style={card}>
        <h2 style={h2}>Зараз</h2>
        <p style={dim}>Робочих {WORD[d.bot.mode].gen} і відкритих позицій немає.</p>
      </section>
    );
  }
  const orders = d.active.filter((o) => o.symbol === symbol);
  // Ціна до живої — з найсвіжішого ордера монети (позиція могла відкритись кілька годин тому).
  const lastPrice = orders.reduce((a, o) => (o.created_at > a.created_at ? o : a), orders[0]!).price;
  const levels = orders.flatMap((o) => {
    const s = o.side === "long" ? "Л" : "Ш";
    return [
      { price: o.entry, color: c.blue, label: `${s} вхід ${fmtPrice(o.entry)}` },
      { price: o.target, color: c.up, label: `${s} тейк` },
      { price: o.stop, color: c.down, label: `${s} стоп` },
    ];
  });
  const rank = d.last?.detail.ranked.findIndex((r) => r.symbol === symbol) ?? -1;
  return (
    <section style={{ ...card, gap: 12 }} className="rise">
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <h2 style={h2}>Зараз</h2>
        <span style={{ fontSize: 12, color: c.dim, marginLeft: "auto" }}>
          {WORD[d.bot.mode].gen} {d.active.filter((o) => o.status === "pending").length} · позицій {d.active.filter((o) => o.status === "open").length}
        </span>
      </div>
      {symbols.length > 1 && <Segmented options={symbols.map((s) => [s, coin(s)] as [string, string])} value={symbol!} onChange={setSel} size="sm" />}
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <span style={{ fontSize: 22, fontWeight: 800 }}>{coin(symbol!)}</span>
        {rank >= 0 && <Pill color={c.violet}>№{rank + 1} за рухом</Pill>}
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
        {WORD[d.bot.mode].Many} знімаються й ставляться заново щогодини за свіжими даними. Виконання паперове:{" "}
        {d.bot.mode === "breakout" ? "вхід, коли ціна торкнулась стоп-ордера" : "вхід, коли ціна пройшла лімітку"}, тейк і стоп — за свічками 15m.
      </p>
    </section>
  );
}

/** Рейтинг руху останньої години: усі монети списку, взяті в роботу підсвічені. */
function Ranking({ d }: { d: BotPage }) {
  const [all, setAll] = useState(false);
  const last = d.last;
  if (!last?.detail.ranked.length) return null;
  const ranked = last.detail.ranked;
  const max = Math.max(...ranked.map((r) => r.score));
  const chosen = new Set(last.detail.chosen);
  const shown = all ? ranked : ranked.slice(0, 8);
  const u = last.detail.universe;
  return (
    <section style={card}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <h2 style={h2}>Рух монет</h2>
        <span style={{ fontSize: 12, color: c.dim, marginLeft: "auto" }}>{time(last.at)}</span>
      </div>
      <p style={{ ...dim, fontSize: 12 }}>Бал руху = ATR 1h у % від ціни × √активності (обсяг за 6 год до звичайного за тиждень). Бот бере {d.config.pickN} найрухливіші.</p>
      {shown.map((r, i) => (
        <div key={r.symbol} style={{ display: "flex", flexDirection: "column", gap: 4, padding: "6px 0", borderBottom: `1px solid ${c.line}` }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            <span style={{ ...num, width: 20, color: c.faint }}>{i + 1}</span>
            <span style={{ fontWeight: 700, width: 52 }}>{coin(r.symbol)}</span>
            <Meter value={max > 0 ? r.score / max : 0} color={chosen.has(r.symbol) ? c.violet : c.blue} />
            <span style={{ ...num, width: 40, textAlign: "right", fontWeight: 600 }}>{r.score.toFixed(2)}</span>
          </div>
          <span style={{ ...num, fontSize: 11, color: c.dim, paddingLeft: 28, display: "flex", flexWrap: "wrap", gap: "0 10px" }}>
            <span>ATR {r.atrPct.toFixed(2)}%</span>
            <span>активність ×{r.volRatio === null ? "—" : r.volRatio.toFixed(2)}</span>
            {r.change24hPct !== null && (
              <span style={{ color: tone(r.change24hPct) }}>
                {r.change24hPct > 0 ? "▲" : r.change24hPct < 0 ? "▼" : "•"} {Math.abs(r.change24hPct).toFixed(1)}% за добу
              </span>
            )}
            {r.trend4h && <span>4h {TREND[r.trend4h]}</span>}
            {r.ema20 !== undefined && <span>{r.price >= r.ema20 ? "▲ над EMA20" : "▼ під EMA20"}</span>}
            {chosen.has(r.symbol) && <span style={{ color: c.violet, fontWeight: 600 }}>у роботі</span>}
          </span>
        </div>
      ))}
      {ranked.length > 8 && (
        <button type="button" onClick={() => setAll(!all)} style={{ background: "none", border: 0, color: c.blue, font: "600 13px Inter, system-ui, sans-serif", textAlign: "left", padding: 0, minHeight: 32, cursor: "pointer" }}>
          {all ? "Сховати ▴" : `Усі ${ranked.length} монет ▾`}
        </button>
      )}
      <p style={{ ...dim, fontSize: 11 }}>
        Список: {u.source === "coingecko" ? "топ за капіталізацією CoinGecko" : "стартовий топ-20"} з контрактом на Bybit, {u.size} монет з даними
        {u.error ? ` · оновити список не вдалося: ${u.error}` : ""}.
      </p>
    </section>
  );
}

function SummaryCard({ d }: { d: BotPage }) {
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
        <Stat label="За часом" value={String(g.timeout)} />
        <Stat label="Середнє" value={g.avgR === null ? "—" : `${signed(g.avgR, 3)}R`} color={g.avgR === null ? undefined : tone(g.avgR)} sub="на угоду" />
        <Stat label="Відкрито" value={String(g.open)} color={c.blue} />
        <Stat label="Виконалось" value={pct(g.fillRate)} sub={`${g.filled} з ${g.filled + g.cancelled} ${WORD[d.bot.mode].gen}`} />
      </div>
      <p style={{ ...dim, fontSize: 11 }}>У плюсі — тейк або закриття за часом у плюсі після комісій. Зняті без виконання ордери зберігаються 30 днів, тож частка виконаних — за останній місяць.</p>
    </section>
  );
}

function Breakdown({ d }: { d: BotPage }) {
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
      <span style={{ ...label, marginTop: 4 }}>Правило «{times(d.config.biasRatio)} ближче»</span>
      <GroupLine name={WORD[d.bot.mode].near[0]!.toUpperCase() + WORD[d.bot.mode].near.slice(1)} g={s.byDistance.near} />
      <GroupLine name={WORD[d.bot.mode].far[0]!.toUpperCase() + WORD[d.bot.mode].far.slice(1)} g={s.byDistance.far} />
      {s.bySymbol.length > 0 && (
        <>
          <span style={{ ...label, marginTop: 4 }}>Монети</span>
          {coins.map((x) => (
            <GroupLine key={x.symbol} name={coin(x.symbol)} g={x} />
          ))}
          {s.bySymbol.length > 6 && (
            <button type="button" onClick={() => setMore(!more)} style={{ background: "none", border: 0, color: c.blue, font: "600 13px Inter, system-ui, sans-serif", textAlign: "left", padding: 0, minHeight: 32, cursor: "pointer" }}>
              {more ? "Сховати ▴" : `Усі ${s.bySymbol.length} монет ▾`}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function TradeRow({ t, id, mode }: { t: Trade; id: BotId; mode: BotMode }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<OrderFull | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toggle = () => {
    setOpen(!open);
    if (!detail && !open) api<OrderFull>(`/api/bots/${id}/orders/${t.id}`).then(setDetail, (e) => setError(String(e)));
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
            <span style={{ color: c.blue }}>{fmtPrice(t.entry)}</span>
            {t.exit_price !== null ? ` → ${fmtPrice(t.exit_price)}` : ""}
          </span>
          <span>
            тейк <span style={{ color: c.up }}>{fmtPrice(t.target)}</span>
          </span>
          <span>
            стоп <span style={{ color: c.down }}>{fmtPrice(t.stop)}</span>
          </span>
          {t.resolved_at && <span>вихід о {time(t.resolved_at)}</span>}
          <span style={{ marginLeft: "auto", color: c.blue }}>{open ? "▴" : "▾"}</span>
        </span>
      </button>
      {open && (
        <div style={{ padding: "0 0 12px" }}>
          {error ? (
            <p style={{ ...dim, color: c.orange }}>{error}</p>
          ) : !detail || !f ? (
            <Skeleton height={60} />
          ) : (
            <p style={{ ...num, ...dim, fontSize: 12 }}>
              Ринок {BIAS[t.bias].text} · №{t.rank} за рухом{t.near === null ? "" : ` · ${t.near ? WORD[mode].near : WORD[mode].far}`} · поставлено {day(detail.created_at)} о{" "}
              {time(detail.created_at)} за ціни {fmtPrice(detail.price)} · {WORD[mode].one} на {detail.body.offsetAtr} ATR від ціни · ATR 1h{" "}
              {fmtPrice(f.atr)} ({f.atrPct.toFixed(2)}%) · активність ×{f.volRatio === null ? "—" : f.volRatio.toFixed(2)}
              {f.rsi !== null ? ` · RSI 1h ${Math.round(f.rsi)}` : ""}
              {f.trend4h ? ` · тренд 4h ${TREND[f.trend4h]}` : ""} · стоп {Math.abs(distPct(t.entry, t.stop)).toFixed(2)}%, тейк {Math.abs(distPct(t.entry, t.target)).toFixed(2)}%
              {detail.result_r !== null ? ` · ${signed(detail.result_r)}R до комісій, комісії ${(detail.fee_r ?? 0).toFixed(3)}R` : ""}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Перший віджет сторінки: угоди бота.
 *
 * Перемикач періоду стоїть тут, а не внизу з рештою перемикачів, бо фільтрує саме цей список
 * (і підсумки під ним): унизу було б незрозуміло, чому верхні числа змінились.
 */
function Trades({ d: data, period, onPeriod }: { d: BotPage; period: Period; onPeriod: (p: Period) => void }) {
  const [limit, setLimit] = useState(12);
  const { trades, bot } = data;
  const g = data.summary.all;
  const days: { day: string; rows: Trade[] }[] = [];
  for (const t of trades.slice(0, limit)) {
    const d = day(t.filled_at ?? t.created_at);
    const last = days[days.length - 1];
    if (last?.day === d) last.rows.push(t);
    else days.push({ day: d, rows: [t] });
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
      {days.map((d) => (
        <div key={d.day} style={{ display: "flex", flexDirection: "column" }}>
          <span style={{ ...label, paddingTop: 8 }}>{d.day}</span>
          {d.rows.map((t) => (
            <TradeRow key={t.id} t={t} id={bot.id} mode={bot.mode} />
          ))}
        </div>
      ))}
      <More rest={trades.length - limit} onMore={() => setLimit(limit + 40)} />
    </section>
  );
}

function Cycles({ cycles, mode }: { cycles: Cycle[]; mode: BotMode }) {
  const [open, setOpen] = useState(false);
  if (!cycles.length) return null;
  return (
    <section style={card}>
      <button type="button" onClick={() => setOpen(!open)} style={{ background: "none", border: 0, color: c.ink, font: "inherit", textAlign: "left", padding: 0, display: "flex", alignItems: "baseline", gap: 8, cursor: "pointer" }}>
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
                {WORD[mode].gen} {x.placed} · виконалось {r.filled} · тейк {r.target} · стоп {r.stop} · за часом {r.timeout} · знято {r.cancelled} · позицій {x.open}
              </span>
              {(x.note || x.error) && <span style={{ color: c.orange }}>{x.note ?? x.error}</span>}
            </div>
          );
        })}
    </section>
  );
}

/** Сторінка бота: що він робить зараз, як торгував, бектест і кожна угода. */
function BotView({ id, onBack }: { id: Exclude<BotId, "carry" | "trend" | CounterBotId>; onBack: () => void }) {
  const [period, setPeriod] = useState<Period>("all");
  const [data, setData] = useState<BotPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<BotPage>(`/api/bots/${id}?period=${period}`).then(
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
          <Backtest id={id} mode={data.bot.mode} />
          <Cycles cycles={data.cycles} mode={data.bot.mode} />
          <Rules d={data} />
          <p style={{ ...dim, fontSize: 11 }}>
            Паперова торгівля: ордери на біржу не йдуть, торгових ключів немає. Виконання рахує код за свічками 15m Bybit;{" "}
            {data.bot.mode === "breakout"
              ? "стоп-ордер спрацьовує, коли ціна торкнулась ціни входу, у свічці входу тейк не зараховується. R — після комісій (вхід і стоп за ринком — taker, тейк — maker)."
              : "лімітка виконується, лише коли ціна її пройшла, у свічці входу тейк не зараховується. R — після комісій (вхід і тейк maker, стоп і закриття за часом taker)."}
          </p>
        </>
      )}
    </>
  );
}
