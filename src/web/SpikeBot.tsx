import { useEffect, useState } from "react";
import type { BotInfo, SpikeConfig } from "../shared/bots";
import { Backtest, BotBottom, BotHead, More, type Period, PERIODS, SIDE, type Side } from "./botParts";
import { fmtPrice } from "./live";
import { api, c, card, coin, day, dim, h2, label, num, p, secondary, signed, time, tone } from "./ui";
import { Meter, Segmented, Skeleton, Spark, Stat } from "./viz";

/**
 * Сторінка бота Volume Spike: стрибок обсягу на свічці 5m по широкому списку монет, без новини й без
 * моделі. Облік у R, як у ботів «труби» й бота подій.
 */

type Status = "open" | "target" | "stop" | "timeout";
type Decision = "traded" | "stale" | "no_side" | "no_slot" | "cooldown" | "no_candles" | "disabled" | "error";

/** Сито, на якому стрибок зупинився. Порядок — як у коді кроку. */
const DECISION: Record<Decision, { text: string; color: string }> = {
  traded: { text: "угода", color: c.up },
  stale: { text: "стрибок застарів", color: c.dim },
  no_side: { text: "бік заборонений", color: c.dim },
  no_slot: { text: "немає вільного місця", color: c.orange },
  cooldown: { text: "пауза по монеті", color: c.dim },
  no_candles: { text: "немає свічок", color: c.orange },
  disabled: { text: "бот вимкнено", color: c.faint },
  error: { text: "помилка", color: c.down },
};

const STATUS: Record<Status, { text: string; color: string }> = {
  open: { text: "позиція", color: c.blue },
  target: { text: "тейк ✓", color: c.up },
  stop: { text: "стоп", color: c.down },
  timeout: { text: "за часом", color: c.dim },
};

interface Body {
  spike: { at: string; ageMin: number; movePct: number; moveSigma: number; volMult: number; turnoverM: number; price: number };
}
interface Position {
  id: number;
  opened_at: string;
  symbol: string;
  side: Side;
  entry: number;
  stop: number;
  target: number;
  atr_1h: number;
  max_hold_hours: number;
  status: Status;
  closed_at: string | null;
  exit_price: number | null;
  result_r: number | null;
  fee_r: number | null;
  net_r: number | null;
  body: Body;
}
interface SpikeRow {
  id: number;
  seen_at: string;
  spike_at: string;
  symbol: string;
  side: Side | null;
  age_min: number | null;
  move_pct: number | null;
  move_sigma: number | null;
  vol_mult: number | null;
  turnover_m: number | null;
  decision: Decision;
  position_id: number | null;
}
interface Detail {
  spikes: { symbol: string; at: string; ageMin: number; decision: Decision; side: Side | null; movePct: number; moveSigma: number; volMult: number; turnoverM: number }[];
  scanned: { symbols: number; parts: number };
  resolved: Record<"target" | "stop" | "timeout", number>;
  opened: number;
  open: number;
  resultR: number;
  feeR: number;
  note: string | null;
  errors: string[];
}
interface Page {
  bot: BotInfo;
  enabled: boolean;
  config: SpikeConfig;
  fees: { makerPct: number; takerPct: number };
  depositUsd: number | null;
  from: string | null;
  last: { at: string; status: string; error: string | null; detail: Detail } | null;
  cycles: { at: string; status: string; error: string | null; detail: Detail }[];
  period: { days: number; resultR: number; feeR: number; netR: number; avgR: number | null; trades: number; spikes: number; traded: number; perDay: number | null };
  curve: { day: string; net: number }[];
  open: Position[];
  closed: Position[];
  closedSummary: { count: number; wins: number; netR: number; avgR: number | null; byStatus: { status: Status; count: number; netR: number }[] };
  spikes: SpikeRow[];
  byDecision: { decision: Decision; count: number }[];
}

const stopPct = (x: Pick<Position, "side" | "entry" | "stop">) => Math.abs((x.stop - x.entry) / x.entry) * 100;

