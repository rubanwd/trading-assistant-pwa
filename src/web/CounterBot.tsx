import { useEffect, useState } from "react";
import type { BotInfo, CounterBotId, CounterConfig, DualExtras } from "../shared/bots";
import { COUNTER_BACKTEST, DUAL_BACKTEST } from "../shared/tubeBacktest";
import { BotBottom, BotHead, More, type Period, PERIODS, SIDE, type Side } from "./botParts";
import { PctBacktest } from "./CarryBot";
import { fmtPrice, useLivePrice } from "./live";
import { api, c, card, coin, day, dim, h2, label, num, p, plural, secondary, signed, time, tone } from "./ui";
import { LiveDot, Meter, Pill, PriceChart, Segmented, Skeleton, Spark, Stat, useCandles } from "./viz";

/**
 * Сторінка бота Counter Trend: контртренд з плечем, одна позиція, добір на просадці й стоп за ним.
 * Облік у % капіталу бота, а не в R: розмір позиції задано часткою капіталу, а не ризиком.
 */

type Basis = "profile" | "level" | "trend";
type Reason = "target" | "stop" | "timeout" | "liquidation";

interface Ranked { symbol: string; price: number; atrPct: number; volRatio: number | null; score: number; trend4h: "up" | "down" | "range" | null; change24hPct: number | null; ema20: number; side: Side }
interface DetailPosition { id: number; symbol: string; side: Side; entry: number; share: number; adds: number; target: number; stop: number | null; liq: number; price: number | null; roiPct: number | null; hours: number }
interface Detail {
  universe: { source: string; at: string | null; size: number; error: string | null };
  ranked: Ranked[];
  orders: { symbol: string; side: Side; entry: number; target: number; basis: Basis; offsetAtr: number }[];
  position: DetailPosition | null;
  resolved: { filled: number; cancelled: number; added: number; target: number; stop: number; timeout: number; liquidation: number };
  pnlPct: number;
  feePct: number;
  /** Проковзування ринкових виходів, % капіталу; 0 у ботів, які його не книжать. */
  slipPct?: number;
  fundingPct: number;
  chosen: string[];
  placed: number;
  open: number;
  /** Настрій ринку, за яким працювало сито режиму; null — сита немає. */
  bias?: "bull" | "bear" | "neutral" | null;
  skipped?: { symbol: string; reason: "level" | "side" | "regime" | "turnover" | "far" }[];
  note: string | null;
  errors: string[];
}
interface Position {
  id: number;
  opened_at: string;
  symbol: string;
  side: Side;
  leverage: number;
  share: number;
  entry: number;
  target: number;
  stop: number | null;
  liq: number;
  adds: number;
  status: "open" | "closed";
  closed_at: string | null;
  exit_price: number | null;
  reason: Reason | null;
  pnl_pct: number;
  fee_pct: number;
  slip_pct: number;
  funding_pct: number;
  funding_events: number;
  net_pct: number;
  body: { legs?: { at: string; price: number; share: number; kind: "entry" | "add" }[]; entry?: { basis?: Basis; offsetAtr?: number; volumeShare?: number | null } | null } | null;
}
interface Order {
  id: number;
  created_at: string;
  symbol: string;
  side: Side;
  kind: "entry" | "add";
  rank: number;
  price: number;
  atr: number;
  entry: number;
  target: number;
  stop: number | null;
  basis: Basis;
  offset_atr: number;
  status: "pending" | "cancelled" | "filled";
  resolved_at: string | null;
}
interface Page {
  bot: BotInfo;
  enabled: boolean;
  /** Поля сит є лише у двох молодших ботів (Counter Trend Short і Dual). */
  config: CounterConfig & Partial<DualExtras>;
  fees: { makerPct: number; takerPct: number };
  depositUsd: number | null;
  last: { at: string; status: string; error: string | null; detail: Detail } | null;
  cycles: { at: string; status: string; error: string | null; detail: Detail }[];
  period: { days: number; pnlPct: number; feePct: number; slipPct: number; fundingPct: number; netPct: number; aprPct: number | null; trades: number; busyDays: number };
  curve: { day: string; net: number }[];
  open: Position[];
  closed: Position[];
  closedSummary: { count: number; wins: number; netPct: number; byReason: { reason: string; count: number; netPct: number }[] };
  pending: Order[];
  orders: Order[];
}

