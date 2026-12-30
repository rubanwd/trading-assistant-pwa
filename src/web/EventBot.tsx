import { useEffect, useState } from "react";
import type { BotInfo, EventConfig } from "../shared/bots";
import { Backtest, BotBottom, BotHead, More, type Period, PERIODS, SIDE, type Side } from "./botParts";
import { fmtPrice } from "./live";
import { api, c, card, coin, day, dim, h2, label, num, p, secondary, signed, time, tone } from "./ui";
import { Meter, Segmented, Skeleton, Spark, Stat } from "./viz";

/**
 * Сторінка бота Event Driven: подія з надійного джерела (оголошення Bybit або новина після сортувальника),
 * цінове підтвердження кодом і згода агента `event`. Облік у R, як у ботів «труби».
 */

type Kind = "announce" | "news";
type Status = "open" | "target" | "stop" | "timeout";
type Decision =
  | "traded"
  | "no_confirm"
  | "stale"
  | "no_direction"
  | "no_slot"
  | "cooldown"
  | "no_candles"
  | "ai_skip"
  | "ai_low_prob"
  | "ai_budget"
  | "disabled"
  | "error";

/** Сито, на якому подія зупинилась. Порядок — як у коді кроку. */
const DECISION: Record<Decision, { text: string; color: string }> = {
  traded: { text: "угода", color: c.up },
  no_confirm: { text: "ціна не підтвердила", color: c.dim },
  stale: { text: "подія застаріла", color: c.dim },
  no_direction: { text: "бік заборонений", color: c.dim },
  no_slot: { text: "немає вільного місця", color: c.orange },
  cooldown: { text: "пауза по монеті", color: c.dim },
  no_candles: { text: "немає свічок", color: c.orange },
  ai_skip: { text: "модель проти", color: c.blue },
  ai_low_prob: { text: "модель: мало ймовірності", color: c.blue },
  ai_budget: { text: "ліміт викликів моделі", color: c.orange },
  disabled: { text: "бот вимкнено", color: c.faint },
  error: { text: "помилка", color: c.down },
};

const REASON: Record<string, string> = {
  strong_confirmation: "сильне підтвердження",
  event_matches_direction: "подія в бік угоди",
  weak_confirmation: "слабке підтвердження",
  move_exhausted: "рух уже відпрацьований",
  event_stale: "подія застаріла",
  event_priced_in: "уже в ціні",
  regime_against: "ринок проти",
  low_impact_event: "подія дрібна",
  other: "інше",
};

const STATUS: Record<Status, { text: string; color: string }> = {
  open: { text: "позиція", color: c.blue },
  target: { text: "тейк ✓", color: c.up },
  stop: { text: "стоп", color: c.down },
  timeout: { text: "за часом", color: c.dim },
};

const KIND: Record<Kind, string> = { announce: "оголошення біржі", news: "новина" };

interface Verdict { verdict: "trade" | "skip"; probabilityPct: number; reason: string; note: string }
interface Body {
  event: { kind: Kind; source: string; announceType: string | null; at: string; url: string; news: { category: string; impact: string; sentiment: string; relevance: number } | null };
  /** `sincePct` — рух від події до входу; у позицій, відкритих до цієї зміни, його немає. */
  reaction: { movePct: number; moveSigma: number; volMult: number; sincePct?: number; ageMin: number };
  ai: Verdict | null;
}
interface Position {
  id: number;
  event_id: number;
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
interface EventRow {
  id: number;
  seen_at: string;
  event_at: string;
  kind: Kind;
  source: string;
  announce_type: string | null;
  news_id: number | null;
  symbol: string;
  url: string;
  side: Side | null;
  age_min: number | null;
  move_pct: number | null;
  move_sigma: number | null;
  vol_mult: number | null;
  decision: Decision;
  ai_verdict: string | null;
  ai_probability: number | null;
  ai_reason: string | null;
  ai_note: string | null;
  position_id: number | null;
}
interface Detail {
  /** Скільки контрактів у списку для оголошень; у циклів до цієї зміни поля немає. */
  symbols?: number;
  events: { symbol: string; kind: Kind; source: string; at: string; ageMin: number; decision: Decision; side: Side | null; movePct: number | null; moveSigma: number | null; volMult: number | null; sincePct: number | null; aiVerdict: string | null; aiProbability: number | null; aiReason: string | null; aiNote: string | null }[];
  queue: number;
  resolved: Record<"target" | "stop" | "timeout", number>;
  opened: number;
  open: number;
  resultR: number;
  feeR: number;
  aiCalls: number;
  note: string | null;
  errors: string[];
}
interface Page {
  bot: BotInfo;
  enabled: boolean;
  fastPulse: boolean;
  config: EventConfig;
  fees: { makerPct: number; takerPct: number };
  depositUsd: number | null;
  from: string | null;
  last: { at: string; status: string; error: string | null; detail: Detail } | null;
  /** Останній запис швидкого шляху: він пише лише коли щось поставив у чергу або коли джерело відмовило. */
  pulse: { at: string; status: string; error: string | null; detail: Record<string, number> } | null;
  cycles: { at: string; status: string; error: string | null; detail: Detail }[];
  period: { days: number; resultR: number; feeR: number; netR: number; avgR: number | null; trades: number; events: number; traded: number; perDay: number | null };
  curve: { day: string; net: number }[];
  open: Position[];
  closed: Position[];
  closedSummary: { count: number; wins: number; netR: number; avgR: number | null; byStatus: { status: Status; count: number; netR: number }[] };
  events: EventRow[];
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
          Останній крок: {day(d.last.at)}, {time(d.last.at)} · подій {d.last.detail.events.length} · у черзі {d.last.detail.queue} · викликів моделі {d.last.detail.aiCalls}
          {d.enabled ? "" : " · бот вимкнено"}
          {stale ? " · давно не було кроку" : ""}
          {d.last.detail.note ? ` · ${d.last.detail.note}` : ""}
        </span>
      ) : (
        <span style={{ fontSize: 12, color: c.dim }}>Бот ще не мав жодного кроку: перший буде з найближчою подією або з найближчим циклом.</span>
      )}
      {d.pulse && (
        <span style={{ fontSize: 12, color: d.pulse.error ? c.orange : c.dim }}>
          Швидкий шлях, {day(d.pulse.at)} {time(d.pulse.at)}:{" "}
          {d.pulse.error ? `оголошення не прийшли — ${d.pulse.error}` : `оголошень у черзі ${d.pulse.detail.queued ?? 0} з ${d.pulse.detail.items ?? 0} переглянутих`}
        </span>
      )}
    </BotHead>
  );
}

