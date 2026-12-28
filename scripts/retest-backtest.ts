/**
 * Бектест бота Breakout Retest. Локально, не на Cloudflare:
 *   npm run backtest:retest
 *   npm run backtest:retest -- --pullback 0.3 --stop 2
 *   npm run backtest:retest -- --grid --train-to 2025-10
 *
 * Свічки 15m і 1d з публічного архіву data.binance.vision (кеш у .backtest/cache).
 *
 * Що саме міряється. Тригер бота — ціна, тож бектест бачить правила повністю: ті самі
 * `latestBreakout`, `retestOrder` і `resolveTube`, що в рушії, на тій самій сітці циклів (раз на
 * півгодини). Чого він не бачить: стакан. Лімітка тут вважається виконаною, щойно ціна її пройшла,
 * а на біржі перед нею стоїть черга — у боті `cte` така вимога коштувала 22 пункти річних, і тут
 * буде те саме за знаком.
 *
 * Список монет. Широкий (`--list broad`): ті, що з 2021-го в різні роки входили до найліквідніших
 * на ф'ючерсах, разом із тими, що потім обвалились чи зникли. Топ-20 за обігом на кожну добу бот
 * вибирає з них сам — за обігом ПОПЕРЕДНЬОЇ доби, щоб у вибір не потрапило знання про майбутнє.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { RETEST_DEFAULTS, RETEST_SIDES, type RetestSides } from "../src/shared/bots";
import { shiftMonth } from "../src/backtest/data";
import { loadFine, loadSymbols, ROOT } from "../src/backtest/load";
import { CANDIDATES } from "../src/backtest/universe";
import type { Candle } from "../src/worker/market/types";
import {
  dailyUniverse,
  formatReport,
  inUniverseAt,
  report,
  selectTrades,
  summarize,
  symbolTrades,
  tradesCsv,
  type RetestBacktestConfig,
  type RetestSummary,
  type RetestTrade,
} from "../src/backtest/retest";

const D = RETEST_DEFAULTS;

const HELP = `Бектест бота Breakout Retest: пробій максимуму на 15m, лімітка на відкаті, тейк на максимумі.

  npm run backtest:retest -- [параметри]

  --from YYYY-MM      перший місяць (2023-11)
  --to YYYY-MM        останній місяць (попередній повний місяць)
  --list S            broad | bots: широкий список з мертвими монетами чи стартовий список ботів (broad)
  --symbols A,B       свій список монет
  --top N             скільки монет у списку за обігом (${D.topN})
  --lookback N        вікно максимуму, свічок 15m (${D.lookback})
  --break N           закриття за рівнем, не менше % (${D.minBreakPct})
  --age N             пробій не старший, свічок 15m (${D.maxAgeBars})
  --range N           висота пробою, не менше ATR 15m (${D.minRangeAtr})
  --pullback N        лімітка нижче максимуму, частка висоти (${D.entryPullback})
  --target-gap N      тейк нижче максимуму, частка висоти (${D.targetGap})
  --stop N            стоп за входом, ATR 15m (${D.stopAtr})
  --min-stop N        стоп не ближче, % (${D.minStopPct})
  --ttl N             лімітка живе, хв (${D.orderTtlMin})
  --hold N            вихід за часом у плюсі, год (${D.maxHoldHours})
  --hard-hold N       жорсткий вихід у мінусі, год; 0 — лише стоп (${D.hardHoldHours})
  --cooldown N        пауза для монети після угоди, год (${D.cooldownHours})
  --max-pos N         позицій і ліміток разом (${D.maxPositions})
  --sides S           long | short | both (${D.sides})
  --latency N         затримка циклу після закриття свічки, хв (3)
  --maker N --taker N --slippage N   комісії й проковзування, % (0.02, 0.05, 0.02)
  --test-from YYYY-MM початок тестового періоду (останні 12 повних місяців)
  --grid              сітка параметрів на --from..--train-to і перевірка на решті
  --train-to YYYY-MM  кінець навчального періоду для --grid (2025-10)
  --out DIR           куди писати звіт (.backtest/out/rts_<from>_<to>)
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

/**
 * Сітка `--grid` перебирає лише ті виміри, які можна накласти на вже порахований потік ордерів:
 * це фільтри сетапу (висота, вік, бік) і правила портфеля (місця, пауза). Виміри, що міняють самі
 * рівні — вікно максимуму, глибина лімітки, стоп, горизонт, — так перевірити не можна: кожне
 * значення дає ІНШІ ордери. Для них є окремі прогони з прапорцями (скрипт нагадує про це в кінці).
 */
const GRID = {
  minRangeAtr: [0, 0.5, 1, 2],
  maxAgeBars: [1, 2, 4, 8],
  sides: ["long", "short", "both"] as RetestSides[],
  maxPositions: [1, 2, 4],
  cooldownHours: [0, 4, 12],
} as const;