/** Шапка: назва й стан останнього кроку. Правила й перемикачі — унизу сторінки (`Rules`). */
function Header({ d }: { d: Page }) {
  const stale = d.last ? Date.now() - Date.parse(d.last.at) > 2 * 3_600_000 : false;
  return (
    <BotHead name={d.bot.name}>
      {d.last ? (
        <span style={{ fontSize: 12, color: stale ? c.orange : c.dim }}>
          Останній крок: {day(d.last.at)}, {time(d.last.at)} · монет {d.last.detail.scanned?.symbols ?? "—"} · стрибків {d.last.detail.spikes.length} · відкрито{" "}
          {d.last.detail.opened}
          {d.enabled ? "" : " · бот вимкнено"}
          {stale ? " · давно не було кроку" : ""}
          {d.last.detail.note ? ` · ${d.last.detail.note}` : ""}
        </span>
      ) : (
        <span style={{ fontSize: 12, color: c.dim }}>Бот ще не мав жодного кроку: перший буде з найближчим циклом.</span>
      )}
    </BotHead>
  );
}

/** Правила стратегії, перемикач бота, реальна торгівля й налаштування — унизу сторінки. */
function Rules({ d }: { d: Page }) {
  const cfg = d.config;
  const hours = Math.round(cfg.volWindow / 12);
  return (
    <BotBottom id={d.bot.id} enabled={d.enabled} brief={d.bot.summary}>
      <p style={{ ...p, fontSize: 13 }}>
        Бот щопівгодини перебирає всі {cfg.topN} монет свого списку (топ за капіталізацією з контрактом на Bybit) і шукає свічку 5m, у якій обсяг не менше{" "}
        <b>{cfg.minVolMult}×</b> середнього за {hours} год, а рух не менше {cfg.minMoveMult}× типового
        {cfg.maxMoveMult > 0 ? ` і не більше ${cfg.maxMoveMult}×` : ""} і не менше {cfg.minMovePct}% абсолютних. Новин бот не читає взагалі: такий стрибок сам собою
        означає, що хтось уже торгує подію, і бот іде за рухом, не знаючи заголовка. Моделі в ньому теж немає — усе рахує код.
      </p>
      <p style={{ ...p, fontSize: 13 }}>
        {cfg.minTurnoverM > 0 ? (
          <>
            Монета мусить мати обіг <b>не менше {cfg.minTurnoverM} млн USDT</b> за ці {hours} год. Це головне сито бота й єдине, що відділяє його перевагу від нуля: у
            бектесті без порога бот робить 2.65 угоди на добу з результатом +0.001R на угоду (тестовий рік −0.014R), з порогом 50 млн — 1.35 угоди й +0.034R, з порогом
            250 млн — 0.45 угоди й +0.086R. Частоту тут можна купити тільки перевагою, і навпаки.
          </>
        ) : (
          <>
            Порога обігу <b>немає</b> (spk_min_turnover_m = 0): бот бере стрибки на будь-якій монеті списку. Так виходить 2.65 угоди на добу замість 1.35, але бектест на
            цих налаштуваннях дає +0.001R на угоду (95% ДІ −0.030…0.030) і −0.014R на тестовому році, тобто очікування нульове.
          </>
        )}
      </p>
      <p style={{ ...p, fontSize: 13 }}>
        Стрибок старший за {cfg.maxAgeMin} хв в угоду не йде. Вхід за ринком {cfg.direction === "momentum" ? "у бік стрибка" : "проти стрибка"} за ціною на момент
        рішення, стоп {cfg.stopAtr} ATR 1h (не ближче {cfg.minStopPct}%), тейк {cfg.targetR}R, найдовше {cfg.maxHoldHours} год; та сама монета після угоди відпочиває{" "}
        {cfg.cooldownHours} год. Разом до {cfg.maxPositions} {cfg.maxPositions === 1 ? "позиції" : "позицій"}
        {cfg.sides === "both" ? "" : cfg.sides === "long" ? ", лише лонги" : ", лише шорти"}. Коли стрибків більше, ніж вільних місць, бот бере найсильніші за обсягом.
      </p>
    </BotBottom>
  );
}

