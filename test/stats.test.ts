import { describe, expect, it } from "vitest";
import { SETTINGS, validatePlaybook, validateSettings } from "../src/shared/settings";
import { calibration, computeStats, hit, type SignalStatRow, type StatsInput } from "../src/worker/stats";
import { dueWeekly, localTime } from "../src/worker/time";
import { sanitizeWeekly, weeklyBody } from "../src/worker/weekly";

let id = 0;
const sig = (over: Partial<SignalStatRow> = {}): SignalStatRow => ({
  id: ++id, created_at: "2026-11-10T10:00:00.000Z", resolved_at: null, setup: "trend_pullback", status: "pending",
  result_r: null, fee_r: null, p_analyst: 0.55, p_skeptic: 0.62, playbook_version: 1, shadow_status: null, shadow_r: null, hit: null, shadow_hit: null, action: null, ...over,
});
const input = (signals: SignalStatRow[], over: Partial<StatsInput> = {}): StatsInput => ({
  signals, forecasts: [], funnel: [], spend: [], budgetUsd: 25, riskPct: 1, btc: { start: null, end: null }, from: null, to: "2026-11-12T00:00:00.000Z", ...over,
});

describe("статистика", () => {
  const rows = [
    sig({ status: "exited", result_r: 2, fee_r: 0.05, hit: 1, action: "taken" }),
    sig({ status: "exited", result_r: 3, fee_r: 0.06, hit: 1, setup: "breakout_retest", action: "skipped" }),
    sig({ status: "stopped", result_r: -1, fee_r: 0.05, hit: 0, action: "taken" }),
    sig({ status: "expired", result_r: null }), // без входу: не угода
    sig({ status: "expired", result_r: -0.4, fee_r: 0.04 }), // закрито за часом
    sig({ status: "active" }),
    sig({ status: "rejected", shadow_status: "stopped", shadow_r: -1.05, shadow_hit: 0, p_skeptic: 0.4 }),
    sig({ status: "rejected", shadow_status: "pending", shadow_r: null }),
  ];
  const s = computeStats(input(rows, { btc: { start: 100_000, end: 95_000 }, riskPct: 1 }));

  it("рахує лише угоди з результатом і віднімає комісії", () => {
    expect(s.summary).toMatchObject({ published: 6, open: 1, closed: 4, wins: 2, winRate: 0.5, totalR: 3.4, avgR: 0.85, avgFeeR: 0.05 });
    // 1.95 + 2.94 − 1.05 − 0.44 = 3.4
  });

  it("порівнює з утриманням BTC", () => {
    expect(s.summary.equityPct).toBe(3.4);
    expect(s.summary.btcHoldPct).toBe(-5);
  });

  it("розбивка за сетапами, версіями правил і журналом", () => {
    expect(s.bySetup.map((g) => [g.setup, g.published, g.closed, g.totalR])).toEqual([
      ["breakout_retest", 1, 1, 2.94],
      ["trend_pullback", 5, 3, 0.46],
    ]);
    expect(s.byVersion).toEqual([{ version: 1, closed: 4, wins: 2, winRate: 0.5, avgR: 0.85, totalR: 3.4 }]);
    expect(s.journal.taken).toMatchObject({ closed: 2, totalR: 0.9 });
    expect(s.journal.skipped).toMatchObject({ closed: 1, totalR: 2.94 });
    expect(s.journal.none).toMatchObject({ closed: 1, totalR: -0.44 });
  });

  it("тіньовий результат відхилених", () => {
    expect(s.rejected).toMatchObject({ count: 2, closed: 1, totalR: -1.05 });
  });

  it("калібрування: ціна пройшла +1R до закриття; нерозв'язані не рахуються; відхилені за тінню", () => {
    expect(hit({ status: "exited", hit: 1, shadow_hit: null })).toBe(1);
    expect(hit({ status: "active", hit: null, shadow_hit: null })).toBeNull();
    expect(hit({ status: "rejected", hit: null, shadow_hit: 0 })).toBe(0);
    // два виходи з +1R, один стоп опубліковані + один тіньовий стоп
    expect(s.calibration.analyst.n).toBe(4);
    expect(s.calibration.skeptic.bins).toEqual([
      { from: 0.4, to: 0.5, n: 1, predicted: 0.4, actual: 0 },
      { from: 0.6, to: 0.7, n: 3, predicted: 0.62, actual: 0.667 },
    ]);
  });

  it("бал Браєра і кошики", () => {
    const c = calibration([{ p: 0.6, hit: 1 }, { p: 0.6, hit: 0 }, { p: 1, hit: 1 }]);
    expect(c.brier).toBeCloseTo((0.16 + 0.36 + 0) / 3, 3);
    expect(c.bins.map((b) => [b.from, b.n])).toEqual([[0.6, 2], [0.9, 1]]);
    expect(calibration([])).toEqual({ n: 0, brier: null, bins: [] });
  });

  it("воронка й витрати", () => {
    const t = computeStats(input([], {
      funnel: [{ detection: true, detected: 3, filtered: { rr: 2 }, reviewed: 1, published: 1, rejected: 0 }, { detection: false }, { detection: true, detected: 1, filtered: { rr: 1, regime: 1 } }],
      spend: [{ pipeline: "news", usd: 0.1, calls: 10 }, { pipeline: "analyst", usd: 0.5, calls: 3 }],
    }));
    expect(t.funnel).toEqual({ scans: 2, detected: 4, filtered: { rr: 3, regime: 1 }, reviewed: 1, published: 1, rejected: 0 });
    expect(t.spend.monthUsd).toBe(0.6);
    expect(t.spend.byPipeline[0]!.pipeline).toBe("analyst");
    expect(t.summary).toMatchObject({ closed: 0, winRate: null, avgR: null, btcHoldPct: null });
  });
});

