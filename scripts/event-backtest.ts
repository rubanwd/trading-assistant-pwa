/**
 * Бектест бота Event Driven. Локально, не на Cloudflare:
 *   npm run backtest:event
 *   npm run backtest:event -- --latency 30            # вхід через 30 хв після події
 *   npm run backtest:event -- --direction fade        # проти руху замість за рухом
 *   npm run backtest:event -- --grid --train-to 2025-10
 *
 * Свічки 5m і 1h з публічного архіву data.binance.vision (кеш у .backtest/cache).
 *
 * ВАЖЛИВО про те, що саме міряється. Історичного архіву заголовків із часом публікації безкоштовно немає,
 * тож новину тут підміняє її ціновий відпечаток: свічка 5m, де обсяг і розмах разом проходять пороги.
 * Це ті самі функції, якими живий бот підтверджує новину ціною, тому бектест точно відповідає на питання
 * «скільки коштує затримка» і «чи є перевага в геометрії входу», але не на питання «чи допомагає новина».
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { BOT_FALLBACK, EVENT_DEFAULTS, EVENT_DIRECTIONS, EVENT_SIDES, EVENT_TESTED, type EventDirection, type EventSides } from "../src/shared/bots";
import { shiftMonth } from "../src/backtest/data";
import { loadFine, loadSymbols, ROOT } from "../src/backtest/load";
import {
  eventReport,
  eventStream,
  eventSummary,
  eventTradesCsv,
  formatEventReport,
  formatLatencyCurve,
  latencyCurve,
  simulateEvent,
  type EventBacktestConfig,
  type EventSummary,
} from "../src/backtest/event";
import type { EventRules, Spike } from "../src/worker/bots/event";
import type { Candle } from "../src/worker/market/types";

// Бектест стартує з перевірених порогів, а не з бойових: на бойових цінового підтвердження немає.
const D = { ...EVENT_DEFAULTS, ...EVENT_TESTED };
const LATENCIES = [0, 5, 15, 30, 60];
/** Найнижчі пороги сітки: потік подій для неї будується саме ними. */
const GRID_VOLS = [3, 5, 10, 20];
const GRID_MOVES = [2, 3, 5, 8];
const GRID_MIN_VOL = Math.min(...GRID_VOLS);
const GRID_MIN_MOVE = Math.min(...GRID_MOVES);

const HELP = `Бектест бота Event Driven: цінове підтвердження події (ривок обсягу й розмаху на 5m) і вартість затримки.

  npm run backtest:event -- [параметри]

  --from YYYY-MM      перший місяць (2023-11)
  --to YYYY-MM        останній місяць (попередній повний місяць)
  --symbols A,B       монети (перші ${D.topN} зі стартового списку ботів)
  --window N          вікно порівняння, свічок 5m (${D.volWindow})
  --vol N             обсяг свічки події, разів до середнього (${D.minVolMult})
  --move N            рух свічки події, разів до типового (${D.minMoveMult})
  --max-move N        верхня межа руху, 0 — без межі (${D.maxMoveMult})
  --min-move N        нижня межа руху, % (${D.minMovePct})
  --cooldown N        пауза для монети після події, год (${D.cooldownHours})
  --direction S       momentum | fade: у бік руху чи проти (${D.direction})
  --sides S           both | long | short (${D.sides})
  --latency N         затримка входу від закриття свічки події, хв (0)
  --stop N            стоп за входом, ATR 1h (${D.stopAtr})
  --min-stop N        стоп не ближче, % (${D.minStopPct})
  --target N          тейк, R (${D.targetR})
  --hold N            найдовше тримати, год (${D.maxHoldHours})
  --max-pos N         позицій разом (${D.maxPositions})
  --maker N --taker N --slippage N   комісії й проковзування, % (0.02, 0.05, 0.02)
  --test-from YYYY-MM початок тестового періоду (останні 12 повних місяців)
  --grid              підбір на --from..--train-to і перевірка найкращих на решті
  --train-to YYYY-MM  кінець навчального періоду для --grid (2025-10)
  --out DIR           куди писати звіт (.backtest/out/evt_<from>_<to>)
`;

