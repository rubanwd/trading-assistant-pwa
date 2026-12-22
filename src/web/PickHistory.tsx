import { useEffect, useState } from "react";
import { fmtPrice } from "./live";
import { PickReasons, SIDE, VERDICT, distPct, type Idea, type PickGroup, type Side, type Status } from "./Pick";
import { EquityCurve } from "./Stats";
import { api, c, card, coin, day, dim, h2, label, num, p, pct, secondary, signed, time, tone } from "./ui";
import { Pill, Ring, Segmented, Skeleton, Stat } from "./viz";

type Verdict = Idea["verdict"];
type Outcome = "win" | "loss" | "open" | "none";
interface Row {
  id: number;
  created_at: string;
  symbol: string;
  side: Side;
  entry_kind: "market" | "pullback";
  entry: number;
  stop: number;
  target: number;
  score: number;
  verdict: Verdict;
  probability: number | null;
  status: Status;
  result_r: number | null;
  resolved_at: string | null;
  repeats: number;
  outcome: Outcome;
  /** R після комісій. */
  net_r: number | null;
  /** Чи пройшла ціна +1R до закриття; null у відкритих, без входу та в ідеях до міграції 0019. */
  hit?: number | null;
  rules_version?: number | null;
  pick_style?: string | null;
  min_rsi_1h?: number | null;
}
interface Summary {
  all: PickGroup;
  byVerdict: Record<Verdict, PickGroup>;
  bySide: Record<Side, PickGroup>;
  byEntry: Record<"market" | "pullback", PickGroup>;
  calibration: { n: number; predicted: number | null; actual: number | null; anchor: number; hitAnchor: number };
}
interface Response { from: string | null; summary: Summary; picks: Row[] }

type Period = "all" | "30" | "7";
type Filter = "all" | Verdict;
const PERIODS: [Period, string][] = [["all", "Увесь час"], ["30", "30 днів"], ["7", "7 днів"]];
/** Перший — те, що система справді показувала; «усі разом» домішує тінь і для оцінки системи не годиться. */
const FILTERS: [Filter, string][] = [["pick", "Вибір ШІ"], ["pass", "Тінь"], ["none", "Лише ТА"], ["all", "Усі разом"]];
const FILTER_NOTE: Record<Filter, string> = {
  pick: "Ідеї, які система справді показала: агент вибрав один із варіантів коду. Саме за цим числом її й оцінюють.",
  pass: "Тінь: агент радив не входити, такої ідеї на екрані не було. Мінус тут — доказ, що фільтр працює, а не збиток.",
  none: "Модель не відповіла (стеля витрат або збій): лишився чистий технічний аналіз.",
  all: "Вибір ШІ разом із тінню відхилених варіантів. Це діагностика: оцінювати систему за цим підсумком не можна.",
};

const OUTCOME: Record<Outcome, { text: string; icon: string; color: string }> = {
  win: { text: "у плюсі", icon: "✓", color: c.up },
  loss: { text: "у мінусі", icon: "✗", color: c.down },
  open: { text: "відкрита", icon: "◷", color: c.blue },
  none: { text: "без входу", icon: "–", color: c.faint },
};
/** Чим закрилась ідея: ціль, стоп чи час. */
const HOW: Partial<Record<Status, string>> = { target: "ціль", stop: "стоп", expired: "за часом" };