describe("тижневий розбір", () => {
  it("настає в неділю за місцевим часом", () => {
    // 15.11.2026 неділя; 12:00 за Києвом = 10:00 UTC.
    expect(localTime(Date.UTC(2026, 10, 15, 10, 0), "Europe/Kyiv").weekday).toBe(0);
    expect(dueWeekly(Date.UTC(2026, 10, 15, 10, 0), "Europe/Kyiv", "12:00")).toEqual({ date: "2026-11-15" });
    expect(dueWeekly(Date.UTC(2026, 10, 15, 9, 59), "Europe/Kyiv", "12:00")).toBeNull();
    expect(dueWeekly(Date.UTC(2026, 10, 14, 12, 0), "Europe/Kyiv", "12:00")).toBeNull();
    // 23:30 UTC суботи вже неділя в Києві.
    expect(dueWeekly(Date.UTC(2026, 10, 14, 23, 30), "Europe/Kyiv", "00:00")).toEqual({ date: "2026-11-15" });
  });

  it("перевіряє відповідь моделі", () => {
    const r = sanitizeWeekly({
      headline: "Відкати працюють, пробої ні",
      summary: "s",
      working: ["a", "b", "c", "d"],
      failing: [],
      calibration: "c",
      proposals: [{ target: "breakout_retest", change: "вимагати обсяг", reason: "r", evidence: "e" }, { target: "evil", change: "x", reason: "", evidence: "" }, { target: "filter", change: "", reason: "", evidence: "" }],
      next_week: ["n"],
    });
    expect(r.working).toHaveLength(3);
    expect(r.proposals).toEqual([{ target: "breakout_retest", change: "вимагати обсяг", reason: "r", evidence: "e" }]);
    expect(() => sanitizeWeekly({})).toThrow();
  });

  it("без розбору моделі заголовок складає код", () => {
    const stats = computeStats(input([sig({ status: "tp1", result_r: 2, fee_r: 0.1 })]));
    const body = weeklyBody(stats, stats, null, "стеля витрат вичерпана");
    expect(body.content).toEqual({ headline: "Тиждень: 1 закритих сигналів, +1.9R після комісій", theses: [] });
    expect(body.reviewNote).toBe("стеля витрат вичерпана");
  });
});