/** Відкриті позиції: шкала від стопа до тейка. */
function Open({ d }: { d: Page }) {
  if (!d.open.length) return null;
  return (
    <section style={card}>
      <h2 style={h2}>Відкриті позиції</h2>
      {d.open.map((x) => {
        const span = Math.abs(x.target - x.stop);
        const at = (v: number) => (span > 0 ? Math.max(0, Math.min(1, Math.abs(v - x.stop) / span)) : 0.5);
        const hours = (Date.now() - Date.parse(x.opened_at)) / 3_600_000;
        return (
          <div key={x.id} style={{ display: "flex", flexDirection: "column", gap: 4, padding: "8px 0", borderBottom: `1px solid ${c.line}` }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
              <span style={{ fontSize: 17, fontWeight: 700 }}>{coin(x.symbol)}</span>
              <span style={{ color: SIDE[x.side].color, fontSize: 13, fontWeight: 600 }}>
                {SIDE[x.side].icon} {SIDE[x.side].text}
              </span>
              <span style={{ fontSize: 12, color: c.dim, marginLeft: "auto" }}>
                {hours.toFixed(1)} з {x.max_hold_hours} год
              </span>
            </div>
            <Meter value={at(x.entry)} marker={at(x.entry)} color={c.blue} />
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: c.faint }}>
              <span>стоп {fmtPrice(x.stop)}</span>
              <span>тейк {fmtPrice(x.target)}</span>
            </div>
            <span style={{ ...num, fontSize: 12, color: c.dim }}>
              вхід {fmtPrice(x.entry)} ({day(x.opened_at)} {time(x.opened_at)}) · стоп {stopPct(x).toFixed(2)}% · стрибок {signed(x.body.spike.movePct, 2)}% · обсяг{" "}
              {x.body.spike.volMult.toFixed(1)}× · {x.body.spike.moveSigma.toFixed(1)}σ · обіг {Math.round(x.body.spike.turnoverM)} млн · вік{" "}
              {Math.round(x.body.spike.ageMin)} хв
            </span>
          </div>
        );
      })}
    </section>
  );
}

/** Сита: на чому зупинились стрибки за період. Головна діагностика бота. */
function Sieves({ d }: { d: Page }) {
  if (!d.byDecision.length) return null;
  const total = d.byDecision.reduce((sum, x) => sum + x.count, 0);
  return (
    <section style={card}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <h2 style={h2}>Що сталося зі стрибками</h2>
        <span style={{ fontSize: 12, color: c.dim, marginLeft: "auto" }}>{total} стрибків за період</span>
      </div>
      {d.byDecision.map((x) => (
        <div key={x.decision} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 90px 44px", alignItems: "center", gap: 8, fontSize: 13 }}>
          <span style={{ color: DECISION[x.decision]?.color ?? c.dim }}>{DECISION[x.decision]?.text ?? x.decision}</span>
          <Meter value={x.count / Math.max(total, 1)} color={DECISION[x.decision]?.color ?? c.dim} />
          <span style={{ ...num, textAlign: "right", color: c.dim }}>{x.count}</span>
        </div>
      ))}
      <span style={{ fontSize: 11, color: c.faint }}>
        Монети з малим обігом і рухи поза порогами тут не рахуються: такі свічки стрибками не вважаються й у журнал не потрапляють. Сюди пишуться лише ті, що пройшли
        детектор, тож «немає вільного місця» й «пауза по монеті» — це ціна лімітів портфеля, а не правил входу.
      </span>
    </section>
  );
}

function Summary({ d }: { d: Page }) {
  const s = d.period;
  return (
    <section style={card}>
      <h2 style={h2}>Результат</h2>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10 }}>
        <Stat label="Разом" value={s.trades ? `${signed(s.netR)}R` : "—"} color={s.trades ? tone(s.netR) : undefined} sub="після комісій" />
        <Stat label="Середнє" value={s.avgR === null ? "—" : `${signed(s.avgR, 3)}R`} color={s.avgR === null ? undefined : tone(s.avgR)} sub={`${s.trades} угод`} />
        <Stat label="Стрибків" value={String(s.spikes)} sub={`в угоду ${s.traded}${s.perDay === null ? "" : ` · ${s.perDay} угод на добу`}`} />
      </div>
      {d.curve.length > 1 && <Spark values={[0, ...d.curve.map((x) => x.net)]} width={320} height={64} />}
      <span style={{ ...num, fontSize: 12, color: c.dim }}>
        результат {signed(s.resultR)}R · комісії −{s.feeR.toFixed(2)}R · днів {s.days}
      </span>
      {d.closedSummary.count > 0 && (
        <span style={{ ...num, fontSize: 12, color: c.dim }}>
          {d.closedSummary.byStatus
            .filter((x) => x.count)
            .map((x) => `${STATUS[x.status].text}: ${x.count} (${signed(x.netR)}R)`)
            .join(" · ")}{" "}
          · у плюсі {d.closedSummary.wins} з {d.closedSummary.count}
        </span>
      )}
    </section>
  );
}