/** Рядок групи: частка підтверджених смужкою і результат після комісій. */
function GroupLine({ name, g }: { name: string; g: PickGroup }) {
  const closed = g.wins + g.losses;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 5, padding: "8px 0", borderBottom: `1px solid ${c.line}` }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 14 }}>
        <span style={{ fontWeight: 600 }}>{name}</span>
        <span style={{ ...num, fontWeight: 700, color: closed ? tone(g.totalR) : c.dim }}>{closed ? `${signed(g.totalR)}R` : "—"}</span>
      </div>
      {closed > 0 ? (
        <>
          <div style={{ display: "flex", height: 6, borderRadius: 3, overflow: "hidden", gap: 2 }} aria-hidden>
            {g.wins > 0 && <div style={{ width: `${(g.wins / closed) * 100}%`, background: c.up }} />}
            {g.losses > 0 && <div style={{ flex: 1, background: `${c.down}AA` }} />}
          </div>
          <span style={{ ...num, fontSize: 12, color: c.dim }}>
            ціль {g.target} · ✓ {g.wins} · ✗ {g.losses} · {pct(g.winRate)} у плюсі · середнє {g.avgR === null ? "—" : `${signed(g.avgR)}R`}
            {g.unfilled > 0 ? ` · без входу ${g.unfilled}` : ""}
          </span>
        </>
      ) : (
        <span style={{ fontSize: 12, color: c.dim }}>{g.ideas ? `${g.ideas} ідей, жодна ще не закрилась` : "ідей немає"}</span>
      )}
    </div>
  );
}

/**
 * Підсумок групи. Головне число — частка ідей, що дійшли до цілі: «у плюсі» роздуте закриттями за часом
 * у дрібному плюсі, тож окремим рядком показано, скільки з результату зробили саме влучання в ціль.
 */
function SummaryCard({ s, filter }: { s: Summary; filter: Filter }) {
  const g = s.all;
  const closed = g.wins + g.losses;
  const cal = s.calibration;
  const timeWins = g.wins - g.target;
  const timeLosses = g.losses - g.stop;
  const rest = closed - g.target;
  return (
    <section style={card} className="rise">
      <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
        <Ring value={g.targetRate} size={88} stroke={8} color={c.up} track={closed ? `${c.down}88` : c.line} label="частка ідей, що дійшли до цілі">
          <span style={{ ...num, fontSize: 20, fontWeight: 700 }}>{pct(g.targetRate)}</span>
          <span style={{ fontSize: 9, color: c.dim }}>дійшли до цілі</span>
        </Ring>
        <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
          <span style={{ ...num, fontSize: 26, fontWeight: 700, color: closed ? tone(g.totalR) : c.dim }}>{closed ? `${signed(g.totalR)}R` : "—"}</span>
          <span style={{ fontSize: 12, color: c.dim }}>
            разом після комісій · {closed} закритих із {g.ideas} ідей
          </span>
        </div>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10 }}>
        <Stat label="Ціль" value={String(g.target)} color={c.up} sub={g.target ? `${signed(g.targetR)}R` : "жодна не дійшла"} />
        <Stat label="Стоп" value={String(g.stop)} color={c.down} />
        <Stat label="За часом" value={String(timeWins + timeLosses)} sub={`${timeWins} у плюсі · ${timeLosses} у мінусі`} />
        <Stat
          label="Пройшли +1R"
          value={g.hitRate === null ? "—" : pct(g.hitRate)}
          color={g.hitRate === null ? undefined : g.hitRate >= cal.hitAnchor ? c.up : c.orange}
          sub={g.hitKnown ? `${g.hits} з ${g.hitKnown} · у бектесті ${pct(cal.hitAnchor)}` : "у старих ідеях не рахувалось"}
        />
        <Stat label="Середнє" value={g.avgR === null ? "—" : `${signed(g.avgR)}R`} color={g.avgR === null ? undefined : tone(g.avgR)} sub="на закриту ідею" />
        <Stat label="Без входу" value={String(g.unfilled)} sub="лімітка не спрацювала" />
        <Stat label="Відкриті" value={String(g.open)} color={c.blue} />
        <Stat label="Ідей" value={String(g.ideas)} sub="без повторів" />
      </div>
      {closed > 0 && (
        <p style={{ ...dim, fontSize: 12 }}>
          У плюсі закрились {g.wins} зі {closed} ({pct(g.winRate)}), але {timeWins} з них — закриття за часом, а не ціль: частка «у плюсі» сама по собі нічого
          не доводить. До цілі доходить {pct(g.targetRate)} ідей, у бектесті за три роки — {pct(cal.anchor)}.
        </p>
      )}
      {closed > 0 && g.target > 0 && (
        <p style={{ ...dim, fontSize: 12 }}>
          Влучання в ціль дали <b style={{ color: tone(g.targetR) }}>{signed(g.targetR)}R</b>, решта {rest} закритих ідей —{" "}
          <b style={{ color: tone(g.restR) }}>{signed(g.restR)}R</b>. Якщо весь плюс тримається на кількох цілях, переваги ще немає.
        </p>
      )}
      {(filter === "all" || filter === "pick") && cal.n > 0 && cal.predicted !== null && cal.actual !== null && (
        <p style={{ ...dim, fontSize: 12 }}>
          Чесність ШІ: у середньому обіцяв <b style={{ color: c.violet }}>{pct(cal.predicted)}</b> на ціль, дійшло до цілі{" "}
          <b style={{ color: cal.actual >= cal.predicted ? c.up : c.orange }}>{pct(cal.actual)}</b> ({cal.n} закритих ідей ШІ). Шкала агента прив'язана до
          базової частоти {pct(cal.anchor)}.
        </p>
      )}
    </section>
  );
}