const num = (v: string | undefined, fallback: number) => {
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`не число: ${v}`);
  return n;
};

const monthStart = (m: string) => Date.parse(`${m}-01T00:00:00Z`);
const err = (l: string) => process.stderr.write(l + "\n");

async function main() {
  const { values } = parseArgs({
    options: {
      from: { type: "string" }, to: { type: "string" }, symbols: { type: "string" }, window: { type: "string" },
      vol: { type: "string" }, move: { type: "string" }, "max-move": { type: "string" }, "min-move": { type: "string" }, cooldown: { type: "string" },
      direction: { type: "string" }, sides: { type: "string" }, latency: { type: "string" }, stop: { type: "string" },
      "min-stop": { type: "string" }, target: { type: "string" }, hold: { type: "string" }, "max-pos": { type: "string" },
      maker: { type: "string" }, taker: { type: "string" }, slippage: { type: "string" }, "test-from": { type: "string" },
      grid: { type: "boolean" }, "train-to": { type: "string" }, out: { type: "string" }, help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return console.log(HELP);

  const to = values.to ?? shiftMonth(new Date().toISOString().slice(0, 7), -1);
  const from = values.from ?? "2023-11";
  if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to) || from > to) throw new Error("--from і --to у форматі YYYY-MM, from не пізніше to");
  const symbols = values.symbols
    ? values.symbols.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean)
    : BOT_FALLBACK.slice(0, D.topN);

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
  const bt: EventBacktestConfig = {
    rules,
    maxPositions: num(values["max-pos"], D.maxPositions),
    fees: { makerPct: num(values.maker, 0.02), takerPct: num(values.taker, 0.05) },
    slippagePct: num(values.slippage, 0.02),
    latencyMin: num(values.latency, 0),
  };

  // Свічки: 5m для подій і виконання, 1h для ATR. Розгін 1h — місяць (ATR 14).
  const m5 = await loadFine(symbols, "5m", from, to, err, { warmupMonths: 1 });
  const hourly = await loadSymbols([...m5.keys()], from, to, err, ["1h"]);
  const h1 = new Map<string, Candle[]>(hourly.map((d) => [d.symbol, d["1h"]]));

  const start = monthStart(from);
  const end = monthStart(shiftMonth(to, 1)) - 3_600_000;
  const window = { start, end };
  const out = values.out ?? join(ROOT, "out", `evt_${from}_${to}`);
  await mkdir(out, { recursive: true });

  err(`Пошук подій: ${m5.size} монет, ${from} — ${to}`);
  const t0 = Date.now();
  const stream = eventStream(m5, h1, rules);
  const inWindow = stream.filter((s) => s.spike.at >= start && s.spike.at <= end);
  err(`  ${inWindow.length} подій за ${((Date.now() - t0) / 1000).toFixed(1)} с`);
  if (!inWindow.length) throw new Error("подій не знайдено: пороги --vol / --move надто високі для цього періоду");

  if (values.grid) {
    // Потік для сітки будується найнижчими її порогами: вищі пороги потім лише відсіюють події з нього.
    // Верхня межа руху теж знімається: вона, як і пороги, лише відсіює події з уже знайденого потоку.
    const loose: EventRules = { ...rules, minVolMult: Math.min(rules.minVolMult, GRID_MIN_VOL), minMoveMult: Math.min(rules.minMoveMult, GRID_MIN_MOVE), maxMoveMult: 0 };
    err("Пошук подій для сітки найнижчими порогами…");
    const wide = eventStream(m5, h1, loose);
    err(`  ${wide.filter((s) => s.spike.at >= start && s.spike.at <= end).length} подій`);
    return grid(wide, m5, { ...bt, trainTo: values["train-to"] ?? "2025-10", from, to, window, out });
  }

  const trades = simulateEvent(stream, m5, bt, window);
  const report = eventReport(trades, start, end);
  const text = formatEventReport(report, {
    from, to, symbols: m5.size, rules, latencyMin: bt.latencyMin, maxPositions: bt.maxPositions, slippagePct: bt.slippagePct,
  });
  console.log(text);

  // Головне питання бектесту: що лишається від переваги на кожному кроці затримки.
  const curve = latencyCurve(stream, m5, bt, LATENCIES, window);
  console.log("\n" + formatLatencyCurve(curve));

  // Навчання / тест: підбору тут немає, але розбивка показує, чи тримається знак на свіжих даних.
  const testFrom = values["test-from"] ?? shiftMonth(to, -11);
  const split = monthStart(testFrom);
  const periods = [
    { key: "full", label: "Увесь період", note: `${from} — ${to}`, w: window },
    { key: "train", label: "Навчання", note: `${from} — ${shiftMonth(testFrom, -1)}`, w: { start, end: split - 1 } },
    { key: "test", label: "Тест", note: `${testFrom} — ${to}`, w: { start: split, end } },
  ].map((p) => ({ ...p, summary: eventSummary(simulateEvent(stream, m5, bt, p.w)) }));
  const slips = [0, 0.02, 0.05].map((s) => ({ slip: s, summary: eventSummary(simulateEvent(stream, m5, { ...bt, slippagePct: s }, window)) }));

  const tail = [
    "",
    `Періоди (тест із ${testFrom}):`,
    ...periods.map((p) => `  ${p.label.padEnd(14)} ${p.note.padEnd(18)} угод ${String(p.summary.trades).padStart(5)} · середнє ${
      p.summary.avgR === null ? "—" : (p.summary.avgR > 0 ? "+" : "") + p.summary.avgR.toFixed(3)
    }R${p.summary.avgRCi ? ` [${p.summary.avgRCi[0].toFixed(3)} … ${p.summary.avgRCi[1].toFixed(3)}]` : ""} · разом ${p.summary.totalR.toFixed(0)}R · просадка ${p.summary.maxDrawdownR}R`),
    "",
    "Проковзування (увесь період):",
    ...slips.map((s) => `  ${String(s.slip).padEnd(6)}% угод ${String(s.summary.trades).padStart(5)} · середнє ${
      s.summary.avgR === null ? "—" : (s.summary.avgR > 0 ? "+" : "") + s.summary.avgR.toFixed(3)
    }R · разом ${s.summary.totalR.toFixed(0)}R`),
  ].join("\n");
  console.log(tail);

  await Promise.all([
    writeFile(join(out, "report.txt"), `${text}\n\n${formatLatencyCurve(curve)}\n${tail}\n`),
    writeFile(
      join(out, "report.json"),
      JSON.stringify({ from, to, testFrom, symbols: [...m5.keys()], rules, maxPositions: bt.maxPositions, fees: bt.fees, slippagePct: bt.slippagePct, latencyMin: bt.latencyMin, events: inWindow.length, curve, periods, slips, ...report }, null, 2),
    ),
    writeFile(join(out, "trades.csv"), eventTradesCsv(trades)),
  ]);
  console.log(`\nЗвіт і угоди: ${out}`);
}

