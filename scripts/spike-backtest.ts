/**
 * Бектест бота Volume Spike. Локально, не на Cloudflare:
 *   npm run backtest:spike
 *   npm run backtest:spike -- --top 50                 # вузькіший список
 *   npm run backtest:spike -- --latency 30             # вхід через 30 хв після стрибка
 *   npm run backtest:spike -- --grid --train-to 2025-10
 *
 * Свічки 5m і 1h з публічного архіву data.binance.vision (кеш у .backtest/cache).
 *
 * Що саме міряється. Тут немає нічого, чого не бачить бектест: тригер — сам стрибок обсягу на свічці 5m,
 * і він же тригер живого бота. Це головна відмінність від бектесту Event Driven, де подію підміняв її
 * ціновий відпечаток, а новини бектест не бачив зовсім.
 *
 * Список монет. Типово широкий (`--list broad`): монети, що в різні роки з 2021-го входили до
 * найліквідніших на ф'ючерсах Binance, разом із тими, що потім обвалились чи зникли (LUNA, FTT).
 * Це важливо: якщо взяти сьогоднішній топ і міряти три роки назад, у вибірці не буде жодної монети,
 * яка за цей час померла, а бот у проді саме на таких і натрапить. `--list bots` дає стартовий
 * список ботів (сьогоднішній топ) — ним можна подивитись на зсув.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  BOT_FALLBACK,
  EVENT_DIRECTIONS,
  EVENT_SIDES,
  SPIKE_DEFAULTS,
  type EventDirection,
  type EventSides,
} from "../src/shared/bots";
import { shiftMonth } from "../src/backtest/data";
import { loadFine, ROOT } from "../src/backtest/load";
import { CANDIDATES } from "../src/backtest/universe";
import { eventReport, eventSummary, eventTradesCsv, formatEventReport, type EventSummary } from "../src/backtest/event";
import {
  filterTrades,
  selectTrades,
  spikePasses,
  symbolTrades,
  type SpikeBacktestConfig,
  type SpikeThresholds,
  type SpikeTrade,
} from "../src/backtest/spike";
import type { EventRules } from "../src/worker/bots/event";

// Затримка входу: цикл рушія прокидається о :03 і :33, тож стрибок він бачить у середньому через чверть години.
const D = { ...SPIKE_DEFAULTS, latencyMin: 15 };
const LATENCIES = [0, 5, 15, 30, 60];
/** Сітка порогів. Потік стрибків для неї будується найслабшими значеннями, далі лише фільтрується. */
const GRID_VOLS = [5, 10, 20, 30];
const GRID_MOVES = [2, 3, 5];
const GRID_MAX_MOVES = [0, 7, 10, 15];

const HELP = `Бектест бота Volume Spike: стрибок обсягу на свічці 5m як тригер, широкий список монет.

  npm run backtest:spike -- [параметри]

  --from YYYY-MM      перший місяць (2023-11)
  --to YYYY-MM        останній місяць (попередній повний місяць)
  --list S            broad | bots: широкий список з мертвими монетами чи стартовий список ботів (broad)
  --top N             скільки монет узяти зі списку (усі)
  --symbols A,B       свій список монет
  --window N          вікно порівняння, свічок 5m (${D.volWindow})
  --vol N             обсяг свічки стрибка, разів до середнього (${D.minVolMult})
  --move N            рух свічки стрибка, разів до типового (${D.minMoveMult})
  --max-move N        верхня межа руху, 0 — без межі (${D.maxMoveMult})
  --min-move N        нижня межа руху, % (${D.minMovePct})
  --turnover N        обіг монети за добу перед стрибком, не менше, млн USDT (${D.minTurnoverM})
  --cooldown N        пауза для монети після угоди, год (${D.cooldownHours})
  --direction S       momentum | fade: у бік руху чи проти (${D.direction})
  --sides S           both | long | short (${D.sides})
  --latency N         затримка входу від закриття свічки стрибка, хв (${D.latencyMin})
  --stop N            стоп за входом, ATR 1h (${D.stopAtr})
  --min-stop N        стоп не ближче, % (${D.minStopPct})
  --target N          тейк, R (${D.targetR})
  --hold N            найдовше тримати, год (${D.maxHoldHours})
  --max-pos N         позицій разом (${D.maxPositions})
  --maker N --taker N --slippage N   комісії й проковзування, % (0.02, 0.05, 0.02)
  --test-from YYYY-MM початок тестового періоду (останні 12 повних місяців)
  --grid              підбір порогів на --from..--train-to і перевірка найкращих на решті
  --train-to YYYY-MM  кінець навчального періоду для --grid (2025-10)
  --out DIR           куди писати звіт (.backtest/out/spk_<from>_<to>)
`;