function Breakdown({ s, filter }: { s: Summary; filter: Filter }) {
  const long = s.bySide.long.wins + s.bySide.long.losses;
  const short = s.bySide.short.wins + s.bySide.short.losses;
  // Коли майже всі угоди в один бік, розріз за напрямком описує ринок періоду, а не перевагу системи.
  const oneSided = long + short >= 20 && Math.min(long, short) / (long + short) < 0.1;
  return (
    <section style={card}>
      <h2 style={h2}>Розріз</h2>
      {filter === "all" && (
        <>
          <span style={{ ...label, marginTop: 4 }}>Хто вибрав</span>
          <GroupLine name="Вибір ШІ" g={s.byVerdict.pick} />
          <GroupLine name="Тінь: ШІ радив чекати" g={s.byVerdict.pass} />
          <GroupLine name="Лише технічний аналіз" g={s.byVerdict.none} />
          <p style={{ ...dim, fontSize: 12 }}>
            Тінь ніколи не публікувалась як ідея: це найкращий за балом варіант, від якого агент відмовився. Її мінус — міра користі агента, а не збиток
            системи; у підсумку «усі разом» він просто з'їдає результат вибору ШІ.
          </p>
        </>
      )}
      <span style={{ ...label, marginTop: 4 }}>Напрямок</span>
      <GroupLine name="▲ Лонг" g={s.bySide.long} />
      <GroupLine name="▼ Шорт" g={s.bySide.short} />
      {oneSided && (
        <p style={{ ...dim, fontSize: 12, color: c.orange }}>
          Майже всі ідеї в один бік: це зліпок ринку за період, а не доведена перевага. Поки не буде угод в обидва боки, результат перевіряє лише один режим.
        </p>
      )}
      <span style={{ ...label, marginTop: 4 }}>Вхід</span>
      <GroupLine name="За ринком" g={s.byEntry.market} />
      <GroupLine name="Лімітка на відкаті" g={s.byEntry.pullback} />
      <p style={{ ...dim, fontSize: 12 }}>
        Порівнювати ці два рядки навпростець не можна: невиконані лімітки в R не рахуються, а з увімкненим фільтром імпульсу лімітка взагалі не пропонується —
        тож у рядках різні періоди й різні правила. У бектесті за 3 роки вхід за ринком був кращим.
      </p>
    </section>
  );
}