async function main() {
  const { values } = parseArgs({
    options: {
      from: { type: "string" }, to: { type: "string" }, list: { type: "string" }, symbols: { type: "string" }, top: { type: "string" },
      lookback: { type: "string" }, break: { type: "string" }, age: { type: "string" }, range: { type: "string" },
      pullback: { type: "string" }, "target-gap": { type: "string" }, stop: { type: "string" }, "min-stop": { type: "string" },
      ttl: { type: "string" }, hold: { type: "string" }, "hard-hold": { type: "string" }, cooldown: { type: "string" },
      "max-pos": { type: "string" }, sides: { type: "string" }, latency: { type: "string" },
      maker: { type: "string" }, taker: { type: "string" }, slippage: { type: "string" },
      "test-from": { type: "string" }, grid: { type: "boolean" }, "train-to": { type: "string" },
      out: { type: "string" }, help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return console.log(HELP);

  const to = values.to ?? shiftMonth(new Date().toISOString().slice(0, 7), -1);
  const from = values.from ?? "2023-11";
  if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to) || from > to) throw new Error("--from і --to у форматі YYYY-MM, from не пізніше to");
  const sides = (values.sides ?? D.sides) as RetestSides;
  if (!RETEST_SIDES.includes(sides)) throw new Error("--sides: long, short або both");

  const list = values.list ?? "broad";
  const symbols = values.symbols ? values.symbols.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean) : list === "broad" ? CANDIDATES : CANDIDATES.slice(0, 20);

  const bt: RetestBacktestConfig = {
    rules: {
      lookback: Math.round(num(values.lookback, D.lookback)),
      minBreakPct: num(values.break, D.minBreakPct),
      maxAgeBars: Math.round(num(values.age, D.maxAgeBars)),
      minRangeAtr: num(values.range, D.minRangeAtr),
      entryPullback: num(values.pullback, D.entryPullback),
      targetGap: num(values["target-gap"], D.targetGap),
      stopAtr: num(values.stop, D.stopAtr),
      minStopPct: num(values["min-stop"], D.minStopPct),
      maxHoldHours: num(values.hold, D.maxHoldHours),
      hardHoldHours: num(values["hard-hold"], D.hardHoldHours),
      cooldownHours: num(values.cooldown, D.cooldownHours),
      minTurnoverM: 0,
      sides,
    },
    maxPositions: Math.max(1, Math.round(num(values["max-pos"], D.maxPositions))),
    topN: Math.max(1, Math.round(num(values.top, D.topN))),
    orderTtlMin: Math.round(num(values.ttl, D.orderTtlMin)),
    latencyMin: num(values.latency, 3),
    fees: { makerPct: num(values.maker, 0.02), takerPct: num(values.taker, 0.05) },
    slippagePct: num(values.slippage, 0.02),
  };
  const grid = values.grid === true;
  const start = monthStart(from);
  const end = monthEnd(to);
  const testFrom = values["test-from"] ?? shiftMonth(to, -11);
  const trainTo = values["train-to"] ?? "2025-10";

  err(`Монет у списку-кандидатів: ${symbols.length} · ${from} — ${to} · топ-${bt.topN} за обігом на добу`);

  // 1. Склад списку на кожну добу: денні свічки всіх кандидатів (дешево) і обіг попередньої доби.
  const daily = await loadSymbols(symbols, from, to, err, ["1d"], { warmup: { "1d": 1 }, concurrency: 24 });
  const universe = dailyUniverse(daily.map((d) => ({ symbol: d.symbol, candles: d["1d"] })), bt.topN);
  const seen = new Set<string>();
  for (const day of universe.values()) for (const s of day) seen.add(s);
  err(`Монет, що хоч раз потрапили в топ-${bt.topN}: ${seen.size}`);

  // 2. Монети по одній: разом свічки 15m у пам'ять не влазять.
  const all: RetestTrade[] = [];
  const passed: string[] = [];
  let done = 0;
  const wanted = symbols.filter((s) => seen.has(s));
  for (const symbol of wanted) {
    done++;
    const t0 = Date.now();
    const loaded = await loadFine([symbol], "15m", from, to, () => {}, { warmupMonths: 1, concurrency: 12 });
    const m15 = loaded.get(symbol);
    if (!m15?.length) {
      err(`  ${done}/${wanted.length} ${symbol}: немає свічок 15m, пропускаю`);
      continue;
    }
    const trades = grid ? gridTrades(symbol, m15, bt, inUniverseAt(universe, symbol)) : symbolTrades(symbol, m15, bt, inUniverseAt(universe, symbol));
    all.push(...trades);
    passed.push(symbol);
    err(`  ${done}/${wanted.length} ${symbol}: свічок ${m15.length}, ордерів ${trades.length} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  }
  err(`Монет з даними: ${passed.length} · ордерів до портфеля: ${all.length}`);

  const outDir = values.out ?? join(ROOT, "out", `rts_${from}_${to}`);
  await mkdir(outDir, { recursive: true });

  if (grid) {
    const trainWindow = { start, end: monthEnd(trainTo) };
    const testWindow = { start: monthStart(shiftMonth(trainTo, 1)), end };
    const days = (w: { start: number; end: number }) => Math.max(1, (w.end - w.start) / 86_400_000);
    const rows: string[] = [];
    for (const [field, options] of Object.entries(GRID) as [keyof typeof GRID, readonly (number | RetestSides)[]][]) {
      rows.push("");
      rows.push(`${field}:`);
      for (const option of options) {
        const cfg: RetestBacktestConfig =
          field === "maxPositions"
            ? { ...bt, maxPositions: option as number }
            : { ...bt, rules: { ...bt.rules, [field]: option } as RetestBacktestConfig["rules"] };
        const pool = all.filter((t) => matches(t, field, option));
        const train = summarize(selectTrades(pool, cfg, trainWindow), false);
        const test = summarize(selectTrades(pool, cfg, testWindow), false);
        rows.push(
          `  ${String(option).padEnd(6)} навчання ${String(train.trades).padStart(5)} угод (${String((train.trades / days(trainWindow)).toFixed(2)).padStart(5)}/добу) ${
            train.avgR === null ? "   —  " : pct(train.avgR)
          }R · тест ${String(test.trades).padStart(5)} (${String((test.trades / days(testWindow)).toFixed(2)).padStart(5)}/добу) ${test.avgR === null ? "   —  " : pct(test.avgR)}R`,
        );
      }
    }
    const text = [
      `Сітка · навчання ${from} — ${trainTo} · тест ${shiftMonth(trainTo, 1)} — ${to} · ${passed.length} монет`,
      `Рівні сетапу тут незмінні (вікно ${bt.rules.lookback}, лімітка ${bt.rules.entryPullback}, стоп ${bt.rules.stopAtr} ATR, горизонт ${bt.rules.maxHoldHours} год):`,
      "їх міняють окремі прогони — --lookback, --pullback, --stop, --hold, --hard-hold, --target-gap.",
      ...rows,
    ].join("\n");
    console.log(text);
    await writeFile(join(outDir, "grid.txt"), text + "\n");
    err(`\nЗвіт: ${outDir}`);
    return;
  }

  const trades = selectTrades(all, bt, { start, end });
  const text = formatReport(report(trades, start, end), { from, to, symbols: passed.length, bt });

  const split = [
    "",
    `Навчання й тест (межа ${testFrom}):`,
    ...[
      { label: "навчання", w: { start, end: monthStart(testFrom) - 1 } },
      { label: "тест     ", w: { start: monthStart(testFrom), end } },
    ].map(({ label, w }) => {
      const s: RetestSummary = summarize(selectTrades(all, bt, w));
      return `  ${label}  угод ${String(s.trades).padStart(5)} · середнє ${s.avgR === null ? "—" : pct(s.avgR) + "R"} · разом ${s.totalR.toFixed(1)}R · просадка ${s.maxDrawdownR}R · у плюсі ${
        s.winRate === null ? "—" : Math.round(s.winRate * 100) + "%"
      }`;
    }),
    "",
    "Лімітка тут наливається, щойно ціна її пройшла; на біржі перед нею стоїть черга, тож реальна",
    "крива буде гіршою (у боті cte така сама поправка коштувала 22 пункти річних).",
  ].join("\n");

  console.log(text + "\n" + split);
  await writeFile(join(outDir, "report.txt"), text + "\n" + split + "\n");
  await writeFile(join(outDir, "trades.csv"), tradesCsv(trades));
  err(`\nЗвіт: ${outDir}`);
}

/** Чи лишається ордер у потоці для цього значення сітки (фільтри сетапу; портфельні рахує selectTrades). */
function matches(t: RetestTrade, field: string, option: number | string): boolean {
  if (field === "minRangeAtr") return t.rangeAtr >= (option as number);
  if (field === "maxAgeBars") return t.ageBars <= (option as number);
  if (field === "sides") return option === "both" || t.side === option;
  return true;
}

/** У сітці потік рахується найслабшими фільтрами, щоб усі варіанти бачили ті самі ордери. */
function gridTrades(symbol: string, m15: Candle[], bt: RetestBacktestConfig, inUniverse: (at: number) => boolean): RetestTrade[] {
  const loose: RetestBacktestConfig = {
    ...bt,
    rules: { ...bt.rules, minRangeAtr: Math.min(bt.rules.minRangeAtr, ...GRID.minRangeAtr), maxAgeBars: Math.max(bt.rules.maxAgeBars, ...GRID.maxAgeBars), sides: "both" },
  };
  return symbolTrades(symbol, m15, loose, inUniverse);
}

main().catch((e) => {
  err(String(e));
  process.exit(1);
});
