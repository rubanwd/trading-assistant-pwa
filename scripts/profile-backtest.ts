/**
 * Бектест бота Volume Profile (горизонтальний профіль обсягу) на історичних свічках. Локально, не на Cloudflare:
 *   npm run backtest:profile
 *   npm run backtest:profile -- --mode break
 *   npm run backtest:profile -- --grid --train-to 2025-10    # підбір на навчальному періоді, перевірка на решті
 *
 * Свічки 15m, 1h і 4h з публічного архіву data.binance.vision (кеш у .backtest/cache). Рушій бере дані Bybit;
 * для монет топ-20 свічки двох бірж майже однакові, а архів Bybit зі свічками недоступний без API.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { botInfo, PROFILE_DEFAULTS, PROFILE_ENTRY_MODES, TUBE_FALLBACK, type ProfileConfig, type ProfileEntryMode } from "../src/shared/bots";
import { shiftMonth } from "../src/backtest/data";
import { loadSymbols, ROOT } from "../src/backtest/load";
import {
  formatProfileReport,
  profileHours,
  profileReport,
  profileSummary,
  profileTradesCsv,
  simulateProfile,
  type ProfileBacktestConfig,
  type ProfileHour,
} from "../src/backtest/profile";
import type { ProfileRankBy } from "../src/worker/bots/profile";
import type { Candle } from "../src/worker/market/types";
import type { SymbolCandles } from "../src/backtest/simulate";

const D = PROFILE_DEFAULTS;

const HELP = `Бектест бота Volume Profile: рівні з горизонтального профілю обсягу (POC і зона вартості).

  npm run backtest:profile -- [параметри]

  --from YYYY-MM     перший місяць (2023-11)
  --to YYYY-MM       останній місяць (попередній повний місяць)
  --symbols A,B      монети (топ-20 на листопад 2026, TUBE_FALLBACK)
  --mode fade|break  лімітки на краях зони з тейком POC або стоп-ордери за краями з тейком у R (${D.entryMode})
  --window N         вікно профілю, свічок 1h (${D.profileHours})
  --bins N           смуг у профілі (${D.bins})
  --va N             зона вартості, % обсягу (${D.valueAreaPct})
  --pick N           монет щогодини (${D.pickN})
  --stop N           стоп за входом, ATR 1h (${D.stopAtr})
  --target N         тейк у режимі break, R (${D.targetR})
  --min-target N     у режимі fade пропускати ордер, якщо POC дає менше R (${D.minTargetR})
  --min-stop N       стоп не ближче, % (${D.minStopPct})
  --max-edge N       край зони не далі від ціни, ATR (${D.maxEdgeAtr})
  --balance N        зона вартості не ширша за цю частку діапазону, 0 — без фільтра (${D.balanceMax})
  --hold N           найдовше тримати, год (${D.maxHoldHours})
  --max-pos N        позицій разом з ордерами (${D.maxPositions})
  --trend-only on|off лише ордер у бік руху монети (${D.trendOnly ? "on" : "off"})
  --skip-neutral on|off без ордерів, коли ринок без напрямку (${D.skipNeutral ? "on" : "off"})
  --rank S           edge | balance | move: як вибирати монети години (edge)
  --test-from YYYY-MM початок тестового періоду для розбивки (останні 12 повних місяців)
  --maker N --taker N --slippage N   комісії й проковзування, % (0.02, 0.05, 0)
  --grid             підбір параметрів на --from..--train-to і перевірка найкращих на решті періоду
  --train-to YYYY-MM кінець навчального періоду для --grid (2025-10)
  --out DIR          куди писати звіт (.backtest/out/vp_<from>_<to>)
`;

const onOff = (v: string | undefined, fallback: boolean) => {
  if (v === undefined) return fallback;
  if (v !== "on" && v !== "off") throw new Error(`on або off: ${v}`);
  return v === "on";
};

const num = (v: string | undefined, fallback: number) => {
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`не число: ${v}`);
  return n;
};

const monthStart = (m: string) => Date.parse(`${m}-01T00:00:00Z`);

async function main() {
  const { values } = parseArgs({
    options: {
      from: { type: "string" }, to: { type: "string" }, symbols: { type: "string" }, mode: { type: "string" }, window: { type: "string" },
      bins: { type: "string" }, va: { type: "string" }, pick: { type: "string" }, stop: { type: "string" }, target: { type: "string" },
      "min-target": { type: "string" }, "min-stop": { type: "string" }, "max-edge": { type: "string" }, balance: { type: "string" },
      hold: { type: "string" }, "max-pos": { type: "string" }, "trend-only": { type: "string" }, "skip-neutral": { type: "string" },
      rank: { type: "string" }, maker: { type: "string" }, taker: { type: "string" }, slippage: { type: "string" },
      grid: { type: "boolean" }, "train-to": { type: "string" }, "test-from": { type: "string" }, out: { type: "string" }, help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return console.log(HELP);
  const to = values.to ?? shiftMonth(new Date().toISOString().slice(0, 7), -1);
  const from = values.from ?? "2023-11";
  if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to) || from > to) throw new Error("--from і --to у форматі YYYY-MM, from не пізніше to");
  const symbols = values.symbols ? values.symbols.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean) : TUBE_FALLBACK;
  const entryMode = (values.mode ?? D.entryMode) as ProfileEntryMode;
  if (!PROFILE_ENTRY_MODES.includes(entryMode)) throw new Error("--mode: fade або break");
  const rankBy = (values.rank ?? "edge") as ProfileRankBy;

  const cfg: ProfileConfig = {
    topN: symbols.length,
    pickN: num(values.pick, D.pickN),
    profileHours: num(values.window, D.profileHours),
    bins: num(values.bins, D.bins),
    valueAreaPct: num(values.va, D.valueAreaPct),
    entryMode,
    stopAtr: num(values.stop, D.stopAtr),
    targetR: num(values.target, D.targetR),
    minTargetR: num(values["min-target"], D.minTargetR),
    minStopPct: num(values["min-stop"], D.minStopPct),
    maxEdgeAtr: num(values["max-edge"], D.maxEdgeAtr),
    balanceMax: num(values.balance, D.balanceMax),
    maxHoldHours: num(values.hold, D.maxHoldHours),
    maxPositions: num(values["max-pos"], D.maxPositions),
    trendOnly: onOff(values["trend-only"], D.trendOnly),
    skipNeutral: onOff(values["skip-neutral"], D.skipNeutral),
  };
  const fees = { makerPct: num(values.maker, 0.02), takerPct: num(values.taker, 0.05) };
  const slippagePct = num(values.slippage, 0);

  const data = await loadSymbols(symbols, from, to, (l) => process.stderr.write(l + "\n"), ["15m", "1h", "4h"]);
  const start = monthStart(from);
  const end = monthStart(shiftMonth(to, 1)) - 3_600_000;
  const m15 = new Map<string, Candle[]>(data.map((d) => [d.symbol, d["15m"]]));
  const out = values.out ?? join(ROOT, "out", `vp_${from}_${to}`);
  await mkdir(out, { recursive: true });

  if (values.grid) return grid(data, m15, { from, to, trainTo: values["train-to"] ?? "2025-10", fees, slippagePct, cfg, rankBy, start, end, out });

  process.stderr.write(`Ознаки: ${data.length} монет, ${from} — ${to}\n`);
  const t0 = Date.now();
  const hours = profileHours(data, start, end, cfg);
  process.stderr.write(`  ${hours.length} циклів за ${((Date.now() - t0) / 1000).toFixed(1)} с\n`);

  const bt: ProfileBacktestConfig = { cfg, fees, slippagePct, rankBy };
  const orders = simulateProfile(hours, m15, bt);
  const report = profileReport(orders, start, end);
  const text = formatProfileReport(report, { name: botInfo("vp").name, from, to, symbols: data.length, cfg, extra: `рейтинг ${rankBy}` });
  console.log(text);

  // Періоди: навчання, тест (підбір його не бачив) і стрес-тест проковзуванням — цифри для картки бектесту в застосунку.
  const testFrom = values["test-from"] ?? shiftMonth(to, -11);
  const split = monthStart(testFrom);
  const run = (hs: ProfileHour[], slip: number) => simulateProfile(hs, m15, { ...bt, slippagePct: slip }).filter((o) => o.filledAt !== null);
  const span = (hs: ProfileHour[]) => Math.max(1, (hs.length * 3_600_000) / 86_400_000);
  const period = (key: string, label: string, note: string, hs: ProfileHour[], slip: number) => {
    const all = simulateProfile(hs, m15, { ...bt, slippagePct: slip });
    const filled = all.filter((o) => o.filledAt !== null);
    const s = profileSummary(filled);
    return {
      key, label, note,
      trades: s.trades, perDay: Number((filled.length / span(hs)).toFixed(2)), winRate: s.winRate ?? 0, avgR: s.avgR ?? 0, ci: s.avgRCi,
      totalR: s.totalR, maxDrawdownR: s.maxDrawdownR, fillRate: all.length ? Number((filled.length / all.length).toFixed(2)) : null,
    };
  };
  const train = hours.filter((h) => h.t < split);
  const test = hours.filter((h) => h.t >= split);
  const periods = [
    period("full", "Увесь період", `${from} — ${to}`, hours, slippagePct),
    period("train", "Навчання", `${from} — ${shiftMonth(testFrom, -1)}, на ньому підібрано параметри`, train, slippagePct),
    period("test", "Тест", `${testFrom} — ${to}, підбір його не бачив`, test, slippagePct),
    period("slip2", "Проковзування 0.02%", "увесь період, на вході стоп-ордером і ринкових виходах", hours, 0.02),
    period("slip5", "Проковзування 0.05%", "увесь період, на вході стоп-ордером і ринкових виходах", hours, 0.05),
  ];
  const plines = periods.map(
    (x) =>
      `  ${x.label.padEnd(22)} угод ${String(x.trades).padStart(5)} · на добу ${x.perDay.toFixed(2)} · у плюсі ${Math.round(x.winRate * 100)}% · середнє ${x.avgR > 0 ? "+" : ""}${x.avgR.toFixed(3)}R${x.ci ? ` [${x.ci[0]} … ${x.ci[1]}]` : ""} · разом ${x.totalR.toFixed(0)}R · просадка ${x.maxDrawdownR.toFixed(0)}R · виконалось ${x.fillRate === null ? "—" : Math.round(x.fillRate * 100) + "%"}`,
  );
  const sides = (hs: ProfileHour[]) => {
    const o = run(hs, slippagePct);
    return (["long", "short"] as const).map((side) => `  ${side === "long" ? "Лонг" : "Шорт"} (тест)${" ".padEnd(10)} ${JSON.stringify(profileSummary(o.filter((x) => x.side === side)))}`);
  };
  const tail = ["", `Періоди (тест із ${testFrom}):`, ...plines, "", "Напрямок на тесті:", ...sides(test)].join("\n");
  console.log(tail);
  await Promise.all([
    writeFile(join(out, "report.txt"), text + "\n" + tail + "\n"),
    writeFile(join(out, "report.json"), JSON.stringify({ from, to, testFrom, symbols: data.map((d) => d.symbol), cfg, fees, slippagePct, rankBy, periods, ...report }, null, 2)),
    writeFile(join(out, "trades.csv"), profileTradesCsv(orders)),
  ]);
  console.log(`\nЗвіт і угоди: ${out}`);
}

/**
 * Сітка параметрів: кожна комбінація на навчальному періоді, потім найкращі за середнім R (не менше 200 угод)
 * перевіряються на тестовому періоді, якого підбір не бачив. Ознаки залежать від вікна профілю, смуг і зони
 * вартості, тож рахуються один раз на кожну таку трійку.
 */