const pctText = (v: number | null, digits = 2) => (v === null ? "—" : `${signed(v, digits)}%`);
const BIAS: Record<"bull" | "bear" | "neutral", string> = { bull: "бичачий", bear: "ведмежий", neutral: "нейтральний" };
const BASIS: Record<Basis, string> = { profile: "рівень обсягу", level: "підтримка/опір", trend: "відстань за трендом" };
const REASON: Record<Reason, { text: string; color: string }> = {
  target: { text: "тейк ✓", color: c.up },
  stop: { text: "стоп", color: c.down },
  timeout: { text: "за часом, у плюсі", color: c.blue },
  liquidation: { text: "ліквідація", color: c.down },
};

/** Шапка: назва й стан останньої години. Правила та перемикачі — унизу сторінки (`Rules`). */
function Header({ d }: { d: Page }) {
  const stale = d.last ? Date.now() - Date.parse(d.last.at) > 2 * 3_600_000 : false;
  return (
    <BotHead name={d.bot.name}>
      {d.last ? (
        <span style={{ fontSize: 12, color: stale ? c.orange : c.dim }}>
          Остання година: {day(d.last.at)}, {time(d.last.at)}
          {d.last.detail.bias ? ` · ринок ${BIAS[d.last.detail.bias]}` : ""}
          {d.enabled ? "" : " · бот вимкнено"}
          {stale ? " · давно не було циклу" : ""}
          {d.last.detail.note ? ` · ${d.last.detail.note}` : ""}
        </span>
      ) : (
        <span style={{ fontSize: 12, color: c.dim }}>Бот ще не мав жодної години: перша почнеться з найближчим запуском рушія.</span>
      )}
    </BotHead>
  );
}