/** Правила стратегії, перемикач бота, реальна торгівля й налаштування — унизу сторінки. */
function Rules({ d }: { d: Page }) {
  const cfg = d.config;
  // Пороги на мінімумі схеми означають, що свічку-сплеск шукати нема за чим: підтвердження вимкнене.
  const confirmOff = cfg.minVolMult <= 1 && cfg.minMoveMult <= 1 && cfg.maxMoveMult <= 0 && cfg.minMovePct <= 0;
  return (
    <BotBottom id={d.bot.id} enabled={d.enabled} brief={d.bot.summary}>
        <p style={{ ...p, fontSize: 13 }}>
          Події беруться з двох джерел: <b>оголошення Bybit</b> (нові контракти — у лонг, делістинги — у шорт; напрямок задає тип оголошення, а не модель) і{" "}
          <b>новини після сортувальника</b> (вплив не нижче «{cfg.minImpact}», релевантність від {cfg.minRelevance}). Заголовків ніхто, крім сортувальника, не читає: монету код
          дістає зі списку, звіряючи лише тикери великими літерами. Для новин цей список — топ-{cfg.topN} за капіталізацією, для оголошень біржі — усі безстрокові контракти
          Bybit: лістинги й делістинги якраз і стосуються дрібних монет.
        </p>
        <p style={{ ...p, fontSize: 13 }}>
          {confirmOff ? (
            <>
              Цінове підтвердження <b>вимкнено</b> (пороги на мінімумі): від ціни вимагається лише те, щоб від моменту події вона йшла в бік події. Так зроблено заради
              частоти — на перевірених бектестом порогах (обсяг 20× середнього, рух 3…10 типових свічок, ≥ 1%) у BTC, про який 85% новин, придатна свічка 5m трапляється
              0.00 раза на добу, і угод не було б узагалі. Платою є перевага: бектест дає +0.028R на угоду на тих порогах і від −0.04R до 0 на цих.
            </>
          ) : (
            <>
              Далі подію має підтвердити <b>ціна</b>: після події має знайтись свічка 5m, у якій обсяг не менше {cfg.minVolMult}× середнього за{" "}
              {Math.round(cfg.volWindow / 12)} год, а рух не менше {cfg.minMoveMult}× типового{cfg.maxMoveMult > 0 ? ` і не більше ${cfg.maxMoveMult}×` : ""} і не менше{" "}
              {cfg.minMovePct}% абсолютних — і ціна має триматись у бік події до самого входу.
            </>
          )}{" "}
          Подія старша за {cfg.maxAgeMin} хв в угоду не йде. Вхід за ринком {cfg.direction === "momentum" ? "у бік руху" : "проти руху"}, стоп {cfg.stopAtr} ATR 1h (не ближче {cfg.minStopPct}%), тейк {cfg.targetR}R,
          найдовше {cfg.maxHoldHours} год; та сама монета після події відпочиває {cfg.cooldownHours} год. Разом до {cfg.maxPositions}{" "}
          {cfg.maxPositions === 1 ? "позиції" : "позицій"}
          {cfg.sides === "both" ? "" : cfg.sides === "long" ? ", лише лонги" : ", лише шорти"}.
        </p>
        <p style={{ ...p, fontSize: 13 }}>
          {cfg.requireAi ? (
            <>
              Останнє слово — за агентом <b>«Підтвердження події»</b>: він бачить лише числа (тип події, поля сортувальника, реакцію ціни, геометрію угоди) і дає ймовірність
              закритись у плюсі. Нижче {cfg.minProb}% угоди немає. Більше ніж {cfg.maxAiPerDay} викликів за добу бот не робить, щоб не з'їдати спільну стелю витрат.
            </>
          ) : (
            <>Підтвердження моделлю вимкнено (evt_require_ai = off): бот зараз суто кодовий, рішення ухвалює лише цінове сито.</>
          )}
        </p>
        <p style={{ ...p, fontSize: 13 }}>
          {d.fastPulse ? (
            <>
              Швидкий шлях увімкнено: окремий Cron раз на 2 хв лише опитує оголошення Bybit і ставить крок бота в чергу. Бектест переваги швидкості не побачив (затримка входу в
              межах години майже нічого не змінює), але він і не міряв оголошення — для них своєчасність єдина причина існування.
            </>
          ) : (
            <>Швидкий шлях вимкнено (evt_fast_pulse = off): події бот бачить тільки в загальному циклі, тобто із запізненням до півгодини.</>
          )}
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
                {KIND[x.body.event.kind]} · {hours.toFixed(1)} з {x.max_hold_hours} год
              </span>
            </div>
            <Meter value={at(x.entry)} marker={at(x.entry)} color={c.blue} />
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: c.faint }}>
              <span>стоп {fmtPrice(x.stop)}</span>
              <span>тейк {fmtPrice(x.target)}</span>
            </div>
            <span style={{ ...num, fontSize: 12, color: c.dim }}>
              вхід {fmtPrice(x.entry)} ({day(x.opened_at)} {time(x.opened_at)}) · стоп {stopPct(x).toFixed(2)}% · сплеск {signed(x.body.reaction.movePct, 2)}% ·
              обсяг {x.body.reaction.volMult.toFixed(1)}× · {x.body.reaction.moveSigma.toFixed(1)}σ{x.body.reaction.sincePct === undefined ? "" : ` · від події ${signed(x.body.reaction.sincePct, 2)}%`}
            </span>
            {x.body.ai && (
              <span style={{ fontSize: 12, color: c.blue }}>
                модель: {x.body.ai.probabilityPct}% · {REASON[x.body.ai.reason] ?? x.body.ai.reason}
                {x.body.ai.note ? ` · ${x.body.ai.note}` : ""}
              </span>
            )}
          </div>
        );
      })}
    </section>
  );
}

