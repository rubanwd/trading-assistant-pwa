/**
 * Бектест бота Counter Trend (контртренд з плечем і добором) на історичних свічках. Локально, не на Cloudflare:
 *   npm run backtest:counter
 *   npm run backtest:counter -- --from 2024-01 --to 2026-10 --leverage 3
 *   npm run backtest:counter -- --grid --train-to 2025-10    # підбір на навчальному періоді, перевірка на решті
 *
 * Свічки 15m, 1h і 4h та ставки фандингу з публічного архіву data.binance.vision (кеш у .backtest/cache).
 * Рушій бере дані Bybit; для монет топ-20 свічки двох бірж майже однакові, а архів Bybit зі свічками недоступний без API.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  botInfo,
  COUNTER_BOT_IDS,
  COUNTER_DEFAULTS,
  COUNTER_SIDES,
  DUAL_DEFAULTS,
  DUAL_NEUTRALS,
  DUAL_REGIMES,
  TUBE_FALLBACK,
  type CounterBotId,
  type CounterConfig,
  type DualExtras,
} from "../src/shared/bots";
import { months, shiftMonth } from "../src/backtest/data";
import { loadSymbols, pool, ROOT } from "../src/backtest/load";
import { fundingMonth } from "../src/research/load";
import { mergeByTime } from "../src/research/data";
import {
  counterHours,
  counterReport,
  counterSummary,
  counterTradesCsv,
  formatCounterLine,
  formatCounterReport,
  simulateCounter,
  type CounterBacktestConfig,
  type CounterHour,
} from "../src/backtest/counter";
import type { Candle } from "../src/worker/market/types";
import type { SymbolCandles } from "../src/backtest/simulate";

type Cfg = CounterConfig & Partial<DualExtras>;

const D = COUNTER_DEFAULTS;

const HELP = `Бектест бота Counter Trend: лімітки проти тренду на рівнях обсягу, одна позиція з плечем, добір замість стопа.

  npm run backtest:counter -- [параметри]

  --bot ID            ctr (лише лонги), cts (лише шорти), ctd (обидва боки), cte (реальне виконання); стартові значення бота (ctr)
  --from YYYY-MM      перший місяць (2023-11)
  --to YYYY-MM        останній місяць (попередній повний місяць)
  --symbols A,B       монети (топ-20 на листопад 2026, TUBE_FALLBACK)
  --parts N           на скільки частин ділиться капітал (${D.parts})
  --pick N            ліміток щогодини (${D.pickN})
  --leverage N        плече (${D.leverage})
  --take N            тейк, % від суми позиції (${D.takePct})
  --stop N            стоп, % від суми позиції; 0 — без стопа (${D.stopPct})
  --add-loss N        добір при збитку, % від суми позиції (${D.addLossPct})
  --add-after N       добір не раніше, год (${D.addAfterHours})
  --add-take N        тейк після добору, % (${D.addTakePct})
  --max-adds N        доборів не більше (${D.maxAdds})
  --hold N            закривати в плюсі через, год (${D.maxHoldHours})
  --sides S           боки: both | long | short (стартово — як у бота)
  --regime S          сито режиму: off | market | coin | both (лише cts і ctd)
  --neutral S         що брати в нейтральному ринку: both | long | short | none (лише cts і ctd)
  --hard-hold N       закривати за ринком через N год навіть у мінусі; 0 — лише в плюсі (лише cts і ctd)
  --min-turnover N    сито обігу: монета бере лімітку від N млн $ за добу; 0 — без сита (лише cte)
  --fill-depth N      лімітка зараховується, лише коли ціна пройшла її на N % ; 0 — досить проходу (лише cte)
  --window N          вікно профілю обсягу, свічок 1h (${D.profileHours})
  --bins N            смуг у профілі (${D.bins})
  --min-entry N       лімітка не ближче, ATR 1h (${D.minEntryAtr})
  --max-entry N       лімітка не далі, ATR 1h (${D.maxEntryAtr})
  --trend-factor N    наскільки тренд відсуває лімітку (${D.trendFactor})
  --max-entry-pct N   стеля відстані лімітки, % від ціни; монета далі за неї пропускається; 0 — без стелі (${DUAL_DEFAULTS.ctr.maxEntryPct})
  --no-funding        не враховувати фандинг (щоб не качати ставки)
  --test-from YYYY-MM початок тестового періоду для розбивки (останні 12 повних місяців)
  --maker N --taker N --slippage N   комісії й проковзування, % (0.02, 0.055, 0.02)
  --grid              підбір параметрів на --from..--train-to і перевірка найкращих на решті періоду
  --train-to YYYY-MM  кінець навчального періоду для --grid (2025-10)
  --out DIR           куди писати звіт (.backtest/out/ctr_<from>_<to>)
`;

const num = (v: string | undefined, fallback: number) => {
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`не число: ${v}`);
  return n;
};

const monthStart = (m: string) => Date.parse(`${m}-01T00:00:00Z`);

/** Ставки фандингу по монетах з архіву Binance. */
async function loadFunding(symbols: string[], from: string, to: string, log: (l: string) => void) {
  const list = months(shiftMonth(from, -1), to);
  log(`Завантаження фандингу: ${symbols.length} монет × ${list.length} місяців`);
  const parts = await pool(
    symbols.map((symbol) => async () => {
      const got = [];
      for (const m of list) got.push(await fundingMonth(symbol, m));
      return [symbol, mergeByTime(got).map((f) => ({ at: f.at, paid: f.paid ?? f.rate }))] as const;
    }),
    8,
  );
  return new Map(parts);
}