/** Правила стратегії, перемикач бота, реальна торгівля й налаштування — унизу сторінки. */
function Rules({ d }: { d: Page }) {
  const cfg = d.config;
  const part = d.depositUsd ? ` (${Math.round(d.depositUsd / cfg.parts)}$ з ${Math.round(d.depositUsd)}$)` : "";
  return (
    <BotBottom id={d.bot.id} enabled={d.enabled} brief={d.bot.summary}>
      <p style={{ ...p, fontSize: 13 }}>
        Капітал ділиться на {plural(cfg.parts, "частину", "частини", "частин")}: одна позиція — {Math.round(100 / cfg.parts)}% капіталу{part} з плечем ×{cfg.leverage}. Поки позиції немає, щогодини беруться{" "}
        {cfg.pickN} найрухливіші монети з топ-{cfg.topN} і кожна отримує лімітку <b>проти тренду</b> на рівні з найбільшим обсягом за {Math.round(cfg.profileHours / 24)} діб
        (не ближче {cfg.minEntryAtr} і не далі {cfg.maxEntryAtr} ATR 1h; до мінімальної відстані додається відхилення ціни від EMA20 ×{cfg.trendFactor}, тож у сильному русі лімітка стоїть глибше). Перша, що виконалась,
        скасовує решту.
      </p>
      {!!cfg.maxEntryPct && (
        <p style={{ ...p, fontSize: 13 }}>
          Монета, якій ця глибина дає відстань більшу за <b>{cfg.maxEntryPct}% від ціни</b>, пропускається, а її місце дістається наступній у рейтингу. Глибину це не міняє: у найрухливіших монет
          ATR 1h буває 6–11% ціни, і {cfg.minEntryAtr} ATR перетворюються на 20–70% — такий ордер за годину життя не наливається ніколи.
        </p>
      )}
      {cfg.minEntryAtr >= 2 && (
        <p style={{ ...p, fontSize: 13 }}>
          Лімітка стоїть глибоко навмисно: тейк — це рух ціни на {(cfg.takePct / cfg.leverage).toFixed(1)}%, стоп — на {(cfg.stopPct / cfg.leverage).toFixed(1)}%, тож для беззбитковості потрібна влучність{" "}
          {Math.round((cfg.stopPct / (cfg.stopPct + cfg.takePct)) * 100)}%, а піднімає її лише краща ціна входу. Ціна цього — <b>рідкі угоди</b>: бот чекає глибокого проливу й більшість годин стоїть без позиції.
        </p>
      )}
      <p style={{ ...p, fontSize: 13 }}>
        {cfg.sides === "long" ? (
          <>
            Бот бере <b>лише лонги</b>: купує падіння, а ривки вгору не продає. Монета, що стоїть вище EMA20 1h, цієї години пропускається.
          </>
        ) : cfg.sides === "short" ? (
          <>
            Бот бере <b>лише шорти</b>: продає ривки вгору, а падінь не купує. Монета, що стоїть нижче EMA20 1h, цієї години пропускається.
          </>
        ) : (
          <>
            Бот бере <b>обидва боки</b>: падіння докуповує, ривки продає.
          </>
        )}{" "}
        {cfg.regime && cfg.regime !== "off" ? (
          <>
            Понад це стоїть <b>сито режиму</b>: {cfg.regime === "coin" ? "бік має збігатися з трендом самої монети (EMA200 4h)" : "бік має збігатися з настроєм ринку"}
            {cfg.regime === "both" ? " і з трендом самої монети" : ""} — падіння докуповуються лише в бичачому ринку, ривки продаються лише у ведмежому.
            {cfg.regime !== "coin" &&
              ` У нейтральному ринку бот ${cfg.neutral === "none" ? "не торгує зовсім" : cfg.neutral === "both" ? "бере обидва боки" : `бере лише ${cfg.neutral === "long" ? "лонги" : "шорти"}`}.`}{" "}
            {cfg.sides === "long"
              ? " Без цього сита той самий код дає −19.5% капіталу на рік замість +19.3%: у ведмежому ринку падіння не відкочуються, і саме там бот втрачав. Counter Trend іде поруч без сита — щоб живий ринок показав різницю."
              : " Без цього сита той самий код дає −88% капіталу на рік: ціна частіше вище EMA20 1h, тож шортових ліміток удвічі більше, вони першими займають єдине місце й витісняють лонги."}
          </>
        ) : (
          <>Сита режиму немає: бік залежить лише від того, де ціна відносно EMA20 1h.</>
        )}
      </p>
      {!!(cfg.minTurnoverM || cfg.slippagePct || cfg.fillDepthPct) && (
        <p style={{ ...p, fontSize: 13 }}>
          <b>Реальне виконання.</b> Цей бот рахує те, що рахував би рахунок на біржі, а не те, що найкраще виглядає на папері.{" "}
          {cfg.minTurnoverM ? `Монета з обігом менше ${cfg.minTurnoverM} млн $ за добу лімітки не отримує: на таких контрактах ціна Bybit ходить осторонь інших бірж. ` : ""}
          {cfg.fillDepthPct
            ? `Лімітка (і вхід, і тейк) зараховується, лише коли ціна пройшла її на ${cfg.fillDepthPct}%, а не торкнулась: на біржі ордер стоїть у черзі, і дотик-з-розворотом частіше не наливається — а це саме найкращі входи. `
            : ""}
          {cfg.slippagePct ? `Ринкові виходи — стоп, вихід за часом і ліквідація — коштують ${cfg.slippagePct}% ціни понад комісію. ` : ""}
          Решта правил збігається з Counter Trend до останнього значення, тож різниця двох кривих — це ціна паперового виконання.
        </p>
      )}
      <p style={{ ...p, fontSize: 13 }}>
        Тейк — {cfg.takePct}% від суми позиції (рух ціни на {(cfg.takePct / cfg.leverage).toFixed(1)}%). Якщо через {cfg.addAfterHours} год збиток дійшов до {cfg.addLossPct}% від
        суми позиції, бот добирає ще {cfg.maxAdds === 1 ? "одну частину" : `до ${cfg.maxAdds} частин`} далі проти тренду й переставляє тейк на {cfg.addTakePct}% — вихід майже в
        нуль.{" "}
        {cfg.stopPct > 0 ? (
          <>
            Стоп — {cfg.stopPct}% від суми позиції (рух ціни на {(cfg.stopPct / cfg.leverage).toFixed(1)}%), тобто збиток угоди обмежений{" "}
            {(cfg.stopPct / cfg.parts).toFixed(1)}% капіталу, а після добору — {((cfg.stopPct / cfg.parts) * (1 + cfg.maxAdds)).toFixed(1)}%.
            {cfg.stopPct < 40 && (
              <>
                {" "}
                Стоп стоїть близько до порога добору, тож до самого добору справа майже не доходить: у бектесті він не виконався ні разу. Щоб добір лишався частиною стратегії,
                стоп має бути від 45%.
              </>
            )}
          </>
        ) : (
          <>Стопа немає: збиткову позицію закриває лише ліквідація.</>
        )}{" "}
        Позиція в плюсі, що прожила {cfg.maxHoldHours} год, закривається за ринком{cfg.maxHoldHours <= 8 ? " — за бектестом такий короткий горизонт ріже саме переможців" : ""}.
        {cfg.hardHoldHours ? ` Через ${cfg.hardHoldHours} год позиція закривається за ринком і в мінусі.` : ""}
      </p>
    </BotBottom>
  );
}

