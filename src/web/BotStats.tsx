import { useEffect, useId, useRef, useState } from "react";
import type { BotMode } from "../shared/bots";
import { EXCHANGE_NAME, STATUS_NAME, type LiveExchange, type LiveStatus } from "../shared/live";
import { Spend } from "./Stats";
import { api, c, card, day, dim, h2, label, num, p, signed, STRATEGY, time, tone, useDesk } from "./ui";
import { Pill, Segmented, Skeleton, Stat } from "./viz";

/**
 * Розділ «Статистика»: крива результату кожного бота — і паперового, і того, що торгує реально.
 *
 * Чому сторінка саме така. Раніше тут жив облік ідей скану: він лишився, але він про одного бота з
 * двадцяти, а питання, заради якого сюди заходять, інше — хто з них заробляє. Відповідь дає крива,
 * а не число: у більшості ботів підсумок тримається на кількох угодах, і це видно лише на графіку.
 *
 * Спільна шкала — % капіталу. Боти ведуть облік по-різному (одні в R, інші у відсотках), тож R
 * переводиться ризиком на угоду, як у списку ботів. Власний вимірник бота теж показано: усі
 * бектести написані саме в ньому.
 *
 * Про реальну торгівлю: крива в усіх ботів ПАПЕРОВА. Шар реальної торгівлі лише повторює намір
 * бота на біржі й власного обліку прибутку не веде, тож поруч із кривою стоять ті числа, які в
 * нього справді є: скільки дій пішло на рахунок, скільки відмов, відкриті позиції й вільні кошти.
 */

type Period = "7" | "30" | "90" | "all";
const PERIODS: [Period, string][] = [
  ["7", "7 днів"],
  ["30", "30 днів"],
  ["90", "90 днів"],
  ["all", "Увесь час"],
];

interface CurveDay {
  d: string;
  v: number;
  n: number;
}

interface BotCurve {
  id: string;
  name: string;
  mode: BotMode | "ai";
  enabled: boolean;
  unit: "R" | "%";
  net: number;
  netPct: number;
  trades: number;
  days: number;
  drawdownPct: number;
  curve: CurveDay[];
  live: { status: LiveStatus; exchange: LiveExchange } | null;
}

interface LiveFacts {
  sent: number;
  errors: number;
  skipped: number;
  positions: number;
  pnlUsd: number;
  availableUsd: number | null;
  at: string | null;
}

interface CurvesResponse {
  riskPct: number;
  masterOn: boolean;
  bots: BotCurve[];
  live: Record<string, LiveFacts>;
}

/** Підсумок бота у власному вимірнику: «+12.30R» або «+4.21%». */
const own = (b: BotCurve) => `${signed(b.net, b.unit === "R" ? 2 : 2)}${b.unit}`;

/**
 * Крива накопиченого результату. Нуль — завжди на шкалі: без нього графік бота, який весь період
 * у мінусі, виглядав би як зростання.
 */