async function grid(
  data: SymbolCandles[],
  m15: Map<string, Candle[]>,
  o: { from: string; to: string; trainTo: string; fees: ProfileBacktestConfig["fees"]; slippagePct: number; cfg: ProfileConfig; rankBy: ProfileRankBy; start: number; end: number; out: string },
) {
  const split = monthStart(shiftMonth(o.trainTo, 1));
  const combos: ProfileConfig[] = [];
  for (const profileHoursN of [120, 240])
    for (const entryMode of PROFILE_ENTRY_MODES)
      for (const stopAtr of [0.5, 1, 2])
        for (const maxEdgeAtr of [0.75, 1.5])
          for (const maxHoldHours of [6, 12, 24])
            for (const balanceMax of [0, 0.55])
              for (const filters of [false, true])
                // У режимі fade тейк — POC, тож перебирається найменший тейк, який бот бере; у break — сам тейк у R.
                for (const target of entryMode === "fade" ? [0.5, 1.5] : [1, 2, 3])
                  combos.push({
                    ...o.cfg,
                    profileHours: profileHoursN,
                    entryMode,
                    stopAtr,
                    maxEdgeAtr,
                    maxHoldHours,
                    balanceMax,
                    trendOnly: filters,
                    skipNeutral: filters,
                    ...(entryMode === "fade" ? { minTargetR: target } : { targetR: target }),
                  });
  const key = (c: ProfileConfig) => `${c.profileHours}:${c.bins}:${c.valueAreaPct}`;
  const groups = [...new Set(combos.map(key))];
  const rows: { cfg: ProfileConfig; train: ReturnType<typeof profileSummary>; test: ReturnType<typeof profileSummary> | null }[] = [];
  const t0 = Date.now();
  let done = 0;
  const cache = new Map<string, { train: ProfileHour[]; test: ProfileHour[] }>();
  for (const g of groups) {
    const sample = combos.find((c) => key(c) === g)!;
    const hours = profileHours(data, o.start, o.end, sample);
    cache.set(g, { train: hours.filter((h) => h.t < split), test: hours.filter((h) => h.t >= split) });
    process.stderr.write(`  ознаки ${g}: ${hours.length} циклів (${((Date.now() - t0) / 1000).toFixed(0)} с)\n`);
    for (const cfg of combos.filter((c) => key(c) === g)) {
      const bt: ProfileBacktestConfig = { cfg, fees: o.fees, slippagePct: o.slippagePct, rankBy: o.rankBy };
      rows.push({ cfg, train: profileSummary(simulateProfile(cache.get(g)!.train, m15, bt).filter((x) => x.filledAt !== null), false), test: null });
      if (++done % 50 === 0) process.stderr.write(`  ${done}/${combos.length} за ${((Date.now() - t0) / 1000).toFixed(0)} с\n`);
    }
  }
  const ranked = rows.filter((r) => r.train.trades >= 200 && r.train.avgR !== null).sort((a, b) => b.train.avgR! - a.train.avgR!);
  for (const r of ranked.slice(0, 15)) {
    const bt: ProfileBacktestConfig = { cfg: r.cfg, fees: o.fees, slippagePct: o.slippagePct, rankBy: o.rankBy };
    r.test = profileSummary(simulateProfile(cache.get(key(r.cfg))!.test, m15, bt).filter((x) => x.filledAt !== null));
  }
  const fmt = (s: ReturnType<typeof profileSummary> | null) =>
    s ? `${String(s.trades).padStart(5)} угод · ${s.winRate === null ? "—" : Math.round(s.winRate * 100) + "%"} · ${s.avgR === null ? "—" : s.avgR.toFixed(3)}R · ${s.totalR.toFixed(0)}R · DD ${s.maxDrawdownR}R` : "—";
  const name = (c: ProfileConfig) =>
    `${c.entryMode} · вікно ${c.profileHours} · стоп ${c.stopAtr} · край ${c.maxEdgeAtr} · ${c.maxHoldHours} год · баланс ${c.balanceMax} · тейк ${c.entryMode === "fade" ? `≥${c.minTargetR}R` : `${c.targetR}R`}${c.trendOnly ? " · фільтри" : ""}`;
  const lines = [
    `Сітка Volume Profile: ${combos.length} комбінацій · навчання ${o.from} — ${o.trainTo} · тест ${shiftMonth(o.trainTo, 1)} — ${o.to}`,
    `Рейтинг ${o.rankBy} · смуг ${o.cfg.bins} · зона ${o.cfg.valueAreaPct}% · тейк break ${o.cfg.targetR}R · тейк fade — POC (не менше ${o.cfg.minTargetR}R)`,
    "",
    "Найкращі на навчанні → тест:",
    ...ranked.slice(0, 15).map((r) => `  ${name(r.cfg).padEnd(72)} | ${fmt(r.train)} | тест ${fmt(r.test)}`),
    "",
    "Найгірші на навчанні:",
    ...ranked.slice(-5).map((r) => `  ${name(r.cfg).padEnd(72)} | ${fmt(r.train)}`),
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