function Risk({ d }: { d: Page }) {
  const cfg = d.config;
  const liqMove = (100 / cfg.leverage - 0.5).toFixed(1);
  return (
    <section style={{ ...card, borderColor: `${c.orange}66` }}>
      <h2 style={{ ...h2, color: c.orange }}>Чим ця стратегія ризикує</h2>
      <p style={{ ...p, fontSize: 13 }}>
        Угода асиметрична: тейк {cfg.takePct}% від суми позиції, стоп {cfg.stopPct > 0 ? `${cfg.stopPct}%` : "—"}, тож один стоп з'їдає{" "}
        {cfg.stopPct > 0 ? Math.round(cfg.stopPct / cfg.takePct) : "десятки"} виграшів. Після добору стоп рахується від більшої позиції, тобто коштує до{" "}
        −{Math.round((cfg.stopPct / cfg.parts) * (1 + cfg.maxAdds))}% капіталу бота. Добір проти тренду збільшує позицію саме там, де ринок проти неї.
      </p>
      <p style={{ ...p, fontSize: 13 }}>
        {cfg.stopPct > 0
          ? `Ліквідація стоїть далі за стоп: рух на ${liqMove}% проти позиції при плечі ×${cfg.leverage} проти ${(cfg.stopPct / cfg.leverage).toFixed(1)}% до стопа. Щоб дійти до неї, ціна мусить пройти стоп, тож у паперовому обліку ліквідації не буває — навіть у свічці, яка накрила обидва рівні, пишеться стоп. Захист це паперовий: на біржі в розриві ціни стоп виконується гірше за свою ціну, а в крайньому випадку позицію таки закриває ліквідація — це −${Math.round((100 / cfg.parts) * (1 + cfg.maxAdds))}% капіталу бота за одну угоду замість −${((cfg.stopPct / cfg.parts) * (1 + cfg.maxAdds)).toFixed(1)}%.`
          : `Стоп вимкнено (ctr_stop_pct = 0): збиткову позицію закриває лише ліквідація — рух на ${liqMove}% проти позиції з'їдає всю маржу, тобто −${Math.round((100 / cfg.parts) * (1 + cfg.maxAdds))}% капіталу бота за одну угоду. Бектест такого варіанта різко негативний.`}
      </p>
      <p style={{ ...dim, fontSize: 12 }}>
        Це паперовий бот: ордери на біржу не йдуть. Ліквідацію код рахує за формулою ізольованої маржі (1/плече мінус підтримуюча маржа 0.5%) і доходить до неї лише там, де
        стопа немає; на біржі вона спрацьовує трохи раніше через комісії та тарифну сітку, а в різкому русі — за гіршою ціною.
      </p>
    </section>
  );
}