function CurveChart({ curve, height = 108 }: { curve: CurveDay[]; height?: number }) {
  const id = useId();
  const ref = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const W = 360;
  if (curve.length < 2) return null;
  const vals = curve.map((p0) => p0.v);
  const min = Math.min(0, ...vals);
  const max = Math.max(0, ...vals);
  const span = max - min || 1;
  const x = (i: number) => (i / (curve.length - 1)) * W;
  const y = (v: number) => 6 + ((max - v) / span) * (height - 12);
  const line = curve.map((p0, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p0.v).toFixed(1)}`).join(" ");
  const last = vals[vals.length - 1]!;
  const col = tone(last);
  const zero = y(0);
  const at = hover === null ? null : curve[hover]!;
  const pickAt = (clientX: number) => {
    const rect = ref.current?.getBoundingClientRect();
    if (!rect) return;
    setHover(Math.round(Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * (curve.length - 1)));
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <svg
        ref={ref}
        viewBox={`0 0 ${W} ${height}`}
        preserveAspectRatio="none"
        style={{ width: "100%", height, display: "block", touchAction: "pan-y" }}
        onMouseMove={(e) => pickAt(e.clientX)}
        onMouseLeave={() => setHover(null)}
        onTouchStart={(e) => pickAt(e.touches[0]!.clientX)}
        onTouchMove={(e) => pickAt(e.touches[0]!.clientX)}
        onTouchEnd={() => setHover(null)}
      >
        <defs>
          <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor={col} stopOpacity={0.3} />
            <stop offset="1" stopColor={col} stopOpacity={0} />
          </linearGradient>
        </defs>
        <path d={`${line} L${W} ${zero.toFixed(1)} L0 ${zero.toFixed(1)} Z`} fill={`url(#${id})`} />
        <line x1={0} x2={W} y1={zero} y2={zero} stroke={c.line} strokeWidth={1} strokeDasharray="4 4" />
        <path d={line} stroke={col} strokeWidth={2} fill="none" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        {at && <line x1={x(hover!)} x2={x(hover!)} y1={0} y2={height} stroke={c.dim} strokeWidth={1} />}
        {at && <circle cx={x(hover!)} cy={y(at.v)} r={3.5} fill={col} stroke={c.bg} strokeWidth={1.5} />}
      </svg>
      <div style={{ ...dim, ...num, fontSize: 12, minHeight: 16 }}>
        {at ? `${day(`${at.d}T00:00:00Z`)} · ${signed(at.v)}% капіталу${at.n ? ` · угод ${at.n}` : ""}` : `${curve.length} днів з результатом`}
      </div>
    </div>
  );
}

/** Картка одного бота: крива, підсумок і — для реальних — що пішло на біржу. */
function BotCurveCard({ b, facts, onOpen }: { b: BotCurve; facts?: LiveFacts; onOpen: () => void }) {
  const s = STRATEGY[b.mode];
  const empty = b.curve.length < 2;
  return (
    <section style={{ ...card, opacity: b.enabled ? 1 : 0.72, borderColor: b.netPct === 0 ? c.line : `${tone(b.netPct)}44` }} className="rise">
      <button
        type="button"
        className="press"
        onClick={onOpen}
        style={{ display: "flex", flexDirection: "column", gap: 6, border: 0, background: "transparent", color: c.ink, font: "inherit", padding: 0, cursor: "pointer", textAlign: "left" }}
      >
        <span style={{ display: "flex", alignItems: "baseline", gap: 8, width: "100%" }}>
          <span style={{ fontSize: 17, fontWeight: 700, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{b.name}</span>
          <span style={{ ...num, fontSize: 20, fontWeight: 800, color: tone(b.netPct) }}>{b.trades || b.days ? own(b) : "—"}</span>
        </span>
        <span style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Pill color={s.color}>{s.text}</Pill>
          {!b.enabled && <Pill color={c.faint}>вимкнений</Pill>}
          {b.live && <Pill color={b.live.status === "running" ? c.up : c.orange}>{`${EXCHANGE_NAME[b.live.exchange]}: ${STATUS_NAME[b.live.status]}`}</Pill>}
        </span>
      </button>

      {empty ? (
        <p style={{ ...dim, fontSize: 13 }}>За цей період бот не закрив жодної угоди.</p>
      ) : (
        <>
          <CurveChart curve={b.curve} />
          <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
            <Stat label="У % капіталу" value={`${signed(b.netPct)}%`} color={tone(b.netPct)} />
            <Stat label="Угод" value={String(b.trades)} sub={b.unit === "%" ? `${b.days} діб обліку` : undefined} />
            <Stat label="Просадка" value={`${b.drawdownPct ? signed(b.drawdownPct) : "0.00"}%`} color={b.drawdownPct ? c.down : c.dim} />
          </div>
        </>
      )}

      {facts && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingTop: 8, borderTop: `1px solid ${c.line}` }}>
          <p style={label}>На справжньому рахунку</p>
          <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
            <Stat label="Дій на біржу" value={String(facts.sent)} sub={facts.errors ? <span style={{ color: c.down }}>відмов {facts.errors}</span> : facts.skipped ? `пропущено ${facts.skipped}` : undefined} />
            <Stat label="Позицій" value={String(facts.positions)} sub={facts.positions ? <span style={{ color: tone(facts.pnlUsd) }}>{signed(facts.pnlUsd)}$</span> : undefined} />
            <Stat label="Вільно" value={facts.availableUsd === null ? "—" : `$${facts.availableUsd.toFixed(2)}`} sub={facts.at ? `крок ${time(facts.at)}` : undefined} />
          </div>
          <p style={{ ...dim, fontSize: 12 }}>
            Крива вище — паперова: шар реальної торгівлі лише повторює намір бота й власного обліку прибутку не веде. Реальний результат рахунку дивись на біржі.
          </p>
        </div>
      )}
    </section>
  );
}