/**
 * Сітка: геометрія входу й пороги події на навчальному періоді, найкращі перевіряються на тесті.
 * Пороги події змінюють сам потік подій, тож він перебудовується на кожну трійку вікно/обсяг/рух.
 */
async function grid(
  stream: { symbol: string; spike: Spike }[],
  m5: Map<string, Candle[]>,
  o: EventBacktestConfig & { trainTo: string; from: string; to: string; window: { start: number; end: number }; out: string },
) {
  const split = monthStart(shiftMonth(o.trainTo, 1));
  const train = { start: o.window.start, end: split - 1 };
  const test = { start: split, end: o.window.end };
  const combos: { rules: EventRules; latencyMin: number }[] = [];
  for (const direction of EVENT_DIRECTIONS)
    for (const minVolMult of [5, 10, 20])
      for (const minMoveMult of [3, 5, 8])
        for (const stopAtr of [0.75, 1.5, 3])
          for (const targetR of [1, 2, 3])
            for (const maxHoldHours of [4, 12, 24])
              for (const latencyMin of [0, 15, 30])
                combos.push({ rules: { ...o.rules, direction, minVolMult, minMoveMult, stopAtr, targetR, maxHoldHours }, latencyMin });

  // Потік подій залежить лише від порогів і вікна: будуємо його раз на кожну таку пару.
  const key = (r: EventRules) => `${r.volWindow}:${r.minVolMult}:${r.minMoveMult}:${r.minMovePct}:${r.cooldownHours}`;
  const streams = new Map<string, { symbol: string; spike: Spike }[]>();
  for (const c of combos) {
    const k = key(c.rules);
    if (streams.has(k)) continue;
    // Пороги лише звужують уже знайдений потік: події нижче порога відсіюються.
    streams.set(
      k,
      stream.filter(
        (s) =>
          s.spike.volMult >= c.rules.minVolMult &&
          s.spike.moveMult >= c.rules.minMoveMult &&
          (c.rules.maxMoveMult <= 0 || s.spike.moveMult <= c.rules.maxMoveMult),
      ),
    );
  }

  const rows = combos.map((c) => ({
    ...c,
    train: eventSummary(simulateEvent(streams.get(key(c.rules))!, m5, { ...o, rules: c.rules, latencyMin: c.latencyMin }, train), false),
    test: null as EventSummary | null,
  }));
  const ranked = rows.filter((r) => r.train.trades >= 60 && r.train.avgR !== null).sort((a, b) => b.train.avgR! - a.train.avgR!);
  for (const r of ranked.slice(0, 15)) {
    r.test = eventSummary(simulateEvent(streams.get(key(r.rules))!, m5, { ...o, rules: r.rules, latencyMin: r.latencyMin }, test));
  }
  const fmt = (s: EventSummary | null) =>
    s ? `${String(s.trades).padStart(5)} угод · ${s.winRate === null ? "—" : Math.round(s.winRate * 100) + "%"} · ${s.avgR === null ? "—" : s.avgR.toFixed(3)}R · ${s.totalR.toFixed(0)}R · DD ${s.maxDrawdownR}R` : "—";
  const name = (c: { rules: EventRules; latencyMin: number }) =>
    `${c.rules.direction} · обсяг ${c.rules.minVolMult}× · рух ${c.rules.minMoveMult}σ · стоп ${c.rules.stopAtr} · тейк ${c.rules.targetR}R · ${c.rules.maxHoldHours} год · затримка ${c.latencyMin} хв`;
  const lines = [
    `Сітка Event Driven: ${combos.length} комбінацій · навчання ${o.from} — ${o.trainTo} · тест ${shiftMonth(o.trainTo, 1)} — ${o.to}`,
    "",
    "Найкращі на навчанні → тест:",
    ...ranked.slice(0, 15).map((r) => `  ${name(r).padEnd(78)} | ${fmt(r.train)} | тест ${fmt(r.test)}`),
    "",
    "Найгірші на навчанні:",
    ...ranked.slice(-5).map((r) => `  ${name(r).padEnd(78)} | ${fmt(r.train)}`),
    "",
    `Частка комбінацій із середнім R > 0 на навчанні: ${Math.round((ranked.filter((r) => r.train.avgR! > 0).length / Math.max(1, ranked.length)) * 100)}%`,
  ];
  console.log(lines.join("\n"));
  await writeFile(join(o.out, "grid.json"), JSON.stringify(rows, null, 2));
  await writeFile(join(o.out, "grid.txt"), lines.join("\n") + "\n");
  console.log(`\nСітка: ${o.out}`);
}

main().catch((e) => {
  console.error(String(e instanceof Error ? (e.stack ?? e.message) : e));
  process.exit(1);
});