function Summary({ d }: { d: Page }) {
  const s = d.period;
  return (
    <section style={card}>
      <h2 style={h2}>Результат</h2>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10 }}>
        <Stat label="Разом" value={s.days ? pctText(s.netPct) : "—"} color={s.days ? tone(s.netPct) : undefined} sub="капіталу, після комісій" />
        <Stat label="Річних" value={pctText(s.aprPct, 1)} color={s.aprPct === null ? undefined : tone(s.aprPct)} sub={s.aprPct === null ? "мало днів" : `за ${s.days} дн`} />
        <Stat
          label="Угод"
          value={String(s.trades)}
          sub={d.closedSummary.count ? `у плюсі ${d.closedSummary.wins} з ${d.closedSummary.count}` : "ще немає закритих"}
        />
      </div>
      {d.curve.length > 1 && <Spark values={[0, ...d.curve.map((x) => x.net)]} width={320} height={64} />}
      <span style={{ ...num, fontSize: 12, color: c.dim }}>
        рух цін {pctText(s.pnlPct)} · комісії −{s.feePct.toFixed(2)}%
        {s.slipPct > 0 ? ` · проковзування −${s.slipPct.toFixed(2)}%` : ""} · фандинг {pctText(s.fundingPct)} · зайнято{" "}
        {s.days ? Math.round((s.busyDays / s.days) * 100) : 0}% днів
      </span>
      {d.closedSummary.count > 0 && (
        <span style={{ ...num, fontSize: 12, color: c.dim }}>
          {d.closedSummary.byReason
            .filter((r) => r.count)
            .map((r) => `${REASON[r.reason as Reason].text}: ${r.count} (${pctText(r.netPct)})`)
            .join(" · ")}
        </span>
      )}
    </section>
  );
}

/** Відкрита позиція: середній вхід, тейк, ціна ліквідації й поточний стан. */
function OpenPosition({ d }: { d: Page }) {
  const pos = d.open[0];
  const live = d.last?.detail.position ?? null;
  if (!pos) return null;
  const price = live && live.symbol === pos.symbol ? live.price : null;
  const roi = price === null ? null : ((price - pos.entry) / pos.entry) * (pos.side === "long" ? 1 : -1) * pos.leverage * 100;
  // Шкала від найближчого примусового виходу (стоп, а без нього ліквідація) до тейка.
  const floor = pos.stop ?? pos.liq;
  const span = Math.abs(pos.target - floor);
  const at = (v: number) => (span > 0 ? Math.max(0, Math.min(1, Math.abs(v - floor) / span)) : 0.5);
  return (
    <section style={card}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <h2 style={h2}>Відкрита позиція</h2>
        <Pill color={SIDE[pos.side].color} style={{ marginLeft: "auto" }}>
          {SIDE[pos.side].icon} {SIDE[pos.side].text} ×{pos.leverage}
        </Pill>
      </div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 20, fontWeight: 800 }}>{coin(pos.symbol)}</span>
        <span style={{ ...num, fontSize: 20, fontWeight: 800, color: roi === null ? c.dim : tone(roi) }}>{roi === null ? "—" : `${signed(roi, 1)}%`}</span>
        <span style={{ fontSize: 12, color: c.dim }}>від суми позиції · {pctText(roi === null ? null : roi * pos.share, 2)} капіталу</span>
      </div>
      <Meter value={price === null ? null : at(price)} marker={at(pos.entry)} color={roi !== null && roi >= 0 ? c.up : c.orange} />
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: c.faint }}>
        <span>
          {pos.stop === null ? "ліквідація" : "стоп"} {fmtPrice(floor)}
        </span>
        <span>тейк {fmtPrice(pos.target)}</span>
      </div>
      <span style={{ ...num, fontSize: 12, color: c.dim }}>
        середній вхід {fmtPrice(pos.entry)} · ціна {price === null ? "—" : fmtPrice(price)} · маржа {Math.round(pos.share * 100)}% капіталу · доборів {pos.adds} з{" "}
        {d.config.maxAdds} · ліквідація {fmtPrice(pos.liq)} · відкрита {day(pos.opened_at)} {time(pos.opened_at)}
      </span>
      {pos.body?.legs && pos.body.legs.length > 1 && (
        <span style={{ ...num, fontSize: 12, color: c.dim }}>
          входи: {pos.body.legs.map((l) => `${l.kind === "add" ? "добір " : ""}${fmtPrice(l.price)} (${time(l.at)})`).join(" · ")}
        </span>
      )}
      {d.pending.some((o) => o.kind === "add") && (
        <span style={{ fontSize: 12, color: c.orange }}>
          Добір чекає на {d.pending.filter((o) => o.kind === "add").map((o) => fmtPrice(o.entry)).join(", ")}: після нього тейк стане {d.config.addTakePct}% від суми позиції.
        </span>
      )}
    </section>
  );
}