/** Сита: на чому зупинились події за період. Головна діагностика бота, бо угод мало. */
function Sieves({ d }: { d: Page }) {
  if (!d.byDecision.length) return null;
  const total = d.byDecision.reduce((sum, x) => sum + x.count, 0);
  return (
    <section style={card}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <h2 style={h2}>Що сталося з подіями</h2>
        <span style={{ fontSize: 12, color: c.dim, marginLeft: "auto" }}>{total} подій за період</span>
      </div>
      {d.byDecision.map((x) => (
        <div key={x.decision} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 90px 44px", alignItems: "center", gap: 8, fontSize: 13 }}>
          <span style={{ color: DECISION[x.decision]?.color ?? c.dim }}>{DECISION[x.decision]?.text ?? x.decision}</span>
          <Meter value={x.count / Math.max(total, 1)} color={DECISION[x.decision]?.color ?? c.dim} />
          <span style={{ ...num, textAlign: "right", color: c.dim }}>{x.count}</span>
        </div>
      ))}
      <span style={{ fontSize: 11, color: c.faint }}>
        Більшість подій має зупинятись на ціновому ситі: подія без різкого обсягу й руху — це подія, яку ринок не вважає новиною.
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
        <Stat label="Подій" value={String(s.events)} sub={`в угоду ${s.traded}${s.perDay === null ? "" : ` · ${s.perDay} угод на добу`}`} />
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

/** Журнал подій: і ті, що стали угодами, і ті, що не пройшли сита. */
function Events({ rows }: { rows: EventRow[] }) {
  return (
    <section style={card}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <h2 style={h2}>Події</h2>
        <span style={{ fontSize: 12, color: c.dim, marginLeft: "auto" }}>включно з відхиленими</span>
      </div>
      {rows.length === 0 && <p style={dim}>За період подій не було.</p>}
      {rows.slice(0, 60).map((e) => {
        const dec = DECISION[e.decision] ?? { text: e.decision, color: c.dim };
        return (
          <div key={e.id} style={{ display: "flex", flexDirection: "column", gap: 2, padding: "6px 0", borderBottom: `1px solid ${c.line}`, fontSize: 12 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <span style={{ ...num, color: c.dim }}>
                {day(e.event_at)} {time(e.event_at)}
              </span>
              <span style={{ fontWeight: 600 }}>
                {coin(e.symbol)}
                {e.side && <span style={{ color: SIDE[e.side].color }}> {SIDE[e.side].icon}</span>}
              </span>
              <span style={{ color: dec.color, marginLeft: "auto" }}>{dec.text}</span>
            </div>
            <span style={{ ...num, color: c.dim }}>
              {KIND[e.kind]}
              {e.announce_type ? ` · ${e.announce_type}` : ""} · {e.source}
              {e.move_pct === null ? "" : ` · рух ${signed(e.move_pct, 2)}%`}
              {e.vol_mult === null ? "" : ` · обсяг ${e.vol_mult.toFixed(1)}×`}
              {e.move_sigma === null ? "" : ` · ${e.move_sigma.toFixed(1)}σ`}
              {e.age_min === null ? "" : ` · вік ${Math.round(e.age_min)} хв`}
            </span>
            {e.ai_verdict && (
              <span style={{ color: c.blue }}>
                модель: {e.ai_verdict === "trade" ? "брати" : "пропустити"}
                {e.ai_probability === null ? "" : ` ${e.ai_probability}%`}
                {e.ai_reason ? ` · ${REASON[e.ai_reason] ?? e.ai_reason}` : ""}
                {e.ai_note ? ` · ${e.ai_note}` : ""}
              </span>
            )}
          </div>
        );
      })}
    </section>
  );
}

function Journal({ cycles }: { cycles: Page["cycles"] }) {
  const rows = cycles.filter((x) => x.detail.events.length || x.detail.opened || x.error || x.detail.resolved.target + x.detail.resolved.stop + x.detail.resolved.timeout > 0);
  return (
    <section style={card}>
      <h2 style={h2}>Журнал кроків</h2>
      {rows.length === 0 && <p style={dim}>Кроки були, але без подій і без змін у позиціях.</p>}
      {rows.map((x) => {
        const r = x.detail.resolved;
        return (
          <div key={x.at} style={{ display: "flex", flexDirection: "column", gap: 2, padding: "6px 0", borderBottom: `1px solid ${c.line}`, fontSize: 12 }}>
            <div style={{ display: "flex", gap: 8 }}>
              <span style={{ ...num, color: c.dim }}>
                {day(x.at)} {time(x.at)}
              </span>
              <span style={{ fontWeight: 600 }}>{x.detail.events.map((e) => coin(e.symbol)).join(", ") || "без подій"}</span>
              {x.detail.resultR !== 0 && <span style={{ ...num, marginLeft: "auto", color: tone(x.detail.resultR - x.detail.feeR) }}>{signed(x.detail.resultR - x.detail.feeR)}R</span>}
            </div>
            <span style={{ ...num, color: c.dim }}>
              у черзі {x.detail.queue} · відкрито {x.detail.opened} · тримається {x.detail.open} · тейк {r.target} · стоп {r.stop} · за часом {r.timeout} · моделі{" "}
              {x.detail.aiCalls}
            </span>
            {(x.detail.note || x.error) && <span style={{ color: c.orange }}>{x.detail.note ?? x.error}</span>}
            {x.detail.errors.length > 0 && <span style={{ color: c.orange }}>{x.detail.errors.slice(0, 2).join("; ")}</span>}
          </div>
        );
      })}
    </section>
  );
}

export function EventView({ onBack }: { onBack: () => void }) {
  const [period, setPeriod] = useState<Period>("all");
  const [data, setData] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Page>(`/api/bots/evt?period=${period}`).then(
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
          <Backtest id="evt" mode="event" />
          <Events rows={data.events} />
          <Journal cycles={data.cycles} />
          <Rules d={data} />
          <p style={{ ...dim, fontSize: 11 }}>
            <span style={label}>Паперова торгівля</span> Ордери на біржу не йдуть, торгових ключів немає. Вхід рахує код за ціною закриття свічки 5m, якою подія підтвердилась;
            стоп, тейк і вихід за часом — за наступними свічками 5m Bybit (якщо свічка зачепила і стоп, і тейк, зараховується стоп). Комісії: вхід taker {data.fees.takerPct}%,
            тейк maker {data.fees.makerPct}%, стоп і вихід за часом taker. Бектест міряв лише цінову частину правил: архіву заголовків новин у вільному доступі немає, тож
            користь самої події й моделі перевіряє форвард-тест.
          </p>
        </>
      )}
    </>
  );
}
