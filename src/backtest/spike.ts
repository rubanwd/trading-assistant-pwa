/**
 * Бектест бота Volume Spike. Локально, не на Cloudflare.
 *
 * Відмінність від бектесту Event Driven: той міряє ціновий відпечаток події на вузькому списку монет і
 * чесно каже, що новини не бачить. Тут новини немає взагалі — тригером є сам стрибок обсягу, — тож
 * бектест міряє бота повністю: і тригер, і геометрію, і портфель. Правила ті самі (`detectSpikes`,
 * `eventOrder`, `resolveEvent` з `worker/bots/event`), змінюється лише те, звідки беруться події.
 *
 * Пам'ять. Широкий список — це 86 монет × 3 роки свічок 5m, тобто десятки мільйонів свічок: разом вони
 * в пам'ять не влізають. Тому монети проходять по одній: поки монета в пам'яті, рахуються і її події, і
 * паперове виконання кожної з них, а портфельні обмеження (місця й пауза по монеті) накладаються потім,
 * на зведений потік. Це те саме, що рахувати все разом: результат окремої угоди не залежить від того,
 * які ще угоди взяв бот, а обмеження лише викидають угоди з потоку.
 */

import {
  detectSpikes,
  eventFeeR,
  eventOrder,
  resolveEvent,
  tradeSide,
  type EventRules,
  type EventStatus,
  type Spike,
} from "../worker/bots/event";
import type { Candle } from "../worker/market/types";
import type { Fees, Side } from "../shared/risk";

const HOUR = 60 * 60_000;
const r3 = (v: number) => Number(v.toFixed(3));

/** Геометрія угоди й витрати: те, що не залежить від порогів детектора. */
export interface SpikeBacktestConfig {
  rules: EventRules;
  /** Скільки позицій разом. */
  maxPositions: number;
  fees: Fees;
  /** Проковзування на виконаннях за ринком, %. Тейк лімітний, тож його не торкається. */
  slippagePct: number;
}

export interface SpikeTrade {
  symbol: string;
  /** Час закриття свічки стрибка. */
  at: number;
  entryAt: number;
  side: Side;
  /** Бік самого руху (при direction=fade не дорівнює side). */
  moveSide: Side;
  ret: number;
  volMult: number;
  moveMult: number;
  atr1h: number;
  entry: number;
  stop: number;
  target: number;
  status: EventStatus;
  resolvedAt: number | null;
  exitPrice: number | null;
  /** До комісій. */
  resultR: number | null;
  feeR: number;
  /** Після комісій: саме це йде в підсумки. */
  netR: number | null;
  holdHours: number | null;
  /** Затримка входу, хв: один і той самий стрибок рахується на кожному значенні окремо. */
  latencyMin: number;
  /** Обіг монети за добу перед стрибком, млн USDT: чи залежить перевага від ліквідності. */
  turnoverM: number;
}

/**
 * Усі стрибки однієї монети, доведені до виходу, без портфельних обмежень.
 *
 * `latencies` — затримки входу в хвилинах: цикл рушія бачить свічку не одразу, і кожне значення дає
 * свій набір угод на тих самих стрибках. `thresholds` відсікає стрибки ще до виконання: детектор
 * шукає за найслабшими порогами набору, а виконання рахується лише для тих, що проходять хоч один
 * варіант — інакше сітка перебирала б мільйони свічок.
 */