/**
 * Графік монети з ліміткою: де стоїть лімітка, тейк і стоп відносно ціни за дві доби.
 * Монета вибирається перемикачем, бо ціни різних монет на одній шкалі не поміщаються.
 */
function PendingChart({ rows, selected, onSelect }: { rows: Order[]; selected: string; onSelect: (s: string) => void }) {
  const o = rows.find((x) => x.symbol === selected) ?? rows[0]!;
  const live = useLivePrice(o.symbol);
  const { candles } = useCandles(o.symbol, "1h", 48);
  const price = live ?? o.price;
  const levels = [
    { price: o.entry, color: c.blue, label: `лімітка ${fmtPrice(o.entry)}` },
    { price: o.target, color: c.up, label: `тейк ${fmtPrice(o.target)}` },
    ...(o.stop === null ? [] : [{ price: o.stop, color: c.down, label: `стоп ${fmtPrice(o.stop)}` }]),
  ];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {rows.length > 1 && <Segmented options={rows.map((x) => [x.symbol, coin(x.symbol)] as [string, string])} value={o.symbol} onChange={onSelect} size="sm" />}
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ fontSize: 18, fontWeight: 800 }}>{coin(o.symbol)}</span>
        <span style={{ color: SIDE[o.side].color, fontSize: 13, fontWeight: 600 }}>
          {SIDE[o.side].icon} {SIDE[o.side].text}
        </span>
        <span style={{ ...num, marginLeft: "auto", fontSize: 15, fontWeight: 600 }}>{fmtPrice(price)}</span>
        {live !== null && <LiveDot />}
      </div>
      {candles?.length ? <PriceChart candles={candles} live={live} height={170} levels={levels} /> : <Skeleton height={190} />}
      <span style={{ ...num, fontSize: 12, color: c.dim }}>
        лімітка на {Math.abs(((o.entry - price) / price) * 100).toFixed(2)}% {o.entry < price ? "нижче" : "вище"} ціни · {BASIS[o.basis]}
        {o.stop === null ? " · стопа немає" : ` · від лімітки до стопа ${Math.abs(((o.stop - o.entry) / o.entry) * 100).toFixed(2)}%`}
      </span>
    </div>
  );
}