function PositionRow({ x }: { x: Position }) {
  const hours = (Date.parse(x.closed_at ?? new Date().toISOString()) - Date.parse(x.opened_at)) / 3_600_000;
  const st = STATUS[x.status];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 3, padding: "8px 0", borderBottom: `1px solid ${c.line}` }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 14 }}>
        <span style={{ fontWeight: 600 }}>
          {coin(x.symbol)} <span style={{ color: SIDE[x.side].color }}>{SIDE[x.side].icon}</span>
        </span>
        <span style={{ ...num, fontWeight: 700, color: x.net_r === null ? c.dim : tone(x.net_r) }}>{x.net_r === null ? "—" : `${signed(x.net_r)}R`}</span>
      </div>
      <span style={{ ...num, fontSize: 12, color: c.dim }}>
        {day(x.opened_at)} {time(x.opened_at)} · {hours.toFixed(1)} год · вхід {fmtPrice(x.entry)} → {x.exit_price === null ? "—" : fmtPrice(x.exit_price)}
        <span style={{ color: st.color }}> · {st.text}</span>
      </span>
    </div>
  );
}

/** Перший віджет сторінки: закриті позиції. Перемикач періоду стоїть тут, бо фільтрує саме цей список. */
function Closed({ d, period, onPeriod }: { d: Page; period: Period; onPeriod: (p: Period) => void }) {
  const [limit, setLimit] = useState(8);
  const s = d.closedSummary;
  return (
    <section style={card} className="rise">
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <h2 style={h2}>Закриті позиції</h2>
        <span style={{ ...num, marginLeft: "auto", fontSize: 18, fontWeight: 800, color: s.count ? tone(s.netR) : c.dim }}>{s.count ? `${signed(s.netR)}R` : "—"}</span>
      </div>
      <Segmented options={PERIODS} value={period} onChange={onPeriod} size="sm" />
      {s.count > 0 && (
        <span style={{ ...num, fontSize: 12, color: c.dim }}>
          {s.count} угод · у плюсі {s.wins} · після комісій
        </span>
      )}
      {d.closed.slice(0, limit).map((x) => (
        <PositionRow key={x.id} x={x} />
      ))}
      {!d.closed.length && <p style={dim}>Закритих позицій за період немає.</p>}
      <More rest={d.closed.length - limit} onMore={() => setLimit(limit + 20)} />
    </section>
  );
}

