/**
 * Портфельний бектест Channel 20/10: ті самі правила 20/10 на кількох монетах.
 *   npm run backtest:channel:multi
 *   npm run backtest:channel:multi -- --coins BTC,ETH,SOL --max-positions 3 --hourly
 *
 * Свічки й фандинг — архів data.binance.vision (кеш у .backtest/cache). Без --hourly стоп перевіряється
 * денними свічками: для цієї стратегії майже те саме (стоп міняється лише на межі доби), зате дешево на 20 монетах.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CHANNEL_DEFAULTS } from "../src/shared/bots";
import { channelSummary, formatChannelLine } from "../src/backtest/channel";
import { runPortfolio, smaRegime, type CoinSeries } from "../src/backtest/channelMulti";
import { months, shiftMonth } from "../src/backtest/data";
import { loadSymbols, pool, ROOT } from "../src/backtest/load";
import { fundingMonth } from "../src/research/load";
import { mergeByTime } from "../src/research/data";

const HELP = `Портфельний бектест Channel 20/10 на кількох монетах.

  --coins A,B,C       монети без USDT (типово 15 найліквідніших)
  --from YYYY-MM      перший місяць сигналів (2021-01)
  --to YYYY-MM        останній місяць
  --test-from YYYY-MM початок тестового періоду (останні 12 повних місяців)
  --max-positions N   стеля одночасних позицій (перебір 1,2,3,4,5,6,8,10 якщо не задано)
  --entry N / --exit N канал входу / стопа (${CHANNEL_DEFAULTS.c2010.entryDays}/${CHANNEL_DEFAULTS.c2010.exitDays})
  --sides both|long|short  які пробої брати (both)
  --hourly            перевіряти стоп годинними свічками (повільніше)
  --taker N / --slippage N  комісія і проковзування, % за сторону (0.055 / 0.05)
`;

const DEFAULT_COINS = ["BTC", "ETH", "BNB", "XRP", "SOL", "ADA", "DOGE", "AVAX", "DOT", "LINK", "LTC", "BCH", "TRX", "ETC", "ATOM"];

const num = (v: string | undefined, f: number) => (v === undefined ? f : Number(v));
const monthStart = (m: string) => Date.parse(`${m}-01T00:00:00Z`);
const DAY = 86_400_000;

async function main() {
  const { values } = parseArgs({
    options: {
      coins: { type: "string" }, from: { type: "string" }, to: { type: "string" }, "test-from": { type: "string" },
      "max-positions": { type: "string" }, entry: { type: "string" }, exit: { type: "string" }, sides: { type: "string" },
      hourly: { type: "boolean" }, regime: { type: "string" }, "per-coin": { type: "string" }, "regime-days": { type: "string" }, leader: { type: "string" }, taker: { type: "string" }, slippage: { type: "string" }, out: { type: "string" }, help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return console.log(HELP);
  const coins = (values.coins ?? DEFAULT_COINS.join(",")).split(",").map((c) => c.trim().toUpperCase()).filter(Boolean).map((c) => (c.endsWith("USDT") ? c : `${c}USDT`));
  const to = values.to ?? shiftMonth(new Date().toISOString().slice(0, 7), -1);
  const from = values.from ?? "2021-01";
  const testFrom = values["test-from"] ?? shiftMonth(to, -11);
  const cfg = { entryDays: num(values.entry, CHANNEL_DEFAULTS.c2010.entryDays), exitDays: num(values.exit, CHANNEL_DEFAULTS.c2010.exitDays) };
  const fees = { makerPct: 0.02, takerPct: num(values.taker, 0.055) };
  const slippagePct = num(values.slippage, 0.05);
  const sides = (values.sides ?? "both") as "both" | "long" | "short";
  const log = (l: string) => process.stderr.write(l + "\n");

  const tfs = values.hourly ? (["1h", "1d"] as const) : (["1d"] as const);
  const loaded = await loadSymbols(coins, shiftMonth(from, -2), to, log, [...tfs], { warmup: { "1d": 0, "1h": 0 }, concurrency: 24 });
  const monthList = months(shiftMonth(from, -2), to);
  log(`Завантаження фандингу: ${loaded.length} монет × ${monthList.length} місяців`);
  const end = monthStart(shiftMonth(to, 1));
  const series: CoinSeries[] = await pool(
    loaded.map((d) => async () => {
      const parts = [];
      for (const m of monthList) parts.push(await fundingMonth(d.symbol, m));
      return {
        symbol: d.symbol,
        daily: d["1d"].filter((c) => c.openTime < end),
        hourly: d["1h"].filter((c) => c.openTime < end),
        funding: mergeByTime(parts).map((f) => ({ at: f.at, rate: f.rate })),
      };
    }),
    16,
  );

  const leaderSym = (values.leader ?? "BTC").toUpperCase().replace(/USDT$/, "") + "USDT";
  const regimeDays = num(values["regime-days"], 50);
  const leaderDaily = series.find((s) => s.symbol === leaderSym)?.daily ?? [];
  const regime = values.regime === "market" ? smaRegime(leaderDaily, regimeDays) : null;
  const start = monthStart(from);
  const split = monthStart(testFrom);
  const lines: string[] = [];
  const out = (s = "") => { console.log(s); lines.push(s); };
  out(`Channel ${cfg.entryDays}/${cfg.exitDays} · портфель з ${series.length} монет · ${from} — ${to} · тест з ${testFrom}`);
  out(`Монети: ${series.map((s) => s.symbol.replace("USDT", "")).join(" ")}`);
  out(`Стоп перевіряється ${values.hourly ? "годинними" : "денними"} свічками · taker ${fees.takerPct}% · проковзування ${slippagePct}% · боки: ${sides} · сито режиму: ${values.regime === "market" ? `${leaderSym.replace("USDT", "")} проти SMA ${regimeDays}` : "немає"}`);
  out("");

  const run = (maxPositions: number, f: number, t: number) => runPortfolio(series, f, t, { cfg, fees, slippagePct, maxPositions, sides, regime, perCoin: num(values["per-coin"], 1) });
  const days = (f: number, t: number) => (t - f) / DAY;

  const caps = values["max-positions"] ? [Number(values["max-positions"])] : [1, 2, 3, 4, 5, 6, 8, 10];
  out("== Стеля одночасних позицій (увесь період) ==");
  for (const cap of caps) {
    const r = run(cap, start, end);
    const s = channelSummary(r.trades, days(start, end));
    out(`${formatChannelLine(`${cap} поз.`, s)} · на добу ${s.perDay} · пік ${r.stats.peakPositions} · пропущено: монета зайнята ${r.stats.coinBusy}, немає місця ${r.stats.noSlot}`);
  }
  out("");

  for (const cap of caps) {
    const full = run(cap, start, end);
    const train = run(cap, start, split);
    const test = run(cap, split, end);
    const sm = (r: ReturnType<typeof run>, f: number, t: number) => channelSummary(r.trades, days(f, t));
    out(`== Стеля ${cap} ==`);
    out(formatChannelLine("Увесь період", sm(full, start, end)));
    out(formatChannelLine("Навчання", sm(train, start, split)));
    out(formatChannelLine("Тест", sm(test, split, end)));
    out(formatChannelLine("Лонг (увесь)", channelSummary(full.trades.filter((t) => t.side === "long"), days(start, end))));
    out(formatChannelLine("Шорт (увесь)", channelSummary(full.trades.filter((t) => t.side === "short"), days(start, end))));
    const fs = sm(full, start, end);
    out(`  тривалість ${fs.avgHoldDays ?? "—"} діб · прибуток ${fs.avgWinR ?? "—"}R / збиток ${fs.avgLossR ?? "—"}R · фандинг ${fs.avgFundingR ?? "—"}R`);
    out("");
  }

  const main = run(caps[caps.length - 1]!, start, end);
  out(`== По монетах (стеля ${caps[caps.length - 1]}) ==`);
  const bySym = [...new Set(main.trades.map((t) => t.symbol))].map((sym) => ({ sym, s: channelSummary(main.trades.filter((t) => t.symbol === sym), days(start, end)) }));
  for (const { sym, s } of bySym.sort((a, b) => b.s.totalR - a.s.totalR)) out(formatChannelLine(sym.replace("USDT", ""), s));
  out("");
  out("== Роки ==");
  for (const y of [...new Set(main.trades.map((t) => new Date(t.filledAt).getUTCFullYear()))].sort()) {
    out(formatChannelLine(String(y), channelSummary(main.trades.filter((t) => new Date(t.filledAt).getUTCFullYear() === y), 365)));
  }

  const dir = values.out ?? join(ROOT, "out", `channel_multi_${from}_${to}`);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "report.txt"), lines.join("\n") + "\n");
  console.log(`\nЗвіт: ${dir}`);
}

main().catch((e) => { console.error(String(e instanceof Error ? (e.stack ?? e.message) : e)); process.exit(1); });