/** Лімітки, що чекають виконання. */
function Pending({ d }: { d: Page }) {
  const rows = d.pending.filter((o) => o.kind === "entry");
  const [sel, setSel] = useState<string | null>(null);
  if (d.open.length) return null;
  const selected = sel && rows.some((o) => o.symbol === sel) ? sel : (rows[0]?.symbol ?? "");
  return (
    <section style={{ ...card, gap: 12 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <h2 style={{ ...h2, flex: "0 0 auto" }}>Лімітки</h2>
        <span style={{ fontSize: 12, color: c.dim, marginLeft: "auto" }}>проти тренду · перша виконана скасує решту</span>
      </div>
      {rows.length === 0 && <p style={dim}>Зараз ліміток немає: або бот вимкнено, або цієї години не було придатних монет.</p>}
      {rows.length > 0 && <PendingChart rows={rows} selected={selected} onSelect={setSel} />}
      <div>
        {rows.map((o) => {
          const on = o.symbol === selected;
          return (
            <button
              key={o.id}
              type="button"
              onClick={() => setSel(o.symbol)}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 3,
                width: "100%",
                textAlign: "left",
                padding: "8px 6px",
                margin: 0,
                border: 0,
                borderBottom: `1px solid ${c.line}`,
                borderRadius: 8,
                background: on ? c.card2 : "transparent",
                color: c.ink,
                font: "inherit",
                cursor: "pointer",
              }}
              aria-pressed={on}
            >
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 14, width: "100%" }}>
                <span style={{ fontWeight: 600 }}>
                  {coin(o.symbol)} <span style={{ color: SIDE[o.side].color }}>{SIDE[o.side].icon} {SIDE[o.side].text}</span>
                </span>
                <span style={{ ...num }}>{fmtPrice(o.entry)}</span>
              </div>
              <span style={{ ...num, fontSize: 12, color: c.dim }}>
                ціна {fmtPrice(o.price)} · {o.offset_atr} ATR від ціни ({(((o.entry - o.price) / o.price) * 100).toFixed(2)}%) · {BASIS[o.basis]} · тейк {fmtPrice(o.target)}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

/** Рейтинг монет останньої години: сила руху й бік, у який бот входив би. */
/** Монети, які цикл пропустив із цієї причини. */
const skippedFor = (det: Detail, reason: "level" | "side" | "regime" | "turnover" | "far") => (det.skipped ?? []).filter((x) => x.reason === reason).map((x) => x.symbol);

function Ranking({ d }: { d: Page }) {
  const det = d.last?.detail;
  if (!det || !det.ranked.length) return null;
  const max = Math.max(...det.ranked.map((r) => r.score), 0.001);
  const chosen = new Set(det.chosen);
  return (
    <section style={card}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <h2 style={h2}>Сила руху</h2>
        <span style={{ fontSize: 12, color: c.dim, marginLeft: "auto" }}>
          {det.universe.size} монет · {det.universe.source === "coingecko" ? "топ за капіталізацією" : "стартовий список"}
        </span>
      </div>
      {det.ranked.slice(0, 12).map((r) => (
        <div key={r.symbol} style={{ display: "grid", gridTemplateColumns: "76px minmax(0, 1fr) 64px", alignItems: "center", gap: 8, fontSize: 13 }}>
          <span style={{ fontWeight: chosen.has(r.symbol) ? 700 : 500, color: chosen.has(r.symbol) ? c.ink : c.dim }}>
            {coin(r.symbol)} <span style={{ color: SIDE[r.side].color }}>{SIDE[r.side].icon}</span>
          </span>
          <Meter value={Math.max(0, Math.min(1, r.score / max))} color={chosen.has(r.symbol) ? c.blue : c.faint} />
          <span style={{ ...num, textAlign: "right", color: c.dim }}>{r.atrPct.toFixed(2)}%</span>
        </div>
      ))}
      <span style={{ fontSize: 11, color: c.faint }}>Бал руху — ATR% × √активності обсягу. Стрілка — бік лімітки: проти руху монети відносно EMA20 1h.</span>
      {skippedFor(det, "turnover").length > 0 && (
        <span style={{ fontSize: 11, color: c.faint }}>
          За ситом обігу (менше {d.config.minTurnoverM} млн $ за добу) цієї години пропущено: {skippedFor(det, "turnover").map(coin).join(", ")}.
        </span>
      )}
      {skippedFor(det, "far").length > 0 && (
        <span style={{ fontSize: 11, color: c.faint }}>
          Лімітка стояла б далі ніж за {d.config.maxEntryPct}% від ціни (в ATR глибина та сама, але монета надто рухлива), тож місце віддано наступним: {skippedFor(det, "far").map(coin).join(", ")}.
        </span>
      )}
      {det.errors.length > 0 && <p style={{ ...dim, fontSize: 12, color: c.orange }}>Помилки: {det.errors.slice(0, 3).join("; ")}</p>}
    </section>
  );
}

/**
 * Рядок закритої позиції: два рядки й нічого більше.
 *
 * Третій рядок (маржа, рух ціни, комісії, фандинг, результат від суми позиції) прибрано на прохання
 * користувача: ці числа однакові майже в кожної позиції (частка капіталу й плече задані в налаштуваннях),
 * а список через них ставав утричі довшим за свій зміст. Підсумок комісій і фандингу є в «Результаті».
 */
function PositionRow({ x }: { x: Position }) {
  const hours = (Date.parse(x.closed_at ?? new Date().toISOString()) - Date.parse(x.opened_at)) / 3_600_000;
  const reason = x.reason ? REASON[x.reason] : null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2, padding: "7px 0", borderBottom: `1px solid ${c.line}` }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 14 }}>
        <span style={{ fontWeight: 600 }}>
          {coin(x.symbol)} <span style={{ color: SIDE[x.side].color }}>{SIDE[x.side].icon}</span>
          {x.adds > 0 && <span style={{ color: c.orange, fontSize: 12 }}> +{x.adds}</span>}
        </span>
        <span style={{ ...num, fontWeight: 700, color: tone(x.net_pct) }}>{pctText(x.net_pct, 2)}</span>
      </div>
      <span style={{ ...num, fontSize: 12, color: c.dim }}>
        {day(x.opened_at)} {time(x.opened_at)} · {hours.toFixed(1)} год · {fmtPrice(x.entry)} → {x.exit_price === null ? "—" : fmtPrice(x.exit_price)}
        {reason ? <span style={{ color: reason.color }}> · {reason.text}</span> : ""}
      </span>
    </div>
  );
}