const num = (v: string | undefined, fallback: number) => {
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`не число: ${v}`);
  return n;
};

const monthStart = (m: string) => Date.parse(`${m}-01T00:00:00Z`);
const monthEnd = (m: string) => Date.parse(`${shiftMonth(m, 1)}-01T00:00:00Z`) - 1;
const err = (l: string) => process.stderr.write(l + "\n");
const pct = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(3)}`;

async function main() {
  const { values } = parseArgs({
    options: {
      from: { type: "string" }, to: { type: "string" }, list: { type: "string" }, top: { type: "string" }, symbols: { type: "string" },
      window: { type: "string" }, vol: { type: "string" }, move: { type: "string" }, "max-move": { type: "string" },
      "min-move": { type: "string" }, turnover: { type: "string" }, cooldown: { type: "string" }, direction: { type: "string" }, sides: { type: "string" },
      latency: { type: "string" }, stop: { type: "string" }, "min-stop": { type: "string" }, target: { type: "string" },
      hold: { type: "string" }, "max-pos": { type: "string" }, maker: { type: "string" }, taker: { type: "string" },
      slippage: { type: "string" }, "test-from": { type: "string" }, grid: { type: "boolean" }, "train-to": { type: "string" },
      out: { type: "string" }, help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return console.log(HELP);

  const to = values.to ?? shiftMonth(new Date().toISOString().slice(0, 7), -1);
  const from = values.from ?? "2023-11";
  if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to) || from > to) throw new Error("--from і --to у форматі YYYY-MM, from не пізніше to");

  const list = values.list ?? "broad";
  if (list !== "broad" && list !== "bots") throw new Error("--list: broad або bots");
  const base = values.symbols
    ? values.symbols.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean)
    : list === "broad"
      ? CANDIDATES
      : BOT_FALLBACK;
  const symbols = values.top ? base.slice(0, Math.max(1, Math.round(num(values.top, base.length)))) : base;

  const direction = (values.direction ?? D.direction) as EventDirection;
  if (!EVENT_DIRECTIONS.includes(direction)) throw new Error("--direction: momentum або fade");
  const sides = (values.sides ?? D.sides) as EventSides;
  if (!EVENT_SIDES.includes(sides)) throw new Error("--sides: both, long або short");

  const rules: EventRules = {
    volWindow: num(values.window, D.volWindow),
    minVolMult: num(values.vol, D.minVolMult),
    minMoveMult: num(values.move, D.minMoveMult),
    maxMoveMult: num(values["max-move"], D.maxMoveMult),
    minMovePct: num(values["min-move"], D.minMovePct),
    stopAtr: num(values.stop, D.stopAtr),
    minStopPct: num(values["min-stop"], D.minStopPct),
    targetR: num(values.target, D.targetR),
    maxHoldHours: num(values.hold, D.maxHoldHours),
    cooldownHours: num(values.cooldown, D.cooldownHours),
    direction,
    sides,
  };
  const minTurnoverM = num(values.turnover, D.minTurnoverM);
  const maxPositions = Math.max(1, Math.round(num(values["max-pos"], D.maxPositions)));
  const latency = num(values.latency, D.latencyMin);
  const grid = values.grid === true;
  const slippagePct = num(values.slippage, 0.02);

  const bt: SpikeBacktestConfig = {
    // Детектор має віддати всі стрибки, які може захотіти сітка, тож пороги тут найслабші з потрібних.
    rules: grid
      ? { ...rules, minVolMult: Math.min(rules.minVolMult, ...GRID_VOLS), minMoveMult: Math.min(rules.minMoveMult, ...GRID_MOVES), maxMoveMult: 0 }
      : rules,
    maxPositions,
    fees: { makerPct: num(values.maker, 0.02), takerPct: num(values.taker, 0.05) },
    slippagePct,
  };
  // У сітці затримка одна (та, що буде в проді): інакше кожен стрибок множився б ще на п'ять.
  const latencies = grid ? [latency] : LATENCIES;

  const start = monthStart(from);
  const end = monthEnd(to);
  const testFrom = values["test-from"] ?? shiftMonth(to, -11);
  const trainTo = values["train-to"] ?? "2025-10";

  err(`Монет у списку: ${symbols.length} · ${from} — ${to} · затримка ${latencies.join("/")} хв`);
  err(`Пороги детектора: обсяг ≥ ${bt.rules.minVolMult}× · рух ≥ ${bt.rules.minMoveMult}σ${grid ? " (найслабші з сітки)" : ""} · обіг ≥ ${minTurnoverM} млн`);

  // Монети проходять по одній: разом свічки 5m у пам'ять не влізають.
  const all: SpikeTrade[] = [];
  const passed: string[] = [];
  let done = 0;
  for (const symbol of symbols) {
    done++;
    const t0 = Date.now();
    const m5map = await loadFine([symbol], "5m", from, to, () => {}, { warmupMonths: 1, concurrency: 12 });
    const m5 = m5map.get(symbol);
    if (!m5?.length) {
      err(`  ${done}/${symbols.length} ${symbol}: немає свічок 5m, пропускаю`);
      continue;
    }
    const h1map = await loadFine([symbol], "1h", from, to, () => {}, { warmupMonths: 2, concurrency: 12 });
    const h1 = h1map.get(symbol);
    if (!h1?.length) {
      err(`  ${done}/${symbols.length} ${symbol}: немає свічок 1h, пропускаю`);
      continue;
    }
    const trades = symbolTrades(symbol, m5, h1, bt, latencies, grid ? () => true : spikePasses(rules));
    all.push(...trades);
    passed.push(symbol);
    err(`  ${done}/${symbols.length} ${symbol}: свічок ${m5.length}, угод ${trades.length} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  }
  err(`Монет з даними: ${passed.length} · угод до портфеля: ${all.length}`);

  const outDir = values.out ?? join(ROOT, "out", `spk_${from}_${to}`);
  await mkdir(outDir, { recursive: true });

  const windowAll = { start, end };
  const take = (t: SpikeThresholds & { cooldownHours: number }, latencyMin: number, w?: { start: number; end: number }) =>
    selectTrades(filterTrades(all, t, latencyMin), t, maxPositions, w);

  if (grid) {
    const trainWindow = { start, end: monthEnd(trainTo) };
    const testWindow = { start: monthStart(shiftMonth(trainTo, 1)), end };
    const rows: { label: string; train: EventSummary; test: EventSummary; perDayTrain: number; perDayTest: number }[] = [];
    const days = (w: { start: number; end: number }) => Math.max(1, (w.end - w.start) / 86_400_000);
    for (const minVolMult of GRID_VOLS) {
      for (const minMoveMult of GRID_MOVES) {
        for (const maxMoveMult of GRID_MAX_MOVES) {
          if (maxMoveMult > 0 && maxMoveMult <= minMoveMult) continue;
          const t = { minVolMult, minMoveMult, maxMoveMult, minMovePct: rules.minMovePct, cooldownHours: rules.cooldownHours };
          const train = take(t, latency, trainWindow);
          const test = take(t, latency, testWindow);
          rows.push({
            label: `обсяг ${String(minVolMult).padStart(2)}× · рух ${minMoveMult}…${maxMoveMult > 0 ? maxMoveMult : "∞"}σ`,
            train: eventSummary(train, false),
            test: eventSummary(test, false),
            perDayTrain: Number((train.length / days(trainWindow)).toFixed(2)),
            perDayTest: Number((test.length / days(testWindow)).toFixed(2)),
          });
        }
      }
    }
    rows.sort((a, b) => (b.train.avgR ?? -9) - (a.train.avgR ?? -9));
    const text = [
      `Сітка порогів · навчання ${from} — ${trainTo} · тест ${shiftMonth(trainTo, 1)} — ${to} · ${passed.length} монет · затримка ${latency} хв`,
      "",
      ...rows.map(
        (r) =>
          `  ${r.label.padEnd(26)} навчання ${String(r.train.trades).padStart(5)} угод (${String(r.perDayTrain).padStart(5)}/добу) ${
            r.train.avgR === null ? "   —  " : pct(r.train.avgR)
          }R · тест ${String(r.test.trades).padStart(5)} (${String(r.perDayTest).padStart(5)}/добу) ${r.test.avgR === null ? "   —  " : pct(r.test.avgR)}R`,
      ),
    ].join("\n");
    console.log(text);
    await writeFile(join(outDir, "grid.txt"), text + "\n");
    err(`\nЗвіт: ${outDir}`);
    return;
  }

  const t: SpikeThresholds & { cooldownHours: number } = { ...rules, minTurnoverM };
  const trades = take(t, latency, windowAll);
  const report = eventReport(trades, start, end);
  const text = formatEventReport(report, {
    from,
    to,
    symbols: passed.length,
    rules,
    latencyMin: latency,
    maxPositions,
    slippagePct,
    title: "Volume Spike (стрибок обсягу на 5m)",
  });

  const split = [
    "",
    `Поріг обігу: ${minTurnoverM > 0 ? `≥ ${minTurnoverM} млн USDT за ${((rules.volWindow * 5) / 60).toFixed(0)} год перед стрибком` : "немає"}`,
    "",
    `Навчання й тест (межа ${testFrom}):`,
    ...[
      { label: "навчання", w: { start, end: monthStart(testFrom) - 1 } },
      { label: "тест     ", w: { start: monthStart(testFrom), end } },
    ].map(({ label, w }) => {
      const part = take(t, latency, w);
      const s = eventSummary(part, true);
      const days = Math.max(1, (w.end - w.start) / 86_400_000);
      return `  ${label}  угод ${String(s.trades).padStart(5)} (${(part.length / days).toFixed(2)}/добу) · у плюсі ${
        s.winRate === null ? "—" : Math.round(s.winRate * 100) + "%"
      } · середнє ${s.avgR === null ? "—" : pct(s.avgR) + "R"}${s.avgRCi ? ` [${s.avgRCi[0].toFixed(3)} … ${s.avgRCi[1].toFixed(3)}]` : ""} · разом ${s.totalR.toFixed(
        1,
      )}R · просадка ${s.maxDrawdownR}R`;
    }),
  ];

  /**
   * Обіг монети за добу перед стрибком. Головне питання бота: перевага падає з розширенням списку —
   * це ліквідність (тоді порогом обігу її можна лишити при собі) чи просто те, що «топ-30 за
   * капіталізацією на листопад 2026» — це вибір заднім числом (тоді в проді з нього користі немає)?
   * Поріг обігу бот може перевірити наперед, рейтинг капіталізації трирічної давнини — ні.
   */
  const turnover = [
    "",
    "Обіг монети за добу перед стрибком (поріг, який бот може перевірити наперед):",
    ...[0, 50, 100, 250, 500, 1000].map((minTurnoverM) => {
      const part = take({ ...t, minTurnoverM }, latency, windowAll);
      const s = eventSummary(part, minTurnoverM === 0);
      const days = Math.max(1, (end - start) / 86_400_000);
      const trainPart = take({ ...t, minTurnoverM }, latency, { start, end: monthStart(testFrom) - 1 });
      const testPart = take({ ...t, minTurnoverM }, latency, { start: monthStart(testFrom), end });
      const trainS = eventSummary(trainPart, false);
      const testS = eventSummary(testPart, false);
      return `  ≥ ${String(minTurnoverM).padStart(4)} млн   угод ${String(s.trades).padStart(5)} (${(part.length / days).toFixed(2)}/добу) · у плюсі ${
        s.winRate === null ? " — " : String(Math.round(s.winRate * 100)).padStart(3) + "%"
      } · середнє ${s.avgR === null ? "   —  " : pct(s.avgR) + "R"}${s.avgRCi ? ` [${s.avgRCi[0].toFixed(3)} … ${s.avgRCi[1].toFixed(3)}]` : ""} · разом ${s.totalR
        .toFixed(1)
        .padStart(6)}R · просадка ${String(s.maxDrawdownR).padStart(5)}R · навчання ${trainS.avgR === null ? "—" : pct(trainS.avgR)}R · тест ${
        testS.avgR === null ? "—" : pct(testS.avgR)
      }R`;
    }),
  ];

  const lat = [
    "",
    "Затримка входу → що лишається від переваги:",
    ...latencies.map((latencyMin) => {
      const part = take(t, latencyMin, windowAll);
      const s = eventSummary(part, false);
      const days = Math.max(1, (end - start) / 86_400_000);
      return `  ${String(latencyMin).padStart(3)} хв   угод ${String(s.trades).padStart(5)} (${(part.length / days).toFixed(2)}/добу) · середнє ${
        s.avgR === null ? "—" : pct(s.avgR) + "R"
      } · разом ${s.totalR.toFixed(0)}R · просадка ${s.maxDrawdownR}R`;
    }),
  ];

  /**
   * Портфельні обмеження. Вони не торкаються порогів детектора: пауза лише забороняє повторну угоду
   * по тій самій монеті, місця — одночасні позиції. Саме тут можна шукати частоту, не послаблюючи
   * правил входу, тож перебір іде по них разом із порогом обігу.
   */
  const sweep = [
    "",
    "Пауза × місця × обіг (пороги детектора не змінюються):",
    "  обіг   пауза місць    угод  на добу   середнє   навчання      тест   просадка",
    ...[0, 50, 250].flatMap((minTurnoverM) =>
      [12, 6, 3, 1].flatMap((cooldownHours) =>
        [4, 8].map((pos) => {
          const tt = { ...t, minTurnoverM, cooldownHours };
          const sel = (w?: { start: number; end: number }) => selectTrades(filterTrades(all, tt, latency), tt, pos, w);
          const part = sel(windowAll);
          const s = eventSummary(part, false);
          const trainS = eventSummary(sel({ start, end: monthStart(testFrom) - 1 }), false);
          const testS = eventSummary(sel({ start: monthStart(testFrom), end }), false);
          const days = Math.max(1, (end - start) / 86_400_000);
          return `  ${String(minTurnoverM).padStart(4)}м ${String(cooldownHours).padStart(5)}г ${String(pos).padStart(5)}   ${String(s.trades).padStart(5)}  ${(
            part.length / days
          )
            .toFixed(2)
            .padStart(7)}   ${s.avgR === null ? "   —  " : pct(s.avgR)}R   ${trainS.avgR === null ? "   —  " : pct(trainS.avgR)}R  ${
            testS.avgR === null ? "   —  " : pct(testS.avgR)
          }R   ${String(s.maxDrawdownR).padStart(6)}R`;
        }),
      ),
    ),
  ];

  const bySymbol = [
    "",
    "Монети з найбільшим внеском:",
    ...Object.entries(report.bySymbol)
      .sort(([, a], [, b]) => b.totalR - a.totalR)
      .slice(0, 10)
      .map(([k, s]) => `  ${k.padEnd(12)} угод ${String(s.trades).padStart(4)} · середнє ${s.avgR === null ? "—" : pct(s.avgR) + "R"} · разом ${s.totalR.toFixed(0)}R`),
  ];

  const full = [text, ...split, ...turnover, ...sweep, ...lat, ...bySymbol].join("\n");
  console.log(full);
  await writeFile(join(outDir, "report.txt"), full + "\n");
  await writeFile(join(outDir, "trades.csv"), eventTradesCsv(trades) + "\n");
  err(`\nЗвіт: ${outDir}`);
}

main().catch((e) => {
  err(String(e));
  process.exit(1);
});