/** Розділ «Статистика»: графіки по кожному боту. */
export function BotStats({ onOpenBot }: { onOpenBot: (id: string) => void }) {
  const desk = useDesk();
  const [period, setPeriod] = useState<Period>("30");
  const [data, setData] = useState<CurvesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setData(null);
    setError(null);
    api<CurvesResponse>(`/api/stats/bots?period=${period}`).then(setData, (e) => setError(String(e)));
  }, [period, desk]);

  const byResult = (a: BotCurve, b: BotCurve) => b.netPct - a.netPct;
  const has = (b: BotCurve) => b.trades > 0 || b.days > 0;
  // Боти без жодної закритої угоди не отримують картки: двадцять порожніх графіків ховали ті
  // кілька, заради яких сторінку відкривають. Їхні назви лишаються рядком унизу.
  const live = data?.bots.filter((b) => b.live).sort(byResult) ?? [];
  const paper = data?.bots.filter((b) => !b.live && has(b)).sort(byResult) ?? [];
  const idle = data?.bots.filter((b) => !b.live && !has(b)) ?? [];
  const traded = data?.bots.filter(has) ?? [];
  const wins = traded.filter((b) => b.netPct > 0).length;

  return (
    <>
      <section style={card}>
        <h2 style={h2}>Хто з них заробляє</h2>
        <p style={{ ...dim, fontSize: 13 }}>
          Крива — накопичений результат у % капіталу; R переведено ризиком на угоду ({data?.riskPct ?? 0.5}% на 1R). Число біля назви — у власному вимірнику бота. Порядок — від
          найкращого.
        </p>
        <Segmented options={PERIODS} value={period} onChange={setPeriod} />
        {data && (
          <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
            <Stat label="З результатом" value={String(traded.length)} sub={`усього ${data.bots.length}`} />
            <Stat label="У плюсі" value={String(wins)} color={wins ? c.up : c.dim} sub={`у мінусі ${traded.length - wins}`} />
            <Stat label="Реально торгують" value={String(live.length)} color={live.length ? (data.masterOn ? c.up : c.orange) : c.dim} sub={live.length ? (data.masterOn ? "вимикач увімкнено" : "вимикач вимкнено") : undefined} />
          </div>
        )}
      </section>

      {error && <section style={card}><p style={{ ...p, color: c.down }}>{error}</p></section>}
      {!data && !error && <section style={card}><Skeleton height={140} /></section>}

      {!!live.length && (
        <>
          <p style={{ ...label, paddingLeft: 4 }}>Торгують реальними грошима</p>
          {live.map((b) => (
            <BotCurveCard key={b.id} b={b} facts={data?.live[b.id]} onOpen={() => onOpenBot(b.id)} />
          ))}
        </>
      )}

      {!!paper.length && (
        <>
          <p style={{ ...label, paddingLeft: 4 }}>{live.length ? "Решта — лише на папері" : "Паперові боти"}</p>
          {paper.map((b) => (
            <BotCurveCard key={b.id} b={b} onOpen={() => onOpenBot(b.id)} />
          ))}
        </>
      )}

      {!!idle.length && (
        <section style={card}>
          <p style={label}>Без закритих угод за період</p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {idle.map((b) => (
              <button
                key={b.id}
                type="button"
                className="press"
                onClick={() => onOpenBot(b.id)}
                style={{ border: `1px solid ${c.line}`, background: "transparent", color: b.enabled ? c.dim : c.faint, borderRadius: 999, padding: "6px 12px", font: "600 13px Inter, system-ui, sans-serif" }}
              >
                {b.name}
              </button>
            ))}
          </div>
        </section>
      )}

      <Spend />
    </>
  );
}
