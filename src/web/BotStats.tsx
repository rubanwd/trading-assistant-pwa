import { useEffect, useMemo, useRef, useState } from "react";
import type { BotMode } from "../shared/bots";
import { EXCHANGE_NAME, type LiveExchange, type LiveStatus } from "../shared/live";
import { Spend } from "./Stats";
import { api, c, card, day, dim, h2, label, num, p, signed, tone, useDesk } from "./ui";
import { Pill, Segmented, Skeleton, Stat } from "./viz";

/**
 * Розділ «Статистика»: один спільний графік, на якому криві всіх ботів поруч.
 *
 * Чому спільний графік, а не картка на бота. Картки на кожного бота повторювали розділ «Боти» — ті самі назви й ті самі числа, лише в іншому
 * порядку. Питання, на яке не відповідав жоден з двох розділів, — співвідношення: хто з ким іде поруч, хто тягне вниз і чи не роблять усі боти
 * одну й ту саму ставку (у родини асистента, наприклад, збиткові місяці спільні). Це видно лише тоді, коли криві накладені одна на одну.
 *
 * Шкала — % капіталу: боти в R переведені ризиком на угоду, боти у відсотках показані як є. Інакше їх не накласти на одну вісь.
 */

type Period = "7" | "30" | "90" | "all";
const PERIODS: [Period, string][] = [
  ["7", "7 днів"],
  ["30", "30 днів"],
  ["90", "90 днів"],
  ["all", "Увесь час"],
];

/**
 * Кольори ліній: вісім слотів у постійному порядку. Перевірено валідатором на поверхні картки (#151A22) — усі вісім проходять смугу яскравості,
 * поріг насиченості, роздільність для дальтонізму (найгірша сусідня пара ΔE 10.1) і контраст 3:1 до фону. Порядок не міняти й не продовжувати:
 * дев'ятого кольору немає навмисно, тому й ліній на графіку не більше восьми — більше однаково не розрізнити.
 */
const SERIES = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"] as const;
const MAX_LINES = SERIES.length;
/** Скільки ліній увімкнено одразу: найприбутковіші за період. */
const DEFAULT_LINES = 5;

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

interface CurvesResponse {
  riskPct: number;
  masterOn: boolean;
  bots: BotCurve[];
  live: Record<string, { sent: number; errors: number; positions: number; pnlUsd: number }>;
}

/** Чи має бот за цей період хоч щось закрите. */
const has = (b: BotCurve) => b.trades > 0 || b.days > 0;
/** Підсумок бота у власному вимірнику: «+12.30R» або «+4.21%». */
const own = (b: BotCurve) => `${signed(b.net)}${b.unit}`;

/** Спільна вісь днів: усі дати, на яких хоч у когось із показаних є результат, по порядку. */
function axisDays(bots: BotCurve[]): string[] {
  const set = new Set<string>();
  for (const b of bots) for (const pt of b.curve) set.add(pt.d);
  return [...set].sort();
}

/**
 * Крива бота на спільній осі. До першої своєї угоди бот стоїть на нулі, між угодами тримає попереднє значення:
 * день без угоди — це не падіння в нуль, а відсутність зміни.
 */
function onAxis(b: BotCurve, days: string[]): number[] {
  const byDay = new Map(b.curve.map((pt) => [pt.d, pt.v]));
  let last = 0;
  return days.map((d) => {
    const v = byDay.get(d);
    if (v !== undefined) last = v;
    return last;
  });
}

interface Line {
  bot: BotCurve;
  color: string;
  values: number[];
}