/**
 * Перший віджет сторінки: що бот наторгував насправді.
 *
 * Перемикач періоду стоїть тут, а не внизу з рештою перемикачів, бо він фільтрує саме цей список
 * (і «Результат» під ним) — унизу було б незрозуміло, чому верхні числа змінились.
 */
function Closed({ d, period, onPeriod }: { d: Page; period: Period; onPeriod: (p: Period) => void }) {
  const [limit, setLimit] = useState(8);
  const s = d.closedSummary;
  return (
    <section style={card} className="rise">
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <h2 style={h2}>Закриті позиції</h2>
        <span style={{ ...num, marginLeft: "auto", fontSize: 18, fontWeight: 800, color: s.count ? tone(s.netPct) : c.dim }}>{s.count ? pctText(s.netPct) : "—"}</span>
      </div>
      <Segmented options={PERIODS} value={period} onChange={onPeriod} size="sm" />
      {s.count > 0 && (
        <span style={{ ...num, fontSize: 12, color: c.dim }}>
          {s.count} угод · у плюсі {s.wins} · капіталу бота після комісій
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

function Journal({ cycles }: { cycles: Page["cycles"] }) {
  return (
    <section style={card}>
      <h2 style={h2}>Журнал годин</h2>
      {cycles.length === 0 && <p style={dim}>Ще порожньо.</p>}
      {cycles.map((x) => {
        const r = x.detail.resolved;
        return (
          <div key={x.at} style={{ display: "flex", flexDirection: "column", gap: 2, padding: "6px 0", borderBottom: `1px solid ${c.line}`, fontSize: 12 }}>
            <div style={{ display: "flex", gap: 8 }}>
              <span style={{ ...num, color: c.dim }}>
                {day(x.at)} {time(x.at)}
              </span>
              <span style={{ fontWeight: 600 }}>{x.detail.position ? `${coin(x.detail.position.symbol)} у позиції` : x.detail.chosen.map(coin).join(", ") || "—"}</span>
              {x.detail.position?.roiPct !== undefined && x.detail.position?.roiPct !== null && (
                <span style={{ ...num, marginLeft: "auto", color: tone(x.detail.position.roiPct) }}>{signed(x.detail.position.roiPct, 1)}%</span>
              )}
            </div>
            <span style={{ ...num, color: c.dim }}>
              ліміток {x.detail.placed} · виконано {r.filled} · знято {r.cancelled} · доборів {r.added} · тейк {r.target} · стоп {r.stop ?? 0} · за часом {r.timeout} ·
              ліквідацій {r.liquidation}
            </span>
            {(x.detail.note || x.error) && <span style={{ color: c.orange }}>{x.detail.note ?? x.error}</span>}
          </div>
        );
      })}
    </section>
  );
}

/** Сторінка будь-якого контртрендового бота: різняться лише ідентифікатором і карткою бектесту. */
export function CounterView({ id, onBack }: { id: CounterBotId; onBack: () => void }) {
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
          <OpenPosition d={data} />
          <Pending d={data} />
          <Summary d={data} />
          <Ranking d={data} />
          <Risk d={data} />
          <PctBacktest b={id === "ctr" ? COUNTER_BACKTEST : DUAL_BACKTEST[id]} />
          <Journal cycles={data.cycles} />
          <Rules d={data} />
          <p style={{ ...dim, fontSize: 11 }}>
            <span style={label}>Паперова торгівля</span> Ордери на біржу не йдуть, торгових ключів немає. Виконання рахує код за свічками 15m Bybit: лімітка виконується, лише
            коли ціна її пройшла; у свічці входу й добору перевіряється лише ліквідація. Комісії: вхід і добір maker {data.fees.makerPct}%, тейк maker, закриття за ринком і
            ліквідація taker {data.fees.takerPct}%. Фандинг нараховується на виході за ставками Bybit, тож у відкритої позиції він ще не врахований.
          </p>
        </>
      )}
    </>
  );
}