/** Журнал стрибків: і ті, що стали угодами, і ті, що не пройшли портфельні сита. */
function Spikes({ rows }: { rows: SpikeRow[] }) {
  return (
    <section style={card}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <h2 style={h2}>Стрибки</h2>
        <span style={{ fontSize: 12, color: c.dim, marginLeft: "auto" }}>включно з відхиленими</span>
      </div>
      {rows.length === 0 && <p style={dim}>За період стрибків не було.</p>}
      {rows.slice(0, 60).map((e) => {
        const dec = DECISION[e.decision] ?? { text: e.decision, color: c.dim };
        return (
          <div key={e.id} style={{ display: "flex", flexDirection: "column", gap: 2, padding: "6px 0", borderBottom: `1px solid ${c.line}`, fontSize: 12 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <span style={{ ...num, color: c.dim }}>
                {day(e.spike_at)} {time(e.spike_at)}
              </span>
              <span style={{ fontWeight: 600 }}>
                {coin(e.symbol)}
                {e.side && <span style={{ color: SIDE[e.side].color }}> {SIDE[e.side].icon}</span>}
              </span>
              <span style={{ color: dec.color, marginLeft: "auto" }}>{dec.text}</span>
            </div>
            <span style={{ ...num, color: c.dim }}>
              {e.move_pct === null ? "" : `рух ${signed(e.move_pct, 2)}%`}
              {e.vol_mult === null ? "" : ` · обсяг ${e.vol_mult.toFixed(1)}×`}
              {e.move_sigma === null ? "" : ` · ${e.move_sigma.toFixed(1)}σ`}
              {e.turnover_m === null ? "" : ` · обіг ${Math.round(e.turnover_m)} млн`}
              {e.age_min === null ? "" : ` · вік ${Math.round(e.age_min)} хв`}
            </span>
          </div>
        );
      })}
    </section>
  );
}

function Journal({ cycles }: { cycles: Page["cycles"] }) {
  const rows = cycles.filter(
    (x) => x.detail.spikes.length || x.detail.opened || x.error || x.detail.resolved.target + x.detail.resolved.stop + x.detail.resolved.timeout > 0,
  );
  return (
    <section style={card}>
      <h2 style={h2}>Журнал кроків</h2>
      {rows.length === 0 && <p style={dim}>Кроки були, але без стрибків і без змін у позиціях.</p>}
      {rows.map((x) => {
        const r = x.detail.resolved;
        return (
          <div key={x.at} style={{ display: "flex", flexDirection: "column", gap: 2, padding: "6px 0", borderBottom: `1px solid ${c.line}`, fontSize: 12 }}>
            <div style={{ display: "flex", gap: 8 }}>
              <span style={{ ...num, color: c.dim }}>
                {day(x.at)} {time(x.at)}
              </span>
              <span style={{ fontWeight: 600 }}>{x.detail.spikes.map((e) => coin(e.symbol)).join(", ") || "без стрибків"}</span>
              {x.detail.resultR !== 0 && (
                <span style={{ ...num, marginLeft: "auto", color: tone(x.detail.resultR - x.detail.feeR) }}>{signed(x.detail.resultR - x.detail.feeR)}R</span>
              )}
            </div>
            <span style={{ ...num, color: c.dim }}>
              монет {x.detail.scanned?.symbols ?? "—"} · відкрито {x.detail.opened} · тримається {x.detail.open} · тейк {r.target} · стоп {r.stop} · за часом {r.timeout}
            </span>
            {(x.detail.note || x.error) && <span style={{ color: c.orange }}>{x.detail.note ?? x.error}</span>}
            {x.detail.errors.length > 0 && <span style={{ color: c.orange }}>{x.detail.errors.slice(0, 2).join("; ")}</span>}
          </div>
        );
      })}
    </section>
  );
}

export function SpikeView({ onBack }: { onBack: () => void }) {
  const [period, setPeriod] = useState<Period>("all");
  const [data, setData] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Page>(`/api/bots/spk?period=${period}`).then(
      (d) => {
        setData(d);
        setError(null);
      },
      (e) => setError(String(e)),
    );
  }, [period]);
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
          <Closed d={data} period={period} onPeriod={setPeriod} />
          <Open d={data} />
          <Summary d={data} />
          <Sieves d={data} />
          <Backtest id="spk" mode="spike" />
          <Spikes rows={data.spikes} />
          <Journal cycles={data.cycles} />
          <Rules d={data} />
          <p style={{ ...dim, fontSize: 11 }}>
            <span style={label}>Паперова торгівля</span> Ордери на біржу не йдуть, торгових ключів немає. Вхід рахує код за останнім закриттям свічки 5m на момент
            рішення; стоп, тейк і вихід за часом — за наступними свічками 5m Bybit (якщо свічка зачепила і стоп, і тейк, зараховується стоп). Комісії: вхід taker{" "}
            {data.fees.takerPct}%, тейк maker {data.fees.makerPct}%, стоп і вихід за часом taker. Цей бот — єдиний, чий тригер бектест бачить повністю: подією в ньому є
            сама свічка зі стрибком обсягу, а не недоступний архів заголовків новин.
          </p>
        </>
      )}
    </>
  );
}