describe("налаштування", () => {
  it("приймає коректні значення й нормалізує їх", () => {
    const { values, errors } = validateSettings({
      watchlist: ["btcusdt", "ETHUSDT", "BTCUSDT"],
      min_stop_pct: 1.5,
      quiet_hours: null,
      macro_events: [{ at: "2026-12-16T19:00:00Z", name: "ФРС" }, "2026-12-10T13:30:00Z"],
      report_times: { morning: "07:30", evening: "20:30", extra: 1 },
      deposit_usd: null,
      timezone: "Europe/Kyiv",
    });
    expect(errors).toEqual({});
    expect(values.watchlist).toEqual(["BTCUSDT", "ETHUSDT"]);
    expect(values.macro_events).toEqual([{ at: "2026-12-10T13:30:00.000Z", name: "" }, { at: "2026-12-16T19:00:00.000Z", name: "ФРС" }]);
    expect(values.report_times).toEqual({ morning: "07:30", evening: "20:30" });
  });

  it("відхиляє некоректні значення й невідомі ключі", () => {
    const { values, errors } = validateSettings({
      min_stop_pct: -1, skeptic_threshold: 60, max_active_signals: 2.5, watchlist: ["BTC"], quiet_hours: { from: "25:00", to: "07:00" },
      news_feeds: [{ source: "x", url: "http://insecure.com/rss" }], timezone: "Mars/Olympus", market_source: "kraken", secret: 1,
    });
    expect(values).toEqual({});
    expect(Object.keys(errors).sort()).toEqual(["market_source", "max_active_signals", "min_stop_pct", "news_feeds", "quiet_hours", "secret", "skeptic_threshold", "timezone", "watchlist"]);
  });

  it("кожне стартове налаштування з міграцій проходить перевірку", () => {
    const defaults: Record<string, unknown> = {
      timezone: "Europe/Kyiv", report_times: { morning: "07:30", evening: "20:30" }, risk_per_trade_pct: 0.5, skeptic_threshold: 0.45,
      max_active_signals: 10, min_stop_pct: 1, macro_blackout_hours: 2, max_signal_pushes_per_day: 5, signal_max_hold_hours: 120,
      signal_cooldown_hours: 6, max_candidates_per_scan: 5, quiet_hours: { from: "23:00", to: "07:00" }, macro_events: [], deposit_usd: null,
      fee_maker_pct: 0.02, fee_taker_pct: 0.05, retention_days: 30, weekly_review_time: "12:00", playbook_min_days: 14, market_source: "auto", signals_enabled: "on", pick_enabled: "on", pick_horizon_hours: 24, pick_style: "swing", pick_min_rsi_1h: 65,
      watchlist: ["BTCUSDT", "ETHUSDT"], news_feeds: [{ source: "coindesk", url: "https://www.coindesk.com/arc/outboundfeeds/rss" }],
      stocks_enabled: "on", stocks_benchmark: "SPYUSDT", stocks_watchlist: ["SPYUSDT", "AAPLUSDT"], stocks_report_times: { morning: "16:00", evening: "23:15" },
      stocks_news_feeds: [{ source: "marketwatch", url: "https://feeds.content.dowjones.io/public/rss/mw_topstories" }],
      tube_enabled: "on", tube_top_n: 20, tube_pick_n: 3, tube_entry_atr: 1, tube_bias_ratio: 2, tube_bias_side: "counter", tube_stop_atr: 3,
      tube_target_r: 0.5, tube_min_stop_pct: 0.5, tube_max_hold_hours: 12, tube_max_positions: 6,
      tube_trend_only: "on", tube_skip_neutral: "on",
      brk_enabled: "on", brk_top_n: 20, brk_pick_n: 3, brk_entry_atr: 2, brk_bias_ratio: 2, brk_bias_side: "off", brk_stop_atr: 3,
      brk_target_r: 3, brk_min_stop_pct: 0.5, brk_max_hold_hours: 12, brk_max_positions: 6, brk_trend_only: "off", brk_skip_neutral: "off",
      chn_enabled: "on", chn_symbols: ["BTCUSDT"], chn_entry_days: 20, chn_exit_days: 10, chn_entry_window_hours: 2, chn_max_units: 3, chn_max_positions: 3,
      cm5_enabled: "on", cm5_symbols: ["BTCUSDT", "ETHUSDT", "BNBUSDT", "SOLUSDT", "XRPUSDT"], cm5_entry_days: 20, cm5_exit_days: 10, cm5_entry_window_hours: 2,
      cm5_max_units: 2, cm5_max_positions: 5,
      cm10_enabled: "on", cm10_symbols: ["DOGEUSDT", "ADAUSDT", "TRXUSDT", "AVAXUSDT", "LINKUSDT", "DOTUSDT", "BCHUSDT", "LTCUSDT", "ATOMUSDT", "ETCUSDT"],
      cm10_entry_days: 20, cm10_exit_days: 10, cm10_entry_window_hours: 2, cm10_max_units: 2, cm10_max_positions: 10,
      cry_enabled: "on", cry_top_n: 20, cry_lookback_days: 3, cry_entry_apr: 20, cry_exit_apr: 5, cry_max_positions: 5,
      trb_enabled: "on", trb_top_n: 10, trb_sma_days: 50, trb_vol_days: 30, trb_target_vol: 0.5, trb_band: 0.25, trb_sides: "long",
      vp_enabled: "on", vp_top_n: 20, vp_pick_n: 3, vp_profile_hours: 240, vp_bins: 50, vp_value_area_pct: 70, vp_entry_mode: "break",
      vp_stop_atr: 2, vp_target_r: 3, vp_min_target_r: 0.5, vp_min_stop_pct: 0.5, vp_max_edge_atr: 1.5, vp_balance_max: 0,
      vp_max_hold_hours: 24, vp_max_positions: 6, vp_trend_only: "off", vp_skip_neutral: "off",
      ctr_enabled: "on", ctr_top_n: 50, ctr_parts: 4, ctr_pick_n: 4, ctr_leverage: 5, ctr_take_pct: 10, ctr_stop_pct: 25, ctr_add_loss_pct: 20,
      ctr_add_after_hours: 1, ctr_add_take_pct: 1, ctr_max_adds: 1, ctr_max_hold_hours: 24, ctr_profile_hours: 240, ctr_bins: 50, ctr_sides: "long",
      ctr_min_entry_atr: 1, ctr_max_entry_atr: 4, ctr_trend_factor: 0.5, ctr_regime: "off", ctr_neutral: "long", ctr_hard_hold_hours: 0,
      ctb_enabled: "on", ctb_top_n: 50, ctb_parts: 4, ctb_pick_n: 4, ctb_leverage: 5, ctb_take_pct: 10, ctb_stop_pct: 25, ctb_add_loss_pct: 20,
      ctb_add_after_hours: 1, ctb_add_take_pct: 1, ctb_max_adds: 1, ctb_max_hold_hours: 24, ctb_profile_hours: 240, ctb_bins: 50, ctb_sides: "long",
      ctb_min_entry_atr: 1, ctb_max_entry_atr: 4, ctb_trend_factor: 0.5, ctb_regime: "market", ctb_neutral: "long", ctb_hard_hold_hours: 0,
      cts_enabled: "on", cts_top_n: 50, cts_parts: 4, cts_pick_n: 4, cts_leverage: 5, cts_take_pct: 10, cts_stop_pct: 25, cts_add_loss_pct: 20,
      cts_add_after_hours: 1, cts_add_take_pct: 1, cts_max_adds: 1, cts_max_hold_hours: 48, cts_profile_hours: 240, cts_bins: 50, cts_sides: "short",
      cts_min_entry_atr: 1, cts_max_entry_atr: 4, cts_trend_factor: 0.5, cts_regime: "market", cts_neutral: "both", cts_hard_hold_hours: 0,
      ctd_enabled: "on", ctd_top_n: 50, ctd_parts: 4, ctd_pick_n: 4, ctd_leverage: 5, ctd_take_pct: 10, ctd_stop_pct: 25, ctd_add_loss_pct: 20,
      ctd_add_after_hours: 1, ctd_add_take_pct: 1, ctd_max_adds: 1, ctd_max_hold_hours: 24, ctd_profile_hours: 240, ctd_bins: 50, ctd_sides: "both",
      ctd_min_entry_atr: 1, ctd_max_entry_atr: 4, ctd_trend_factor: 0.5, ctd_regime: "market", ctd_neutral: "long", ctd_hard_hold_hours: 0,
      csr_enabled: "on", csr_top_n: 50, csr_parts: 4, csr_pick_n: 4, csr_leverage: 5, csr_take_pct: 10, csr_stop_pct: 25, csr_add_loss_pct: 20,
      csr_add_after_hours: 1, csr_add_take_pct: 1, csr_max_adds: 1, csr_max_hold_hours: 48, csr_profile_hours: 240, csr_bins: 50, csr_sides: "short",
      csr_min_entry_atr: 1, csr_max_entry_atr: 4, csr_trend_factor: 0.5, csr_regime: "off", csr_neutral: "both", csr_hard_hold_hours: 0,
      cdr_enabled: "on", cdr_top_n: 50, cdr_parts: 4, cdr_pick_n: 4, cdr_leverage: 5, cdr_take_pct: 10, cdr_stop_pct: 25, cdr_add_loss_pct: 20,
      cdr_add_after_hours: 1, cdr_add_take_pct: 1, cdr_max_adds: 1, cdr_max_hold_hours: 24, cdr_profile_hours: 240, cdr_bins: 50, cdr_sides: "both",
      cdr_min_entry_atr: 1, cdr_max_entry_atr: 4, cdr_trend_factor: 0.5, cdr_regime: "off", cdr_neutral: "long", cdr_hard_hold_hours: 0,
      cte_enabled: "on", cte_top_n: 50, cte_parts: 4, cte_pick_n: 4, cte_leverage: 5, cte_take_pct: 10, cte_stop_pct: 25, cte_add_loss_pct: 20,
      cte_add_after_hours: 1, cte_add_take_pct: 1, cte_max_adds: 1, cte_max_hold_hours: 24, cte_profile_hours: 240, cte_bins: 50, cte_sides: "long",
      cte_min_entry_atr: 1, cte_max_entry_atr: 4, cte_trend_factor: 0.5, cte_regime: "off", cte_neutral: "long", cte_hard_hold_hours: 0,
      // Три поля реального виконання є в усій родині, але ненульові лише в Counter Trend Real.
      cte_min_turnover_m: 25, cte_slippage_pct: 0.05, cte_fill_depth_pct: 0.05,
      ctr_min_turnover_m: 0, ctr_slippage_pct: 0, ctr_fill_depth_pct: 0,
      ctb_min_turnover_m: 0, ctb_slippage_pct: 0, ctb_fill_depth_pct: 0,
      cts_min_turnover_m: 0, cts_slippage_pct: 0, cts_fill_depth_pct: 0,
      csr_min_turnover_m: 0, csr_slippage_pct: 0, csr_fill_depth_pct: 0,
      ctd_min_turnover_m: 0, ctd_slippage_pct: 0, ctd_fill_depth_pct: 0,
      cdr_min_turnover_m: 0, cdr_slippage_pct: 0, cdr_fill_depth_pct: 0,
      evt_enabled: "off", evt_fast_pulse: "on", evt_top_n: 30, evt_max_positions: 3, evt_vol_window: 288, evt_min_vol_mult: 20, evt_min_move_mult: 3,
      evt_max_move_mult: 10, evt_min_move_pct: 1, evt_stop_atr: 3, evt_min_stop_pct: 1, evt_target_r: 2, evt_max_hold_hours: 12, evt_cooldown_hours: 12,
      evt_direction: "momentum", evt_sides: "both", evt_max_age_min: 30, evt_min_relevance: 0.7, evt_min_impact: "high", evt_require_ai: "on",
      evt_min_prob: 45, evt_max_ai_per_day: 20,
      spk_enabled: "off", spk_top_n: 100, spk_chunk: 8, spk_max_positions: 4, spk_vol_window: 288, spk_min_vol_mult: 20, spk_min_move_mult: 3,
      spk_max_move_mult: 10, spk_min_move_pct: 1, spk_min_turnover_m: 50, spk_stop_atr: 3, spk_min_stop_pct: 1, spk_target_r: 2,
      spk_max_hold_hours: 12, spk_cooldown_hours: 12, spk_direction: "momentum", spk_sides: "both", spk_max_age_min: 45,
      aim_enabled: "on", aim_style: "swing", aim_min_rsi_1h: 70, aim_target_r: 3, aim_stop_atr: 1.5, aim_stop_tf: "4h",
      aim_horizon_hours: 48, aim_entry: "market", aim_regime: "off", aim_neutral: "both", aim_min_score: 0,
      ais_enabled: "on", ais_style: "swing", ais_min_rsi_1h: 75, ais_target_r: 3, ais_stop_atr: 1.5, ais_stop_tf: "4h",
      ais_horizon_hours: 48, ais_entry: "market", ais_regime: "off", ais_neutral: "both", ais_min_score: 0,
      aiw_enabled: "on", aiw_style: "swing", aiw_min_rsi_1h: 65, aiw_target_r: 3, aiw_stop_atr: 2.5, aiw_stop_tf: "4h",
      aiw_horizon_hours: 48, aiw_entry: "market", aiw_regime: "off", aiw_neutral: "both", aiw_min_score: 0,
    };
    expect(validateSettings(defaults).errors).toEqual({});
    expect(SETTINGS.map((s) => s.key).sort()).toEqual(Object.keys(defaults).sort());
  });

  it("правила сетапів: кожен активний сетап і розумна довжина", () => {
    const text = "x".repeat(60);
    expect(validatePlaybook({ trend_breakout: text }).ok).toBe(true);
    expect(validatePlaybook({ trend_pullback: text })).toEqual({ ok: false, error: "trend_breakout: від 50 до 3000 символів" });
    expect(validatePlaybook(null).ok).toBe(false);
  });
});