async function main() {
  const { values } = parseArgs({
    options: {
      from: { type: "string" }, to: { type: "string" }, symbols: { type: "string" }, parts: { type: "string" }, pick: { type: "string" },
      leverage: { type: "string" }, take: { type: "string" }, stop: { type: "string" }, "add-loss": { type: "string" }, "add-after": { type: "string" },
      "add-take": { type: "string" }, "max-adds": { type: "string" }, hold: { type: "string" }, window: { type: "string" },
      bins: { type: "string" }, "min-entry": { type: "string" }, "max-entry": { type: "string" }, "trend-factor": { type: "string" }, "max-entry-pct": { type: "string" },
      sides: { type: "string" }, regime: { type: "string" }, neutral: { type: "string" }, "hard-hold": { type: "string" }, "min-turnover": { type: "string" }, "fill-depth": { type: "string" },
      bot: { type: "string" }, "no-funding": { type: "boolean" }, maker: { type: "string" }, taker: { type: "string" }, slippage: { type: "string" },
      grid: { type: "boolean" }, "train-to": { type: "string" }, "test-from": { type: "string" }, out: { type: "string" }, help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return console.log(HELP);
  const to = values.to ?? shiftMonth(new Date().toISOString().slice(0, 7), -1);
  const from = values.from ?? "2023-11";
  if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to) || from > to) throw new Error("--from і --to у форматі YYYY-MM, from не пізніше to");
  const symbols = values.symbols ? values.symbols.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean) : TUBE_FALLBACK;

  const bot = (values.bot ?? "ctr") as CounterBotId;
  if (!(COUNTER_BOT_IDS as readonly string[]).includes(bot)) throw new Error(`--bot: ${COUNTER_BOT_IDS.join(" | ")}`);
  const B: Cfg = DUAL_DEFAULTS[bot];
  const pick = <T extends string>(flag: string, v: string | undefined, allowed: readonly T[], fallback: T | undefined): T | undefined => {
    if (v === undefined) return fallback;
    if ((allowed as readonly string[]).includes(v)) return v as T;
    throw new Error(`--${flag}: ${allowed.join(" | ")}`);
  };
  const cfg: Cfg = {
    topN: symbols.length,
    parts: num(values.parts, B.parts),
    pickN: num(values.pick, B.pickN),
    leverage: num(values.leverage, B.leverage),
    takePct: num(values.take, B.takePct),
    stopPct: num(values.stop, B.stopPct),
    addLossPct: num(values["add-loss"], B.addLossPct),
    addAfterHours: num(values["add-after"], B.addAfterHours),
    addTakePct: num(values["add-take"], B.addTakePct),
    maxAdds: num(values["max-adds"], B.maxAdds),
    maxHoldHours: num(values.hold, B.maxHoldHours),
    profileHours: num(values.window, B.profileHours),
    bins: num(values.bins, B.bins),
    minEntryAtr: num(values["min-entry"], B.minEntryAtr),
    maxEntryAtr: num(values["max-entry"], B.maxEntryAtr),
    trendFactor: num(values["trend-factor"], B.trendFactor),
    maxEntryPct: num(values["max-entry-pct"], B.maxEntryPct ?? 0),
    sides: pick("sides", values.sides, COUNTER_SIDES, B.sides)!,
    regime: pick("regime", values.regime, DUAL_REGIMES, B.regime),
    neutral: pick("neutral", values.neutral, DUAL_NEUTRALS, B.neutral),
    hardHoldHours: values["hard-hold"] === undefined ? B.hardHoldHours : num(values["hard-hold"], 0),
    minTurnoverM: num(values["min-turnover"], B.minTurnoverM ?? 0),
    slippagePct: B.slippagePct ?? 0,
    fillDepthPct: num(values["fill-depth"], B.fillDepthPct ?? 0),
  };
  // Комісії Bybit VIP 0: maker 0.02%, taker 0.055%. Проковзування — на ринкових виходах і ліквідації.
  // Стартово 0.02%, а в бота, який книжить власне проковзування (cte), — те, що він книжить: інакше
  // його бектест і його ж паперова крива міряли б різне.
  const fees = { makerPct: num(values.maker, 0.02), takerPct: num(values.taker, 0.055) };
  const slippagePct = num(values.slippage, cfg.slippagePct || 0.02);

  const log = (l: string) => process.stderr.write(l + "\n");
  const data = await loadSymbols(symbols, from, to, log, ["15m", "1h", "4h"]);
  const funding = values["no-funding"] ? undefined : await loadFunding(data.map((d) => d.symbol), from, to, log);
  const start = monthStart(from);
  const end = monthStart(shiftMonth(to, 1)) - 3_600_000;
  const m15 = new Map<string, Candle[]>(data.map((d) => [d.symbol, d["15m"]]));
  const out = values.out ?? join(ROOT, "out", `${bot}_${from}_${to}`);
  await mkdir(out, { recursive: true });
  const bt: CounterBacktestConfig = { cfg, fees, slippagePct, funding };

  if (values.grid) return grid(data, m15, { trainTo: values["train-to"] ?? "2025-10", bt, start, end, out, log });

  log(`Ознаки: ${data.length} монет, ${from} — ${to}`);
  const t0 = Date.now();
  const hours = counterHours(data, start, end, cfg);
  log(`  ${hours.length} циклів за ${((Date.now() - t0) / 1000).toFixed(1)} с`);

  const result = simulateCounter(hours, m15, bt);
  const report = counterReport(result, start, end);
  const text = formatCounterReport(report, { name: botInfo(bot).name, from, to, symbols: data.length, cfg, extra: funding ? "з фандингом" : "без фандингу" });
  console.log(text);

  // Періоди: навчання, тест (параметри його не бачили) і стрес-тести — цифри для картки бектесту в застосунку.
  const testFrom = values["test-from"] ?? shiftMonth(to, -11);
  const split = monthStart(testFrom);
  const period = (key: string, label: string, note: string, hs: CounterHour[], over: Partial<CounterBacktestConfig> = {}) => {
    const span = { from: hs.length ? hs[0]!.t : start, to: hs.length ? hs[hs.length - 1]!.t : end };
    const s = counterSummary(simulateCounter(hs, m15, { ...bt, ...over }), span.from, span.to);
    return {
      key, label, note,
      aprPct: s.aprPct, totalPct: s.totalPct, weekPct: s.weekPct ?? 0, ci: s.weekCi, maxDrawdownPct: s.maxDrawdownPct, utilization: s.utilization, trades: s.trades,
      winRate: s.winRate, liquidations: s.byReason.liquidation.count, summary: s,
    };
  };
  const train = hours.filter((h) => h.t < split);
  const test = hours.filter((h) => h.t >= split);
  const periods = [
    period("full", "Увесь період", `${from} — ${to}`, hours),
    period("train", "До тесту", `${from} — ${shiftMonth(testFrom, -1)}`, train),
    period("test", "Тест", `${testFrom} — ${to}`, test),
    // Сито режиму — головна зміна молодших ботів, тож його ціна рахується окремо (у ctr його немає).
    ...(cfg.regime === "off" ? [] : [period("noregime", "Без сита режиму", "regime = off, решта як є", hours, { cfg: { ...cfg, regime: "off" } })]),
    ...(cfg.sides === "long"
      ? [
          period("old", "Перші правила", "обидва боки, вихід через 4 год, без сита", hours, { cfg: { ...cfg, sides: "both", maxHoldHours: 4, regime: "off" } }),
          period("both", "Обидва боки", `вихід через ${cfg.maxHoldHours} год`, hours, { cfg: { ...cfg, sides: "both" } }),
          period("hold4", "Вихід через 4 год", `боки: ${cfg.sides}`, hours, { cfg: { ...cfg, maxHoldHours: 4 } }),
        ]
      : [
          period("wide", "Тейк 25 / стоп 62", "вершина сітки, сусідні значення стопа в мінусі", hours, { cfg: { ...cfg, takePct: 25, stopPct: 62 } }),
          period("hard", "Жорсткий горизонт 24 год", "закриття за часом і в мінусі", hours, { cfg: { ...cfg, hardHoldHours: 24 } }),
        ]),
    // Боту з реальним виконанням кожна з трьох складових рахується окремо: інакше з однієї кривої
    // не видно, що саме коштувало скільки — сито ліквідності, прохід лімітки чи проковзування.
    ...(cfg.minTurnoverM ? [period("noturnover", "Без сита обігу", `замість ≥ ${cfg.minTurnoverM} млн $ за добу`, hours, { cfg: { ...cfg, minTurnoverM: 0 } })] : []),
    ...(cfg.fillDepthPct ? [period("nodepth", "Без вимоги проходу", `лімітка від дотику, замість проходу на ${cfg.fillDepthPct}%`, hours, { cfg: { ...cfg, fillDepthPct: 0 } })] : []),
    ...(cfg.minTurnoverM || cfg.fillDepthPct
      ? [period("asctr", "Як рахує Counter Trend", "без сита обігу, без проходу, проковзування 0.02%", hours, { cfg: { ...cfg, minTurnoverM: 0, fillDepthPct: 0 }, slippagePct: 0.02 })]
      : []),
    period("nostop", "Без стопа", "позицію закриває лише ліквідація", hours, { cfg: { ...cfg, stopPct: 0 } }),
    period("noadd", "Без доборів", "увесь період, maxAdds = 0", hours, { cfg: { ...cfg, maxAdds: 0 } }),
    period("lev3", "Плече ×3", "увесь період", hours, { cfg: { ...cfg, leverage: 3 } }),
    period("slip5", "Проковзування 0.05%", "увесь період, на ринкових виходах", hours, { slippagePct: 0.05 }),
    period("slip0", "Без проковзування", "як рахує паперовий рушій решти ботів", hours, { slippagePct: 0 }),
  ];
  const lines = periods.map((x) => formatCounterLine(x.label, x.summary));
  const years = Object.entries(report.byYear).map(([y, v]) => `  ${y}: угод ${v.trades} · у плюсі ${Math.round(v.winRate * 100)}% · разом ${v.netPct > 0 ? "+" : ""}${v.netPct}% · ліквідацій ${v.liquidations}`);
  const tail = ["", `Періоди (тест із ${testFrom}):`, ...lines, "", "Роки:", ...years].join("\n");
  console.log(tail);
  await Promise.all([
    writeFile(join(out, "report.txt"), text + "\n" + tail + "\n"),
    writeFile(join(out, "report.json"), JSON.stringify({ from, to, testFrom, symbols: data.map((d) => d.symbol), cfg, fees, slippagePct, periods, ...report }, null, 2)),
    writeFile(join(out, "trades.csv"), counterTradesCsv(result.trades)),
  ]);
  console.log(`\nЗвіт і угоди: ${out}`);
}

