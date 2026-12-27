import { useEffect, useRef, useState } from "react";
import { api, c, card, coin, day, h2, num, signed, tone } from "./ui";

/**
 * Відповідь `/api/stats` у тій частині, яку читає застосунок. Решта полів (воронка фільтра,
 * розріз за сетапами, калібрування аналітика й скептика) лишається в рушії: екранів сигналів
 * у застосунку немає, тож дивитись їх можна лише через API.
 */
export interface Stats {
  spend: { monthUsd: number; budgetUsd: number | null; byPipeline: { pipeline: string; usd: number; calls: number }[] };
}

const PIPELINE: Record<string, string> = {
  news: "Сортувальник новин", analyst: "Аналітик", skeptic: "Скептик", pick: "Ідея скану",
  aim: "AI Momentum", ais: "AI Select", aiw: "AI Wide", event: "Підтвердження події", test: "Пробні виклики",
};

/** Порядок кольорів закріплений за конвеєром, а не за місцем у списку. */
const PIPELINE_COLOR: Record<string, string> = {
  news: "#3987E5", analyst: "#C98500", skeptic: "#D55181", pick: "#199E70",
  aim: "#D95926", ais: "#9085E9", aiw: "#2E9BB5", event: "#C2569C", test: "#E66767",
};

export function EquityCurve({ trades, title = "Крива результату", unit = "угод" }: { trades: { r: number; at: string; symbol: string }[]; title?: string; unit?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<SVGSVGElement>(null);
  if (trades.length < 2) return null;
  const pts = trades.reduce<number[]>((acc, t) => [...acc, (acc[acc.length - 1] ?? 0) + t.r], [0]);
  const W = 360;
  const H = 150;
  const min = Math.min(0, ...pts);
  const max = Math.max(0, ...pts);
  const span = max - min || 1;
  const x = (i: number) => (i / (pts.length - 1)) * W;
  const y = (v: number) => 8 + ((max - v) / span) * (H - 16);
  const line = pts.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(" ");
  // Найглибша просадка: від піку до мінімуму після нього.
  let peak = 0;
  let dd = 0;
  for (const v of pts) {
    peak = Math.max(peak, v);
    dd = Math.min(dd, v - peak);
  }
  const last = pts[pts.length - 1]!;
  const col = tone(last);
  const h = hover !== null && hover > 0 ? hover : null;
  const pick = (clientX: number) => {
    const rect = ref.current?.getBoundingClientRect();
    if (!rect) return;
    setHover(Math.round(Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * (pts.length - 1)));
  };
  return (
    <section style={card} className="rise">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
        <h2 style={h2}>{title}</h2>
        <span style={{ ...num, fontSize: 18, fontWeight: 700, color: col }}>{signed(last)}R</span>
      </div>
      <div style={{ ...num, fontSize: 12, color: c.dim, minHeight: 18 }}>
        {h !== null ? (
          <>
            {unit === "угод" ? "Угода" : "Ідея"} {h}: {coin(trades[h - 1]!.symbol)} <span style={{ color: tone(trades[h - 1]!.r), fontWeight: 600 }}>{signed(trades[h - 1]!.r)}R</span> · разом{" "}
            <span style={{ color: tone(pts[h]!), fontWeight: 600 }}>{signed(pts[h]!)}R</span> · {day(trades[h - 1]!.at)}
          </>
        ) : (
          <>Найбільша просадка <span style={{ color: c.down, fontWeight: 600 }}>{signed(dd)}R</span> · {trades.length} {unit}</>
        )}
      </div>
      <svg
        ref={ref}
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        style={{ display: "block", touchAction: "pan-y" }}
        role="img"
        aria-label={`${title}: ${signed(last)}R за ${trades.length} ${unit}`}
        onPointerDown={(e) => pick(e.clientX)}
        onPointerMove={(e) => (e.pointerType === "mouse" || e.buttons ? pick(e.clientX) : undefined)}
        onPointerLeave={() => setHover(null)}
      >
        <defs>
          <linearGradient id="eq" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor={col} stopOpacity={0.3} />
            <stop offset="1" stopColor={col} stopOpacity={0} />
          </linearGradient>
        </defs>
        <line x1={0} x2={W} y1={y(0)} y2={y(0)} stroke={c.faint} strokeDasharray="3 3" />
        <text x={W - 2} y={y(0) - 4} fontSize={9} fill={c.faint} textAnchor="end">0R</text>
        <path d={`${line} L${W} ${y(0)} L0 ${y(0)} Z`} fill="url(#eq)" />
        <path d={line} stroke={col} strokeWidth={2} fill="none" strokeLinejoin="round" />
        {pts.slice(1).map((v, i) => (
          <circle key={i} cx={x(i + 1)} cy={y(v)} r={2} fill={tone(trades[i]!.r)} />
        ))}
        {h !== null && (
          <g pointerEvents="none">
            <line x1={x(h)} x2={x(h)} y1={0} y2={H} stroke={c.ink} strokeOpacity={0.5} />
            <circle cx={x(h)} cy={y(pts[h]!)} r={5} fill={col} stroke={c.ink} strokeWidth={2} />
          </g>
        )}
      </svg>
    </section>
  );
}

/** Витрати на моделі за поточний місяць: картка вкладки «Статистика». */
export function SpendCard({ spend }: { spend: Stats["spend"] }) {
  const total = spend.byPipeline.reduce((a, x) => a + x.usd, 0);
  return (
    <section style={card}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
        <h2 style={h2}>Витрати цього місяця</h2>
        <span style={{ ...num, fontWeight: 700 }}>
          ${spend.monthUsd.toFixed(2)}
          {spend.budgetUsd !== null && <span style={{ color: c.dim, fontWeight: 400 }}> із ${spend.budgetUsd}</span>}
        </span>
      </div>
      {spend.budgetUsd !== null && (
        <div style={{ display: "flex", height: 12, borderRadius: 6, overflow: "hidden", background: c.line, gap: 2 }} role="img" aria-label="Витрати за конвеєрами від бюджету">
          {spend.byPipeline.map((x) => (
            <div key={x.pipeline} title={`${PIPELINE[x.pipeline] ?? x.pipeline}: $${x.usd.toFixed(3)}`} style={{ width: `${(x.usd / spend.budgetUsd!) * 100}%`, background: PIPELINE_COLOR[x.pipeline] ?? c.dim }} />
          ))}
        </div>
      )}
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {spend.byPipeline.map((x) => (
          <div key={x.pipeline} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            <span aria-hidden style={{ width: 10, height: 10, borderRadius: 3, background: PIPELINE_COLOR[x.pipeline] ?? c.dim }} />
            <span style={{ flex: 1, minWidth: 0 }}>{PIPELINE[x.pipeline] ?? x.pipeline}</span>
            <span style={{ fontSize: 12, color: c.dim }}>{x.calls} викл.</span>
            <span style={{ ...num, width: 60, textAlign: "right" }}>${x.usd.toFixed(3)}</span>
            <span style={{ ...num, width: 36, textAlign: "right", color: c.dim, fontSize: 12 }}>{total ? Math.round((x.usd / total) * 100) : 0}%</span>
          </div>
        ))}
      </div>
    </section>
  );
}

/**
 * Витрати на моделі окремою карткою: вкладка «Статистика» показує облік ідей, а під ним — скільки це коштує.
 * Період не потрібен: `spend.monthUsd` завжди про поточний місяць.
 */
export function Spend() {
  const [spend, setSpend] = useState<Stats["spend"] | null>(null);
  useEffect(() => {
    api<Stats>("/api/stats?period=30").then(
      (d) => setSpend(d.spend),
      () => setSpend(null),
    );
  }, []);
  if (!spend) return null;
  return <SpendCard spend={spend} />;
}