/** Рядок ідеї: торкнись, щоб побачити пояснення ШІ й ознаки балу. */
function IdeaRow({ r }: { r: Row }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<Idea | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toggle = () => {
    setOpen(!open);
    if (!detail && !open) api<Idea>(`/api/picks/${r.id}`).then(setDetail, (e) => setError(String(e)));
  };
  const o = OUTCOME[r.outcome];
  const side = SIDE[r.side];
  const v = VERDICT[r.verdict];
  return (
    <div style={{ borderBottom: `1px solid ${c.line}` }}>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        style={{ width: "100%", background: "none", border: 0, color: c.ink, font: "inherit", textAlign: "left", padding: "10px 0", display: "flex", flexDirection: "column", gap: 4, cursor: "pointer" }}
      >
        <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <span style={{ ...num, fontSize: 12, color: c.dim, flex: "none" }}>{time(r.created_at)}</span>
          <span style={{ fontWeight: 700, fontSize: 15 }}>{coin(r.symbol)}</span>
          <span style={{ color: side.color, fontSize: 13, fontWeight: 600, whiteSpace: "nowrap" }}>
            {side.icon} {side.text}
          </span>
          <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 6, flex: "none" }}>
            <Pill color={o.color} style={{ fontSize: 11 }}>
              {o.icon} {o.text}
            </Pill>
            {r.net_r !== null && <span style={{ ...num, fontWeight: 700, fontSize: 14, color: tone(r.net_r), minWidth: 52, textAlign: "right" }}>{signed(r.net_r)}R</span>}
          </span>
        </span>
        <span style={{ ...num, fontSize: 12, color: c.dim, display: "flex", flexWrap: "wrap", gap: "2px 10px" }}>
          <span>
            {r.entry_kind === "market" ? "ринок" : "лімітка"} <span style={{ color: c.blue }}>{fmtPrice(r.entry)}</span>
          </span>
          <span>
            стоп <span style={{ color: c.down }}>{fmtPrice(r.stop)}</span>
          </span>
          <span>
            ціль <span style={{ color: c.up }}>{fmtPrice(r.target)}</span>
          </span>
          {HOW[r.status] && <span>закрита: {HOW[r.status]}{r.resolved_at ? ` ${day(r.resolved_at)} ${time(r.resolved_at)}` : ""}</span>}
          {r.hit !== null && r.hit !== undefined && <span style={{ color: r.hit ? c.up : c.dim }}>{r.hit ? "пройшла +1R" : "не дійшла до +1R"}</span>}
        </span>
        <span style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", fontSize: 11, color: c.dim }}>
          <span style={{ color: v.color }}>{v.text}</span>
          {r.probability !== null && <span>· ШІ {pct(r.probability)}</span>}
          <span>· бал {r.score}</span>
          {r.repeats > 0 && <span>· повторювалась ще {r.repeats}×</span>}
          <span style={{ marginLeft: "auto", color: c.blue }}>{open ? "▴" : "▾"}</span>
        </span>
      </button>
      {open && (
        <div style={{ padding: "0 0 12px" }}>
          {error ? (
            <p style={{ ...dim, color: c.orange }}>{error}</p>
          ) : !detail ? (
            <Skeleton height={80} />
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <span style={{ ...num, fontSize: 12, color: c.dim }}>
                Ціна в момент ідеї {fmtPrice(detail.price)} · стоп {Math.abs(distPct(r.entry, r.stop)).toFixed(2)}% · ціль {Math.abs(distPct(r.entry, r.target)).toFixed(2)}% · горизонт {detail.horizon_hours} год
                {r.result_r !== null && r.net_r !== null ? ` · ${signed(r.result_r)}R до комісій` : ""}
                {r.rules_version ? ` · правила v${r.rules_version}` : ""}
                {r.pick_style ? ` · стиль ${r.pick_style}` : ""}
                {r.min_rsi_1h ? ` · RSI 1h ≥ ${r.min_rsi_1h}` : ""}
              </span>
              {detail.body.ai?.summary && <p style={{ ...p, fontSize: 14, fontWeight: 600 }}>{detail.body.ai.summary}</p>}
              {detail.body.note && <p style={{ ...dim, fontSize: 12, color: c.orange }}>{detail.body.note}</p>}
              <PickReasons pick={detail} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Ідеї, згруповані за днем, від нових. */
function IdeaList({ rows }: { rows: Row[] }) {
  const [limit, setLimit] = useState(40);
  const shown = rows.slice(0, limit);
  const days: { day: string; rows: Row[] }[] = [];
  for (const r of shown) {
    const d = day(r.created_at);
    const last = days[days.length - 1];
    if (last?.day === d) last.rows.push(r);
    else days.push({ day: d, rows: [r] });
  }
  return (
    <section style={card}>
      <h2 style={h2}>Усі ідеї</h2>
      {!rows.length && <p style={dim}>За цей період ідей немає.</p>}
      {days.map((d) => (
        <div key={d.day} style={{ display: "flex", flexDirection: "column" }}>
          <span style={{ ...label, paddingTop: 8 }}>{d.day}</span>
          {d.rows.map((r) => (
            <IdeaRow key={r.id} r={r} />
          ))}
        </div>
      ))}
      {rows.length > limit && (
        <button type="button" className="press" onClick={() => setLimit(limit + 40)} style={secondary}>
          Показати ще ({rows.length - limit})
        </button>
      )}
    </section>
  );
}

/**
 * Історія й облік ідей скану: кожна рекомендація з результатом, підсумки, розріз і крива результату.
 * Результат рахує код за свічками 1h; R — після комісій.
 */
export function PickHistory({ onBack, bot = "ai", botName }: { onBack?: () => void; bot?: string; botName?: string }) {
  const [period, setPeriod] = useState<Period>("all");
  // Стартово лише вибір ШІ: «усі разом» домішує тінь відхилених варіантів і занижує підсумок системи.
  const [filter, setFilter] = useState<Filter>("pick");
  const [data, setData] = useState<Response | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setData(null);
    api<Response>(`/api/picks?period=${period}&verdict=${filter}&bot=${bot}`).then(
      (d) => {
        setData(d);
        setError(null);
      },
      (e) => setError(String(e)),
    );
  }, [period, filter, bot]);
  const curve = (data?.picks ?? [])
    .filter((r) => r.net_r !== null)
    .map((r) => ({ r: r.net_r!, at: r.resolved_at ?? r.created_at, symbol: r.symbol }))
    .sort((a, b) => a.at.localeCompare(b.at));
  return (
    <>
      {onBack && (
        <button type="button" style={{ ...secondary, alignSelf: "flex-start" }} onClick={onBack}>
          ← Назад
        </button>
      )}
      {botName && <h2 style={h2}>{botName}: історія ідей</h2>}
      <p style={{ ...p, color: c.dim }}>
        Кожна ідея скану з результатом. Ціль — ціна дійшла до цілі раніше за стоп; за часом — ідея закрилась після горизонту з тим, що було. «У плюсі» означає
        лише плюс після комісій і включає дрібні закриття за часом, тож влучність дивись за часткою цілі й подією +1R. Результат рахує код за свічками 1h,
        R — після комісій. Повтори тієї самої ідеї в наступних сканах окремо не рахуються.
      </p>
      <Segmented options={PERIODS} value={period} onChange={setPeriod} />
      <Segmented options={FILTERS} value={filter} onChange={setFilter} size="sm" />
      <p style={{ ...dim, fontSize: 12, marginTop: -4 }}>{FILTER_NOTE[filter]}</p>
      {error && <p style={{ ...p, color: c.orange }}>{error}</p>}
      {!data && !error && (
        <>
          <Skeleton height={190} />
          <Skeleton height={240} />
        </>
      )}
      {data && (
        <>
          <SummaryCard s={data.summary} filter={filter} />
          <EquityCurve trades={curve} title="Крива результату ідей" unit="ідей" />
          <Breakdown s={data.summary} filter={filter} />
          <IdeaList rows={data.picks} />
        </>
      )}
    </>
  );
}