/** Спільний графік: по лінії на бота, нуль завжди на шкалі, дотик показує значення всіх ліній того дня. */
function MultiChart({ days, lines }: { days: string[]; lines: Line[] }) {
  const ref = useRef<SVGSVGElement>(null);
  const [at, setAt] = useState<number | null>(null);
  const W = 360;
  const H = 190;
  const all = lines.flatMap((l) => l.values);
  const min = Math.min(0, ...all);
  const max = Math.max(0, ...all);
  const span = max - min || 1;
  const x = (i: number) => (days.length < 2 ? W / 2 : (i / (days.length - 1)) * W);
  const y = (v: number) => 8 + ((max - v) / span) * (H - 16);
  const zero = y(0);
  const pick = (clientX: number) => {
    const rect = ref.current?.getBoundingClientRect();
    if (!rect) return;
    setAt(Math.round(Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * (days.length - 1)));
  };
  // У підказці боти йдуть від найкращого на цей день: так видно, хто кого обганяє саме тут.
  const rows = at === null ? [] : lines.map((l) => ({ l, v: l.values[at] ?? 0 })).sort((a, b) => b.v - a.v);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ position: "relative" }}>
        <svg
          ref={ref}
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          style={{ width: "100%", height: H, display: "block", touchAction: "pan-y" }}
          onMouseMove={(e) => pick(e.clientX)}
          onMouseLeave={() => setAt(null)}
          onTouchStart={(e) => pick(e.touches[0]!.clientX)}
          onTouchMove={(e) => pick(e.touches[0]!.clientX)}
          onTouchEnd={() => setAt(null)}
        >
          <line x1={0} x2={W} y1={zero} y2={zero} stroke={c.line} strokeWidth={1} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
          {at !== null && <line x1={x(at)} x2={x(at)} y1={0} y2={H} stroke={c.faint} strokeWidth={1} vectorEffect="non-scaling-stroke" />}
          {lines.map((l) => (
            <path
              key={l.bot.id}
              d={l.values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(" ")}
              stroke={l.color}
              strokeWidth={2}
              fill="none"
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {at !== null &&
            lines.map((l) => (
              <circle key={l.bot.id} cx={x(at)} cy={y(l.values[at] ?? 0)} r={3.5} fill={l.color} stroke={c.card} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
            ))}
        </svg>
        <span style={{ ...dim, ...num, fontSize: 11, position: "absolute", top: 0, right: 0, pointerEvents: "none" }}>{signed(max, 1)}%</span>
        <span style={{ ...dim, ...num, fontSize: 11, position: "absolute", bottom: 0, right: 0, pointerEvents: "none" }}>{signed(min, 1)}%</span>
      </div>

      {at === null ? (
        <div style={{ display: "flex", justifyContent: "space-between", ...dim, ...num, fontSize: 11 }}>
          <span>{days.length ? day(`${days[0]}T00:00:00Z`) : ""}</span>
          <span>{days.length ? day(`${days[days.length - 1]}T00:00:00Z`) : ""}</span>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <span style={{ ...dim, ...num, fontSize: 11 }}>{day(`${days[at]}T00:00:00Z`)}</span>
          {rows.map(({ l, v }) => (
            <span key={l.bot.id} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
              <span aria-hidden style={{ width: 8, height: 8, borderRadius: 2, background: l.color, flex: "0 0 auto" }} />
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: c.dim }}>{l.bot.name}</span>
              <span style={{ ...num, color: tone(v), fontWeight: 600 }}>{signed(v)}%</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** Рядок бота під графіком: вмикає й вимикає його лінію, показує підсумок за період. */
function LegendRow({ b, color, onToggle }: { b: BotCurve; color: string | null; onToggle: () => void }) {
  return (
    <button
      type="button"
      className="press"
      onClick={onToggle}
      aria-pressed={color !== null}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        width: "100%",
        minHeight: 44,
        border: 0,
        borderRadius: 10,
        background: color ? `${color}14` : "transparent",
        color: c.ink,
        padding: "6px 8px",
        font: "600 14px Inter, system-ui, sans-serif",
        textAlign: "left",
        cursor: "pointer",
      }}
    >
      <span aria-hidden style={{ width: 14, height: 14, borderRadius: 4, flex: "0 0 auto", background: color ?? "transparent", border: `1.5px solid ${color ?? c.faint}` }} />
      <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: b.enabled ? c.ink : c.dim }}>
        {b.name}
        {b.live && <span style={{ color: c.up, fontWeight: 700 }}> ●</span>}
      </span>
      <span style={{ ...num, fontSize: 12, color: c.faint, width: 46, textAlign: "right" }}>{b.trades > 0 ? `${b.trades}×` : `${b.days} дн.`}</span>
      <span style={{ ...num, fontWeight: 700, color: tone(b.netPct), width: 72, textAlign: "right" }}>{own(b)}</span>
    </button>
  );
}

/** Розділ «Статистика». */
export function BotStats() {
  const desk = useDesk();
  const [period, setPeriod] = useState<Period>("30");
  const [data, setData] = useState<CurvesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Слот кольору на бота. Ключ — бот, а не його місце в списку: вимикання сусіда не перефарбовує решту, і бот лишається того самого кольору,
  // поки його лінія ввімкнена.
  const [slots, setSlots] = useState<Record<string, number>>({});
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    setData(null);
    setError(null);
    setNote(null);
    api<CurvesResponse>(`/api/stats/bots?period=${period}`).then(
      (d) => {
        setData(d);
        const top = [...d.bots.filter(has)].sort((a, b) => b.netPct - a.netPct).slice(0, DEFAULT_LINES);
        setSlots(Object.fromEntries(top.map((b, i) => [b.id, i])));
      },
      (e) => setError(String(e)),
    );
  }, [period, desk]);

  const sorted = useMemo(() => [...(data?.bots ?? [])].sort((a, b) => b.netPct - a.netPct), [data]);
  const traded = sorted.filter(has);
  const idle = sorted.filter((b) => !has(b));
  const shown = traded.filter((b) => slots[b.id] !== undefined);
  const days = axisDays(shown);
  const lines: Line[] = shown.map((b) => ({ bot: b, color: SERIES[slots[b.id]!]!, values: onAxis(b, days) }));
  const liveShown = shown.filter((b) => b.live);
  const wins = traded.filter((b) => b.netPct > 0).length;
  const liveCount = sorted.filter((b) => b.live).length;

  const toggle = (id: string) => {
    setNote(null);
    setSlots((prev) => {
      if (prev[id] !== undefined) {
        const { [id]: _off, ...rest } = prev;
        return rest;
      }
      const used = new Set(Object.values(prev));
      const free = SERIES.findIndex((_, i) => !used.has(i));
      if (free < 0) {
        setNote(`Більше за ${MAX_LINES} ліній на одному графіку вже не розрізнити: вимкни якусь, щоб додати цю.`);
        return prev;
      }
      return { ...prev, [id]: free };
    });
  };

  return (
    <>
      <section style={card}>
        <h2 style={h2}>Криві ботів поруч</h2>
        <p style={{ ...dim, fontSize: 13 }}>
          Накопичений результат у % капіталу: боти в R переведені ризиком на угоду ({data?.riskPct ?? 0.5}% на 1R), боти у відсотках показані як є. Увімкнені п'ять
          найприбутковіших за період — будь-якого бота можна додати або прибрати в списку під графіком. ● позначає того, хто торгує реальними грошима.
        </p>
        <Segmented options={PERIODS} value={period} onChange={setPeriod} />
        {data && (
          <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
            <Stat label="З результатом" value={String(traded.length)} sub={`усього ${data.bots.length}`} />
            <Stat label="У плюсі" value={String(wins)} color={wins ? c.up : c.dim} sub={`у мінусі ${traded.length - wins}`} />
            <Stat
              label="Реально торгують"
              value={String(liveCount)}
              color={liveCount ? (data.masterOn ? c.up : c.orange) : c.dim}
              sub={liveCount ? (data.masterOn ? "вимикач увімкнено" : "вимикач вимкнено") : undefined}
            />
          </div>
        )}
      </section>

      {error && (
        <section style={card}>
          <p style={{ ...p, color: c.down }}>{error}</p>
        </section>
      )}
      {!data && !error && (
        <section style={card}>
          <Skeleton height={190} />
        </section>
      )}

      {data && (
        <section style={card} className="rise">
          {days.length < 2 ? (
            <p style={{ ...dim, fontSize: 13 }}>За цей період закритих угод майже немає — графіку нема з чого будуватись. Візьми довший період.</p>
          ) : (
            <MultiChart days={days} lines={lines} />
          )}
          {note && <p style={{ ...dim, fontSize: 12, color: c.orange }}>{note}</p>}
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            {traded.map((b) => (
              <LegendRow key={b.id} b={b} color={slots[b.id] !== undefined ? SERIES[slots[b.id]!]! : null} onToggle={() => toggle(b.id)} />
            ))}
          </div>
          {idle.length > 0 && (
            <p style={{ ...dim, fontSize: 12 }}>
              <span style={{ color: c.faint }}>Без закритих угод за період: </span>
              {idle.map((b) => b.name).join(" · ")}
            </p>
          )}
          <p style={{ ...dim, fontSize: 12 }}>Біля назви — підсумок у власному вимірнику бота (R або % капіталу) і кількість закритих угод; на графіку всі зведені до % капіталу.</p>
        </section>
      )}

      {liveShown.length > 0 && (
        <section style={card}>
          <p style={label}>Про реальні гроші</p>
          <p style={{ ...dim, fontSize: 13 }}>
            Криві тут паперові в усіх, зокрема в тих, хто торгує реально: шар реальної торгівлі лише повторює намір бота й власного обліку прибутку не веде. Що саме пішло на
            рахунок — у розділі «Трейдінг».
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {liveShown.map((b) => (
              <Pill key={b.id} color={c.up}>{`${b.name} · ${EXCHANGE_NAME[b.live!.exchange]} · дій ${data?.live[b.id]?.sent ?? 0}`}</Pill>
            ))}
          </div>
        </section>
      )}

      <Spend />
    </>
  );
}