export function symbolTrades(
  symbol: string,
  m5: Candle[],
  h1: Candle[],
  bt: SpikeBacktestConfig,
  latencies: number[],
  passes: (s: Spike) => boolean = () => true,
): SpikeTrade[] {
  if (!m5.length || !h1.length) return [];
  const spikes = detectSpikes(m5, h1, bt.rules);
  // Обіг у грошах за вікно перед стрибком: обсяг свічки × її закриття, префіксною сумою.
  const quote = new Float64Array(m5.length + 1);
  for (let i = 0; i < m5.length; i++) {
    const c = m5[i]!;
    quote[i + 1] = quote[i]! + (Number.isFinite(c.volume) ? c.volume * c.close : 0);
  }
  const turnoverAt = (index: number) => {
    const from = Math.max(0, index - bt.rules.volWindow);
    return (quote[index]! - quote[from]!) / 1e6;
  };
  const slip = Math.max(0, bt.slippagePct) / 100;
  const maxHoldMs = bt.rules.maxHoldHours * HOUR;
  const now = m5[m5.length - 1]!.closeTime;
  const out: SpikeTrade[] = [];

  for (const spike of spikes) {
    if (!passes(spike)) continue;
    const side = tradeSide(spike, bt.rules);
    if (!side) continue;
    const sign = side === "long" ? 1 : -1;
    const turnoverM = Number(turnoverAt(spike.index).toFixed(2));
    for (const latencyMin of latencies) {
      const entryIdx = spike.index + Math.max(0, Math.round(latencyMin / 5));
      const entryCandle = m5[entryIdx];
      // Вхід уже за межами історії: стрибок в угоду не йде.
      if (!entryCandle) continue;
      // Вхід за ринком: проковзування проти нас.
      const entry = entryCandle.close * (1 + sign * slip);
      const order = eventOrder(side, entry, spike.atr1h, bt.rules);
      if (!order) continue;
      const entryAt = entryCandle.closeTime;
      const res = resolveEvent({ ...order, entryAt, maxHoldMs }, m5, now, entryIdx);

      // Виходи за ринком (стоп і час) теж платять проковзування; тейк — лімітка.
      let exitPrice = res.exitPrice;
      let resultR = res.resultR;
      if (exitPrice !== null && (res.status === "stop" || res.status === "timeout")) {
        exitPrice = exitPrice * (1 - sign * slip);
        const risk = Math.abs(order.entry - order.stop);
        resultR = risk > 0 ? r3(((exitPrice - order.entry) / risk) * sign) : null;
      }
      const fee = eventFeeR(order, res.status, exitPrice, bt.fees);
      out.push({
        symbol,
        at: spike.at,
        entryAt,
        side,
        moveSide: spike.moveSide,
        ret: r3(spike.ret),
        volMult: spike.volMult,
        moveMult: spike.moveMult,
        atr1h: spike.atr1h,
        entry: order.entry,
        stop: order.stop,
        target: order.target,
        status: res.status,
        resolvedAt: res.resolvedAt,
        exitPrice,
        resultR,
        feeR: fee,
        netR: resultR === null ? null : r3(resultR - fee),
        holdHours: res.resolvedAt === null ? null : Number(((res.resolvedAt - entryAt) / HOUR).toFixed(2)),
        latencyMin,
        turnoverM,
      });
    }
  }
  return out;
}

/**
 * Портфель: з усіх стрибків лишаються ті, які бот справді взяв би.
 *
 * Порядок саме такий, як у живому боті: пауза по монеті вважається від останньої ВЗЯТОЇ угоди, а місце
 * займається з моменту стрибка, а не входу (інакше більша затримка сама собою звільняла б місця, і угоди
 * на різних затримках не можна було б порівнювати).
 */
export function selectTrades(
  all: SpikeTrade[],
  rules: Pick<EventRules, "cooldownHours">,
  maxPositions: number,
  window?: { start: number; end: number },
): SpikeTrade[] {
  const cooldown = rules.cooldownHours * HOUR;
  const sorted = [...all].sort((a, b) => a.at - b.at || a.symbol.localeCompare(b.symbol));
  const live: { heldFrom: number; resolvedAt: number | null }[] = [];
  const lastTaken = new Map<string, number>();
  const out: SpikeTrade[] = [];

  for (const t of sorted) {
    if (window && (t.at < window.start || t.at > window.end)) continue;
    const since = lastTaken.get(t.symbol);
    if (since !== undefined && t.at - since < cooldown) continue;
    const busy = live.filter((p) => p.heldFrom <= t.at && (p.resolvedAt === null || p.resolvedAt > t.at)).length;
    if (busy >= maxPositions) continue;
    lastTaken.set(t.symbol, t.at);
    live.push({ heldFrom: t.at, resolvedAt: t.resolvedAt });
    out.push(t);
  }
  return out;
}

/** Пороги детектора: саме їх перебирає сітка. Решта правил (геометрія, час) у сітку не входить. */
export interface SpikeThresholds {
  minVolMult: number;
  minMoveMult: number;
  maxMoveMult: number;
  minMovePct: number;
  /** Обіг монети за добу перед стрибком, не менше, млн USDT. 0 — без порога. */
  minTurnoverM?: number;
}

export const spikePasses = (t: SpikeThresholds) => (s: Spike) =>
  s.volMult >= t.minVolMult &&
  s.moveMult >= t.minMoveMult &&
  (t.maxMoveMult <= 0 || s.moveMult <= t.maxMoveMult) &&
  Math.abs(s.ret) * 100 >= t.minMovePct;

/** Той самий відбір, але на вже порахованих угодах: пороги лишають частину стрибків. */
export const filterTrades = (all: SpikeTrade[], t: SpikeThresholds, latencyMin: number): SpikeTrade[] =>
  all.filter(
    (x) =>
      x.latencyMin === latencyMin &&
      x.volMult >= t.minVolMult &&
      x.moveMult >= t.minMoveMult &&
      (t.maxMoveMult <= 0 || x.moveMult <= t.maxMoveMult) &&
      Math.abs(x.ret) * 100 >= t.minMovePct &&
      x.turnoverM >= (t.minTurnoverM ?? 0),
  );