/**
 * Сітка параметрів: кожна комбінація на навчальному періоді, потім найкращі за річними відсотками
 * перевіряються на тестовому, якого підбір не бачив. Ознаки залежать лише від вікна профілю й смуг.
 */
async function grid(
  data: SymbolCandles[],
  m15: Map<string, Candle[]>,
  o: { trainTo: string; bt: CounterBacktestConfig; start: number; end: number; out: string; log: (l: string) => void },
) {
  const split = monthStart(shiftMonth(o.trainTo, 1));
  const combos: Cfg[] = [];
  for (const profileHours of [120, 240])
    for (const leverage of [3, 5])
      for (const takePct of [5, 10, 20])
        for (const stopPct of [0, 25, 45, 70])
          for (const addLossPct of [15, 20, 30])
            for (const maxAdds of [0, 1, 2])
              for (const maxHoldHours of [4, 12])
                for (const minEntryAtr of [0.5, 1, 2])
                  combos.push({ ...o.bt.cfg, profileHours, leverage, takePct, stopPct, addLossPct, maxAdds, maxHoldHours, minEntryAtr });
  const key = (c: Cfg) => `${c.profileHours}:${c.bins}`;
  const groups = [...new Set(combos.map(key))];
  const rows: { cfg: Cfg; train: ReturnType<typeof counterSummary>; test: ReturnType<typeof counterSummary> | null }[] = [];
  const cache = new Map<string, { train: CounterHour[]; test: CounterHour[] }>();
  const t0 = Date.now();
  let done = 0;
  for (const g of groups) {
    const sample = combos.find((c) => key(c) === g)!;
    const hours = counterHours(data, o.start, o.end, sample);
    cache.set(g, { train: hours.filter((h) => h.t < split), test: hours.filter((h) => h.t >= split) });
    o.log(`  ознаки ${g}: ${hours.length} циклів (${((Date.now() - t0) / 1000).toFixed(0)} с)`);
    for (const cfg of combos.filter((c) => key(c) === g)) {
      const hs = cache.get(g)!.train;
      rows.push({ cfg, train: counterSummary(simulateCounter(hs, m15, { ...o.bt, cfg }), hs[0]!.t, hs[hs.length - 1]!.t), test: null });
      if (++done % 25 === 0) o.log(`  ${done}/${combos.length} за ${((Date.now() - t0) / 1000).toFixed(0)} с`);
    }
  }
  const ranked = rows.filter((r) => r.train.trades >= 30).sort((a, b) => b.train.aprPct - a.train.aprPct);
  const top = ranked.slice(0, 10);
  for (const r of top) {
    const hs = cache.get(key(r.cfg))!.test;
    r.test = counterSummary(simulateCounter(hs, m15, { ...o.bt, cfg: r.cfg }), hs[0]!.t, hs[hs.length - 1]!.t);
  }
  const name = (c: Cfg) =>
    `${c.sides} ×${c.leverage} тейк ${c.takePct}% стоп ${c.stopPct ? `${c.stopPct}%` : "—"} добір −${c.addLossPct}%×${c.maxAdds} ${c.maxHoldHours}год ${c.minEntryAtr}ATR ${c.profileHours}h`;
  const text = [
    `Сітка Counter Trend: ${combos.length} комбінацій, навчання до ${o.trainTo}`,
    "",
    "Найкращі на навчанні:",
    ...top.map((r) => `${formatCounterLine(name(r.cfg), r.train)}\n    тест: ${formatCounterLine("", r.test!).trim()}`),
    "",
    "Найгірші на навчанні:",
    ...ranked.slice(-5).map((r) => formatCounterLine(name(r.cfg), r.train)),
  ].join("\n");
  console.log(text);
  await Promise.all([
    writeFile(join(o.out, "grid.txt"), text + "\n"),
    writeFile(join(o.out, "grid.json"), JSON.stringify(rows.map((r) => ({ cfg: r.cfg, train: r.train, test: r.test })), null, 2)),
  ]);
  console.log(`\nЗвіт: ${o.out}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
