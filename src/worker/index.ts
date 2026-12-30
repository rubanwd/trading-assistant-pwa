import { Hono } from "hono";
import { channelCoins, type ChannelCycleDetail, type CounterCycleDetail, type EventCycleDetail, type SpikeCycleDetail, type TubeCycleDetail } from "./engine";
import { checkAccess } from "./access";
import { engineStub, type Env } from "./env";
/**
 * Розклад швидкого шляху бота подій. Має збігатися з wrangler.jsonc: за ним обробник scheduled
 * відрізняє хвилинний Cron (лише pulse) від 30-хвилинного (повний цикл).
 */
const FAST_CRON = "*/2 * * * *";
import { parseSubscription } from "./push";
import { SETTINGS, validatePlaybook, validateSettings } from "../shared/settings";
import {
  checkKeyPair,
  isLiveBot,
  isLiveExchange,
  liveConfig,
  liveKeys,
  LIVE_BOT_BLOCKED,
  LIVE_BOT_IDS,
  LIVE_ENABLED_KEY,
  LIVE_LIMITS,
  type LiveBotId,
  type LiveConfig,
} from "../shared/live";
import { dropKeys, saveKeys } from "./live/keys";
import { settingValues } from "./settingsRead";
import { botCurves, curveKeys } from "./botCurves";
import type { LiveCycleDetail } from "./live/run";
import { AGENTS, AI_KEYS, aiFromSettings, DEFAULT_AI, validateAi, type AgentConfig, type AiConfig, type ModelInfo } from "../shared/ai";
import { PIPELINE_AGENT } from "./llm";
import { PLAYBOOK_DEFAULT } from "./signals/review";
import { calibration, hit, loadStats } from "./stats";
import { netR, outcome, summarize, type PickRecord } from "./pickStats";
import { AI_BACKTEST, AI_BOT_IDS, aiBotInfo, aiConfig, aiEnabled, aiKeys, isAiBot, type AiBotId } from "../shared/aiBots";
import type { Fees } from "../shared/risk";
import { CRYPTO_LEADER, parseDesk, STOCKS_LEADER_DEFAULT, type Desk } from "../shared/desk";
import {
  type CounterBotId,
  isCounterBot,
  counterCfg,
  DUAL_KEYS,
  botEnabledKey,
  botKeys,
  BOTS,
  CARRY_KEYS,
  carryConfig,
  channelCfg,
  channelKeys,
  isChannelBot,
  type TubeBotId,
  COUNTER_KEYS,
  counterConfig,
  EVENT_KEYS,
  eventConfig,
  isBotId,
  PROFILE_KEYS,
  profileConfig,
  RETEST_KEYS,
  retestConfig,
  SPIKE_KEYS,
  spikeConfig,
  TREND_KEYS,
  trendConfig,
  tubeConfig,
  type BotId,
  type BotRankInput,
} from "../shared/bots";
import { carryNetPct } from "./bots/carry";
import { counterRoiPct } from "./bots/counter";
import { netR as tubeNetR, outcomeOf, tubeGroup, tubeSummarize, type TubeRecord } from "./bots/tubeStats";

export { Engine } from "./engine";

const app = new Hono<{ Bindings: Env }>();

// Вхід: перед застосунком стоїть Cloudflare Access, а API ще й перевіряє підпис його токена.
// Без налаштованих ACCESS_TEAM_DOMAIN і ACCESS_AUD API закрите.
app.use("/api/*", async (c, next) => {
  if (c.env.DEV === "1" || c.req.path === "/api/health") return next();
  const teamDomain = c.env.ACCESS_TEAM_DOMAIN ?? "";
  const aud = c.env.ACCESS_AUD ?? "";
  if (!teamDomain || !aud) return c.json({ error: "Cloudflare Access не налаштовано: задай ACCESS_TEAM_DOMAIN і ACCESS_AUD" }, 401);
  const token = c.req.header("Cf-Access-Jwt-Assertion") ?? /(?:^|;\s*)CF_Authorization=([^;]+)/.exec(c.req.header("Cookie") ?? "")?.[1];
  try {
    const res = await checkAccess(token, { aud, teamDomain, loadKeys: () => engineStub(c.env).accessKeys(teamDomain) });
    if (!res.ok) return c.json({ error: `unauthorized: ${res.reason}` }, 401);
  } catch (e) {
    console.error("перевірка Access:", e);
    return c.json({ error: "не вдалося перевірити вхід" }, 503);
  }
  return next();
});

app.get("/api/health", (c) => c.json({ ok: true }));

/** Режим із запиту: ?desk=crypto | stocks; без нього — крипто. */
const deskOf = (c: { req: { query: (k: string) => string | undefined } }): Desk => parseDesk(c.req.query("desk"));

/** Значення налаштувань одним запитом. */
/** Орієнтир ринку режиму: BTC або ETF індексу для акцій. */
async function leaderOf(db: D1Database, desk: Desk): Promise<string> {
  if (desk === "crypto") return CRYPTO_LEADER;
  const v = (await settingValues(db, ["stocks_benchmark"])).stocks_benchmark;
  return typeof v === "string" ? v : STOCKS_LEADER_DEFAULT;
}

interface RunRow {
  id: number;
  kind: string;
  started_at: string;
  status: string;
  duration_ms: number;
  detail: string | null;
  error: string | null;
}

/**
 * Останній запуск заданого виду (і режиму, якщо він заданий). Сортування за id, як і в індексах
 * `runs_kind_id` / `runs_desk_kind_id`, тож з бази береться рівно один рядок.
 */
function latestRun(db: D1Database, kind: string, desk: Desk | null): Promise<RunRow | null> {
  const where = desk ? "kind = ? AND desk = ?" : "kind = ?";
  const sql = `SELECT id, kind, started_at, status, duration_ms, detail, error FROM runs WHERE ${where} ORDER BY id DESC LIMIT 1`;
  const stmt = desk ? db.prepare(sql).bind(kind, desk) : db.prepare(sql).bind(kind);
  return stmt.first<RunRow>();
}

/** Пульс системи для сторінки бота «AI Analyst»: останній скан, фон ринку, витрати за місяць. */
app.get("/api/status", async (c) => {
  const db = c.env.DB;
  const desk = deskOf(c);
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const [scanRun, probeRun, spent, budget, cycle, ctx, search, opts] = await Promise.all([
    // Два окремі пошуки замість одного з OR: OR змушував SQLite зібрати всі рядки обох видів і відсортувати їх
    // (на добу це були сотні тисяч прочитаних рядків), а так кожен запит бере по індексу рівно один рядок.
    latestRun(db, "scan", desk),
    latestRun(db, "probe", null),
    db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM llm_calls WHERE ts >= ?").bind(monthStart).first<{ usd: number }>(),
    db.prepare("SELECT value FROM settings WHERE key = 'llm_budget_usd'").first<{ value: string }>(),
    db.prepare("SELECT started_at, detail FROM runs WHERE kind = 'pipeline' ORDER BY id DESC LIMIT 1").first<{ started_at: string; detail: string }>(),
    // Фон ринку крипто (страх і жадібність, домінація BTC): його раз на 6 годин оновлює крок `context`.
    desk === "crypto" ? latestRun(db, "context", null) : Promise.resolve(null),
    // Останній пошук сетапів: шукаємо лише на свіжій свічці 4h, тож беремо останній запуск, де пошук справді був.
    db
      .prepare("SELECT started_at, detail FROM runs WHERE kind = 'signals' AND desk = ? AND json_extract(detail, '$.detection') = 1 ORDER BY id DESC LIMIT 1")
      .bind(desk)
      .first<{ started_at: string; detail: string }>(),
    // Плюс вимикачі родини асистента: список ботів бере їхній стан саме звідси, бо `/api/bots` їх не знає,
    // а в режимі акцій його взагалі не питають.
    settingValues(db, ["stocks_enabled", "stocks_benchmark", ...AI_BOT_IDS.map((id) => aiKeys(id).enabled)]),
  ]);
  // Новіший зі сканування й проби — як робив попередній запит з OR і ORDER BY id DESC.
  const last = [scanRun, probeRun].filter((r): r is RunRow => r !== null).sort((a, b) => b.id - a.id)[0] ?? null;
  const leader = desk === "crypto" ? CRYPTO_LEADER : typeof opts.stocks_benchmark === "string" ? opts.stocks_benchmark : STOCKS_LEADER_DEFAULT;
  // Запас до ліміту безкоштовного плану: найбільша кількість зовнішніх запитів за один крок циклу.
  const steps = cycle ? ((JSON.parse(cycle.detail) as { steps?: { requests: number; error?: string }[] }).steps ?? []) : [];
  const price = await db
    .prepare(
      "SELECT json_extract(s.features, '$.price') AS price, r.started_at AS at FROM snapshots s JOIN runs r ON r.id = s.run_id WHERE s.symbol = ? ORDER BY s.id DESC LIMIT 1",
    )
    .bind(leader)
    .first<{ price: number; at: string }>();
  return c.json({
    desk,
    enabled: desk === "crypto" || opts.stocks_enabled !== "off",
    ai: Object.fromEntries(AI_BOT_IDS.map((id) => [id, opts[aiKeys(id).enabled] !== "off"])) as Record<AiBotId, boolean>,
    leader: { symbol: leader, price: price?.price ?? null, at: price?.at ?? null },
    lastRun: last ? { kind: last.kind, started_at: last.started_at, status: last.status, duration_ms: last.duration_ms, error: last.error, detail: last.detail ? JSON.parse(last.detail) : null } : null,
    context: ctx?.detail ? { ...(JSON.parse(ctx.detail) as object), at: ctx.started_at } : null,
    spend: { monthUsd: spent?.usd ?? 0, budgetUsd: budget ? Number(JSON.parse(budget.value)) : null },
    cycle: cycle
      ? { at: cycle.started_at, steps: steps.length, maxRequests: Math.max(0, ...steps.map((x) => x.requests)), failed: steps.filter((x) => x.error).length }
      : null,
    search: search ? searchCard(search.started_at, search.detail) : null,
  });
});

/** Підсумок пошуку сетапів для пульсу: де зупинились кандидати й що сказав рушій про помилки. */
function searchCard(at: string, detail: string) {
  const d = JSON.parse(detail) as { detected?: number; filtered?: Record<string, number>; reviewed?: number; published?: number; rejected?: number; notes?: string[] };
  return {
    at,
    detected: d.detected ?? 0,
    filtered: d.filtered ?? {},
    reviewed: d.reviewed ?? 0,
    published: d.published ?? 0,
    rejected: d.rejected ?? 0,
    notes: (d.notes ?? []).slice(0, 5),
  };
}

const SIGNAL_COLUMNS =
  "id, desk, created_at, symbol, side, setup, entry_low, entry_high, stop, tp1, tp2, rr, p_analyst, p_skeptic, status, expires_at, result_r, fee_r, resolved_at, shadow_status, shadow_r, hit, shadow_hit";

/** Сигнали: open (позиція відкрита), closed (із результатом), rejected (відхилені моделлю). */
app.get("/api/signals", async (c) => {
  const where: Record<string, string> = {
    open: "status IN ('pending', 'active')",
    closed: "status IN ('exited', 'stopped', 'tp1', 'tp2', 'expired')",
    rejected: "status = 'rejected'",
  };
  const scope = c.req.query("scope") ?? "open";
  if (!where[scope]) return c.json({ error: "scope must be open, closed or rejected" }, 400);
  const rows = await c.env.DB.prepare(
    `SELECT ${SIGNAL_COLUMNS}, (SELECT action FROM journal WHERE signal_id = signals.id ORDER BY id DESC LIMIT 1) AS action
     FROM signals WHERE desk = ? AND ${where[scope]} ORDER BY created_at DESC LIMIT 50`,
  )
    .bind(deskOf(c))
    .all();
  return c.json({ signals: rows.results });
});

/** Сигнал повністю: аргументи аналітика і скептика, події, журнал, дані для калькулятора позиції. */
app.get("/api/signals/:id{[0-9]+}", async (c) => {
  const id = Number(c.req.param("id"));
  const db = c.env.DB;
  const row = await db.prepare(`SELECT ${SIGNAL_COLUMNS}, reasoning, playbook_version FROM signals WHERE id = ?`).bind(id).first<Record<string, unknown> & { reasoning: string | null }>();
  if (!row) return c.json({ error: "not found" }, 404);
  const [events, journal, settings] = await Promise.all([
    db.prepare("SELECT ts, type, price FROM signal_events WHERE signal_id = ? AND type NOT IN ('push', 'push_position') ORDER BY id").bind(id).all(),
    db.prepare("SELECT id, ts, action, note, entry, exit, size FROM journal WHERE signal_id = ? ORDER BY id DESC").bind(id).all(),
    db.prepare("SELECT key, value FROM settings WHERE key IN ('deposit_usd', 'risk_per_trade_pct')").all<{ key: string; value: string }>(),
  ]);
  const setting = (key: string) => {
    const v = settings.results.find((r) => r.key === key)?.value;
    return v === undefined ? null : (JSON.parse(v) as number | null);
  };
  // «Кожне число пояснює себе»: як часто збувались сигнали з такою самою оцінкою.
  const history = await db
    .prepare("SELECT p_analyst, p_skeptic, status, hit, shadow_hit FROM signals WHERE id != ? AND desk = ? AND (p_analyst IS NOT NULL OR p_skeptic IS NOT NULL)")
    .bind(id, row.desk)
    .all<{ p_analyst: number | null; p_skeptic: number | null; status: string; hit: number | null; shadow_hit: number | null }>();
  const similar = (key: "p_analyst" | "p_skeptic") => {
    const p = row[key] as number | null;
    if (p === null) return null;
    const from = Math.min(Math.floor(p * 10), 9) / 10;
    const pts = history.results.flatMap((h) => {
      const o = hit(h);
      const q = h[key];
      return o === null || q === null || q < from || q >= from + 0.1 ? [] : [{ p: q, hit: o }];
    });
    const c = calibration(pts);
    return { from, to: from + 0.1, n: c.n, hits: pts.filter((x) => x.hit).length };
  };
  return c.json({
    ...row,
    similar: { analyst: similar("p_analyst"), skeptic: similar("p_skeptic") },
    reasoning: row.reasoning ? JSON.parse(row.reasoning) : null,
    events: events.results,
    journal: journal.results,
    risk: { depositUsd: setting("deposit_usd"), riskPct: setting("risk_per_trade_pct") ?? 0.5 },
  });
});

/** Журнал: «взяв» або «пропустив», за бажанням нотатка і фактичні ціни. */
app.post("/api/signals/:id{[0-9]+}/journal", async (c) => {
  const id = Number(c.req.param("id"));
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
  if (body.action !== "taken" && body.action !== "skipped") return c.json({ error: "action must be taken or skipped" }, 400);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
  if (!(await c.env.DB.prepare("SELECT 1 AS x FROM signals WHERE id = ?").bind(id).first())) return c.json({ error: "not found" }, 404);
  await c.env.DB.prepare("INSERT INTO journal (ts, signal_id, action, note, entry, exit, size) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(new Date().toISOString(), id, body.action, typeof body.note === "string" ? body.note.slice(0, 1000) : null, num(body.entry), num(body.exit), num(body.size))
    .run();
  return c.json({ ok: true });
});

/** Статистика: period=all | 30 | 7 (днів). */
app.get("/api/stats", async (c) => {
  const period = c.req.query("period") ?? "all";
  const days = period === "all" ? null : Number(period);
  if (days !== null && ![7, 30, 90].includes(days)) return c.json({ error: "period must be all, 7, 30 or 90" }, 400);
  const now = Date.now();
  const desk = deskOf(c);
  return c.json(
    await loadStats(c.env.DB, { from: days === null ? null : new Date(now - days * 86_400_000).toISOString(), now, desk, leader: await leaderOf(c.env.DB, desk) }),
  );
});

/**
 * Розділ «Статистика»: крива результату кожного бота за період, в одній шкалі (% капіталу).
 *
 * Чому окремо від `/api/bots`: там кожен бот віддає повний стан (ордери, позиції, остання
 * година), а тут потрібні лише підсумок і денна крива. Усе рахується агрегатом у SQL, тож
 * двадцять графіків коштують приблизно стільки ж рядків D1, скільки список ботів.
 */
app.get("/api/stats/bots", async (c) => {
  const period = c.req.query("period") ?? "30";
  const days = period === "all" ? null : Number(period);
  if (days !== null && ![7, 30, 90].includes(days)) return c.json({ error: "period must be all, 7, 30 or 90" }, 400);
  const db = c.env.DB;
  const desk = deskOf(c);
  // «Увесь час» — від першого дня проєкту; порожній рядок як межа не годиться для порівняння дат доби.
  const sinceIso = days === null ? "2000-01-01T00:00:00.000Z" : new Date(Date.now() - days * 86_400_000).toISOString();
  const [values, fees] = await Promise.all([settingValues(db, curveKeys(liveKeys)), pickFees(db)]);
  const riskPct = typeof values.risk_per_trade_pct === "number" ? values.risk_per_trade_pct : 0.5;
  const curves = await botCurves(db, { desk, sinceIso, riskPct, values, fees });
  // Реальна торгівля: що справді пішло на рахунок. Власного обліку прибутку в шара немає —
  // він лише повторює намір, — тож чесно віддаємо дії, помилки й останній відомий стан рахунку.
  const liveIds = curves.filter((b) => b.live).map((b) => b.id as LiveBotId);
  const live = Object.fromEntries(
    await Promise.all(
      liveIds.map(async (id) => {
        const [acts, cycles] = await Promise.all([
          db
            .prepare("SELECT action, status, COUNT(*) AS n FROM live_orders WHERE bot = ? AND ts >= ? GROUP BY action, status")
            .bind(id, sinceIso)
            .all<{ action: string; status: string; n: number }>(),
          liveCycles(db, id, 1),
        ]);
        const last = cycles[0] ?? null;
        const open = last?.detail.open ?? [];
        const mine = open.filter((o) => (last?.detail.claims ?? []).includes(o.symbol));
        return [
          id,
          {
            sent: acts.results.filter((r) => r.status === "sent").reduce((sum, r) => sum + r.n, 0),
            errors: acts.results.filter((r) => r.status === "error").reduce((sum, r) => sum + r.n, 0),
            skipped: acts.results.filter((r) => r.status === "skipped").reduce((sum, r) => sum + r.n, 0),
            positions: mine.length,
            pnlUsd: Number(mine.reduce((sum, o) => sum + o.pnlUsd, 0).toFixed(2)),
            availableUsd: last?.detail.availableUsd ?? null,
            at: last?.at ?? null,
          },
        ] as const;
      }),
    ),
  );
  return c.json({ riskPct, masterOn: values[LIVE_ENABLED_KEY] === "on", bots: curves, live });
});

/** Свічки для графіка сигналу: бере рушій (зі скану в пам'яті або з біржі). */
app.get("/api/candles/:symbol{[A-Z0-9]{2,20}USDT}", async (c) => {
  const tf = c.req.query("tf") ?? "1h";
  if (tf !== "15m" && tf !== "1h" && tf !== "4h" && tf !== "1d") return c.json({ error: "tf must be 15m, 1h, 4h or 1d" }, 400);
  try {
    const candles = await engineStub(c.env).candles(c.req.param("symbol"), tf, Number(c.req.query("limit") ?? 96), deskOf(c));
    return c.json({ candles });
  } catch (e) {
    return c.json({ error: String(e) }, 502);
  }
});

/** Налаштування: значення, схема для форми й поточна біржа. */
app.get("/api/settings", async (c) => {
  const rows = await c.env.DB.prepare("SELECT key, value FROM settings").all<{ key: string; value: string }>();
  const values = Object.fromEntries(rows.results.map((r) => [r.key, JSON.parse(r.value)]));
  // Контракти Bybit на акції: щоб у формі було видно, які символи справді є. Збій не заважає формі.
  const stockSymbols = await engineStub(c.env)
    .stockSymbols()
    .catch((e) => (console.error("контракти на акції:", e), null));
  return c.json({
    values,
    // Приховані поля (реальна торгівля) у формі не показуються: їх редагує сторінка бота
    // в розділі «Трейдінг». У схемі вони лишаються, бо PUT /api/settings їх перевіряє.
    schema: SETTINGS.filter((s) => !s.hidden).map(({ check: _check, hidden: _hidden, ...spec }) => spec),
    stockSymbols,
  });
});

/** Зміна налаштувань: усе або нічого; помилки по кожному ключу. */
app.put("/api/settings", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "очікується об'єкт ключ: значення" }, 400);
  const { values, errors } = validateSettings(body);
  if (Object.keys(errors).length) return c.json({ error: "некоректні значення", errors }, 400);
  const upsert = c.env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value");
  const entries = Object.entries(values);
  if (entries.length) await c.env.DB.batch(entries.map(([k, v]) => upsert.bind(k, JSON.stringify(v))));
  return c.json({ ok: true, saved: entries.map(([k]) => k) });
});

/** Правила сетапів: активна версія, історія і коли можна ввімкнути наступну. */
app.get("/api/playbook", async (c) => {
  const db = c.env.DB;
  const [versions, minDays] = await Promise.all([
    db.prepare("SELECT version, created_at, active, content FROM playbook_versions ORDER BY version DESC LIMIT 20").all<{ version: number; created_at: string; active: number; content: string }>(),
    db.prepare("SELECT value FROM settings WHERE key = 'playbook_min_days'").first<{ value: string }>(),
  ]);
  const active = versions.results.find((v) => v.active === 1) ?? null;
  const days = minDays ? Number(JSON.parse(minDays.value)) : 14;
  return c.json({
    active: active ? { version: active.version, created_at: active.created_at, rules: JSON.parse(active.content) } : { version: null, created_at: null, rules: PLAYBOOK_DEFAULT },
    versions: versions.results.map(({ content: _content, ...v }) => v),
    nextAllowedAt: active ? new Date(Date.parse(active.created_at) + days * 86_400_000).toISOString() : null,
  });
});

/** Нова версія правил: вмикає людина, не частіше ніж раз на playbook_min_days. */
app.post("/api/playbook", async (c) => {
  const db = c.env.DB;
  const parsed = validatePlaybook((await c.req.json<{ rules?: unknown }>().catch(() => ({}) as { rules?: unknown })).rules);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const [active, minDays] = await Promise.all([
    db.prepare("SELECT version, created_at FROM playbook_versions WHERE active = 1 ORDER BY version DESC LIMIT 1").first<{ version: number; created_at: string }>(),
    db.prepare("SELECT value FROM settings WHERE key = 'playbook_min_days'").first<{ value: string }>(),
  ]);
  const days = minDays ? Number(JSON.parse(minDays.value)) : 14;
  if (active && Date.now() - Date.parse(active.created_at) < days * 86_400_000) {
    return c.json({ error: `нову версію правил можна ввімкнути не раніше ${new Date(Date.parse(active.created_at) + days * 86_400_000).toISOString().slice(0, 10)}` }, 409);
  }
  const [, inserted] = await db.batch<{ version: number }>([
    db.prepare("UPDATE playbook_versions SET active = 0 WHERE active = 1"),
    db.prepare("INSERT INTO playbook_versions (created_at, content, active) VALUES (?, ?, 1) RETURNING version").bind(new Date().toISOString(), JSON.stringify(parsed.rules)),
  ]);
  return c.json({ ok: true, version: inserted!.results[0]!.version });
});

async function loadAi(db: D1Database): Promise<AiConfig> {
  const rows = await db
    .prepare("SELECT key, value FROM settings WHERE key IN (?, ?, ?, ?)")
    .bind(AI_KEYS.agents, AI_KEYS.budgetUsd, AI_KEYS.dataCollection)
    .all<{ key: string; value: string }>();
  return aiFromSettings(Object.fromEntries(rows.results.map((r) => [r.key, JSON.parse(r.value)])));
}

/** Моделі для перевірки форми: каталог OpenRouter через рушій; без мережі null (перевіряється лише формат). */
async function knownModels(env: Env): Promise<{ models: ModelInfo[]; error: string | null }> {
  try {
    return { models: await engineStub(env).models(), error: null };
  } catch (e) {
    return { models: [], error: String(e) };
  }
}

/** Сторінка «Моделі ШІ»: налаштування агентів, каталог моделей, стан ключа і витрати за агентами. */
app.get("/api/ai", async (c) => {
  const db = c.env.DB;
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const [config, catalog, spend, key] = await Promise.all([
    loadAi(db),
    knownModels(c.env),
    db
      .prepare("SELECT pipeline, SUM(cost_usd) AS usd, COUNT(*) AS calls FROM llm_calls WHERE ts >= ? GROUP BY pipeline")
      .bind(monthStart)
      .all<{ pipeline: string; usd: number; calls: number }>(),
    engineStub(c.env)
      .keyInfo()
      .then((info) => ({ configured: info !== null, info, error: null as string | null }))
      .catch((e) => ({ configured: true, info: null, error: String(e) })),
  ]);
  const byAgent: Record<string, { usd: number; calls: number }> = {};
  for (const row of spend.results) {
    const agent = row.pipeline === "test" ? "test" : (PIPELINE_AGENT as Record<string, string>)[row.pipeline] ?? row.pipeline;
    const cur = (byAgent[agent] ??= { usd: 0, calls: 0 });
    cur.usd += row.usd;
    cur.calls += row.calls;
  }
  return c.json({
    config,
    agents: AGENTS,
    models: catalog.models,
    modelsError: catalog.error,
    key,
    spend: { monthUsd: spend.results.reduce((s, r) => s + r.usd, 0), byAgent },
  });
});

/** Збереження налаштувань моделей. Моделі звіряються з каталогом OpenRouter. */
app.put("/api/ai", async (c) => {
  const body = await c.req.json().catch(() => null);
  const { models } = await knownModels(c.env);
  const res = validateAi(body, models.length ? new Set(models.map((m) => m.id)) : null);
  if (!res.ok) return c.json({ error: "некоректні значення", errors: res.errors }, 400);
  const upsert = c.env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value");
  await c.env.DB.batch([
    upsert.bind(AI_KEYS.agents, JSON.stringify(res.config.agents)),
    upsert.bind(AI_KEYS.budgetUsd, JSON.stringify(res.config.budgetUsd)),
    upsert.bind(AI_KEYS.dataCollection, JSON.stringify(res.config.dataCollection)),
  ]);
  return c.json({ ok: true });
});

/** Пробний виклик агента. Можна передати незбережені налаштування з форми. Витрата пишеться в llm_calls. */
app.post("/api/ai/test", async (c) => {
  const body = await c.req.json<{ agent?: string; config?: unknown }>().catch(() => ({}) as { agent?: string; config?: unknown });
  const agent = AGENTS.find((a) => a.id === body.agent);
  if (!agent) return c.json({ error: "невідомий агент" }, 400);
  let override: AgentConfig | undefined;
  if (body.config) {
    const { models } = await knownModels(c.env);
    const res = validateAi({ ...DEFAULT_AI, agents: { ...DEFAULT_AI.agents, [agent.id]: body.config } }, models.length ? new Set(models.map((m) => m.id)) : null);
    if (!res.ok) return c.json({ ok: false, error: Object.values(res.errors).join("; ") }, 400);
    override = res.config.agents[agent.id];
  }
  return c.json(await engineStub(c.env).testAgent(agent.id, override));
});

interface PickRow {
  id: number;
  created_at: string;
  symbol: string;
  side: "long" | "short";
  entry_kind: "market" | "pullback";
  price: number;
  entry: number;
  stop: number;
  target: number;
  score: number;
  verdict: "pick" | "pass" | "none";
  probability: number | null;
  model: string | null;
  horizon_hours: number;
  is_repeat: number;
  body: string;
  status: "open" | "target" | "stop" | "expired" | "unfilled";
  result_r: number | null;
  filled_at: string | null;
  resolved_at: string | null;
}

/** Ідеї без повторів за період, кожна з кількістю повторів поспіль. */
const PICK_LIST = `
  SELECT p.id, p.created_at, p.symbol, p.side, p.entry_kind, p.entry, p.stop, p.target, p.score, p.verdict, p.probability,
         p.status, p.result_r, p.resolved_at, p.hit, p.rules_version, p.pick_style, p.min_rsi_1h, p.bot,
         (SELECT COUNT(*) FROM picks r WHERE r.is_repeat = 1 AND r.id > p.id
            AND r.id < COALESCE((SELECT MIN(n.id) FROM picks n WHERE n.is_repeat = 0 AND n.id > p.id), 9e18)) AS repeats
  FROM picks p WHERE p.desk = ? AND p.bot = ? AND p.is_repeat = 0 AND p.created_at >= ? ORDER BY p.id DESC LIMIT ?`;

/** Бот родини з ?bot=; без параметра — AI Analyst, як було до появи родини. */
const aiBotOf = (c: { req: { query: (k: string) => string | undefined } }): AiBotId | null => {
  const v = c.req.query("bot") ?? "ai";
  return isAiBot(v) ? v : null;
};

async function pickFees(db: D1Database): Promise<Fees> {
  const rows = await db.prepare("SELECT key, value FROM settings WHERE key IN ('fee_maker_pct', 'fee_taker_pct')").all<{ key: string; value: string }>();
  const get = (key: string, fallback: number) => {
    const v = Number(JSON.parse(rows.results.find((r) => r.key === key)?.value ?? "null"));
    return Number.isFinite(v) && v >= 0 ? v : fallback;
  };
  return { makerPct: get("fee_maker_pct", 0.02), takerPct: get("fee_taker_pct", 0.05) };
}

/** Ідея скану для сторінки бота «AI Analyst»: остання ідея повністю, попередні коротко й підсумок за 30 днів. */
app.get("/api/pick", async (c) => {
  const db = c.env.DB;
  const desk = deskOf(c);
  const bot = aiBotOf(c);
  if (!bot) return c.json({ error: `bot must be one of ${AI_BOT_IDS.join(", ")}` }, 400);
  const since = new Date(Date.now() - 30 * 24 * 3_600_000).toISOString();
  const info = aiBotInfo(bot);
  const [latest, list, fees, values] = await Promise.all([
    db.prepare("SELECT * FROM picks WHERE desk = ? AND bot = ? ORDER BY id DESC LIMIT 1").bind(desk, bot).first<PickRow>(),
    db.prepare(PICK_LIST).bind(desk, bot, since, 1000).all<PickRecord>(),
    pickFees(db),
    settingValues(c.env.DB, Object.values(aiKeys(bot))),
  ]);
  const summary = summarize(list.results, fees, { anchor: info.baseRate });
  return c.json({
    bot: info,
    enabled: aiEnabled(bot, values),
    config: aiConfig(bot, values),
    backtest: AI_BACKTEST[bot],
    latest: latest ? { ...latest, body: JSON.parse(latest.body) } : null,
    recent: list.results.slice(0, 12),
    stats: { ai: summary.byVerdict.pick, all: summary.all },
  });
});

/**
 * Історія й облік ідей скану: кожна ідея з результатом (після комісій) і підсумки.
 * period=all | 7 | 30 | 90 (днів), verdict=all | pick | pass | none. Повтори в окремі ідеї не йдуть.
 * summary=1 віддає лише підсумок без списку ідей: картці асистента потрібні самі числа.
 */
app.get("/api/picks", async (c) => {
  const period = c.req.query("period") ?? "all";
  const days = period === "all" ? null : Number(period);
  if (days !== null && ![7, 30, 90].includes(days)) return c.json({ error: "period must be all, 7, 30 or 90" }, 400);
  const db = c.env.DB;
  const since = days === null ? "" : new Date(Date.now() - days * 86_400_000).toISOString();
  const verdict = c.req.query("verdict") ?? "all";
  if (!["all", "pick", "pass", "none"].includes(verdict)) return c.json({ error: "verdict must be all, pick, pass or none" }, 400);
  const bot = aiBotOf(c);
  if (!bot) return c.json({ error: `bot must be one of ${AI_BOT_IDS.join(", ")}` }, 400);
  const [list, fees] = await Promise.all([db.prepare(PICK_LIST).bind(deskOf(c), bot, since, 2000).all<PickRecord>(), pickFees(db)]);
  const rows = verdict === "all" ? list.results : list.results.filter((r) => r.verdict === verdict);
  const brief = c.req.query("summary") === "1";
  return c.json({
    from: since || null,
    fees,
    bot,
    summary: summarize(rows, fees, { anchor: aiBotInfo(bot).baseRate }),
    picks: brief ? [] : rows.map((r) => ({ ...r, outcome: outcome(r), net_r: netR(r, fees) })),
  });
});

/** Одна ідея з поясненням ШІ й ознаками балу. */
app.get("/api/picks/:id{[0-9]+}", async (c) => {
  const row = await c.env.DB.prepare("SELECT * FROM picks WHERE id = ?").bind(Number(c.req.param("id"))).first<PickRow>();
  if (!row) return c.json({ error: "not found" }, 404);
  return c.json({ ...row, body: JSON.parse(row.body) });
});

// ── Боти ───────────────────────────────────────────────────────────────────

/** Ордери бота за період, від нових. Зняті без виконання ордери зберігаються лише retention_days. */
const BOT_ORDERS = `
  SELECT id, created_at, symbol, side, bias, near, rank, price, entry, stop, target, trail_stop, status, filled_at, resolved_at, exit_price, result_r, fee_r
  FROM bot_orders WHERE bot = ? AND created_at >= ? ORDER BY id DESC LIMIT ?`;

/** Останні години бота з журналу запусків. */
async function botCycles<D = TubeCycleDetail & Partial<ChannelCycleDetail>>(
  db: D1Database,
  id: BotId,
  limit: number,
): Promise<{ at: string; status: string; error: string | null; detail: D }[]> {
  const rows = await db
    .prepare("SELECT started_at, status, error, detail FROM runs WHERE kind = 'bot' AND json_extract(detail, '$.bot') = ? ORDER BY id DESC LIMIT ?")
    .bind(id, limit)
    .all<{ started_at: string; status: string; error: string | null; detail: string }>();
  return rows.results.map((r) => ({ at: r.started_at, status: r.status, error: r.error, detail: JSON.parse(r.detail) as D }));
}

interface CarryRow {
  id: number;
  opened_at: string;
  symbol: string;
  share: number;
  entry_apr: number;
  entry_price: number | null;
  status: "open" | "closed";
  closed_at: string | null;
  exit_apr: number | null;
  exit_price: number | null;
  funding: number;
  payments: number;
  last_funding_at: string | null;
  fee: number;
  reason: string | null;
}

/** Підсумок Funding Carry за дні з carry_days, % капіталу бота. since — YYYY-MM-DD або "" для всього часу. */
async function carryPeriod(db: D1Database, since: string): Promise<{ days: number; fundingPct: number; feePct: number; netPct: number; aprPct: number | null; busyDays: number }> {
  const r = await db
    .prepare("SELECT COUNT(*) AS days, COALESCE(SUM(funding_pct), 0) AS funding, COALESCE(SUM(fee_pct), 0) AS fee, COALESCE(SUM(positions > 0), 0) AS busy, MIN(day) AS first FROM carry_days WHERE day >= ?")
    .bind(since)
    .first<{ days: number; funding: number; fee: number; busy: number; first: string | null }>();
  const days = r?.days ?? 0;
  const net = (r?.funding ?? 0) - (r?.fee ?? 0);
  const r4 = (v: number) => Number(v.toFixed(4));
  return { days, fundingPct: r4(r?.funding ?? 0), feePct: r4(r?.fee ?? 0), netPct: r4(net), aprPct: days >= 7 ? Number(((net / days) * 365).toFixed(2)) : null, busyDays: r?.busy ?? 0 };
}

/** Сторінка Funding Carry: налаштування, остання доба, відкриті й закриті позиції, підсумки за період. */
async function carryPage(db: D1Database, days: number | null) {
  const since = days === null ? "" : new Date(Date.now() - days * 86_400_000).toISOString();
  const keys = [...Object.values(CARRY_KEYS), botEnabledKey("carry"), "fee_taker_pct"];
  const [values, cycles, period, rows] = await Promise.all([
    settingValues(db, keys),
    botCycles(db, "carry", 30),
    carryPeriod(db, since.slice(0, 10)),
    db.prepare("SELECT * FROM carry_positions WHERE status = 'open' OR closed_at >= ? ORDER BY id DESC LIMIT 500").bind(since).all<CarryRow>(),
  ]);
  const withNet = rows.results.map((r) => ({ ...r, net_pct: Number(carryNetPct(r).toFixed(4)) }));
  const closed = withNet.filter((r) => r.status === "closed");
  return {
    bot: BOTS.find((b) => b.id === "carry"),
    enabled: values[botEnabledKey("carry")] !== "off",
    config: carryConfig(values),
    takerPct: typeof values.fee_taker_pct === "number" ? values.fee_taker_pct : 0.05,
    from: since || null,
    last: cycles[0] ?? null,
    cycles: cycles.map((x) => ({ at: x.at, status: x.status, error: x.error, detail: x.detail })),
    period,
    open: withNet.filter((r) => r.status === "open"),
    closed,
    closedSummary: {
      count: closed.length,
      wins: closed.filter((r) => r.net_pct > 0).length,
      netPct: Number(closed.reduce((sum, r) => sum + r.net_pct, 0).toFixed(4)),
    },
  };
}

interface TrendRow {
  id: number;
  symbol: string;
  side: "long" | "short";
  opened_at: string;
  closed_at: string | null;
  status: "open" | "closed";
  entry_price: number;
  entry_weight: number;
  units: number;
  last_price: number;
  exit_price: number | null;
  pnl: number;
  fee: number;
  funding: number;
  resizes: number;
  reason: string | null;
}

/** Підсумок Trend Basket за дні з trend_days, % капіталу бота. */
async function trendPeriod(db: D1Database, since: string) {
  const r = await db
    .prepare(
      "SELECT COUNT(*) AS days, COALESCE(SUM(pnl_pct), 0) AS pnl, COALESCE(SUM(fee_pct), 0) AS fee, COALESCE(SUM(funding_pct), 0) AS funding, COALESCE(AVG(exposure), 0) AS exposure FROM trend_days WHERE day >= ?",
    )
    .bind(since)
    .first<{ days: number; pnl: number; fee: number; funding: number; exposure: number }>();
  const days = r?.days ?? 0;
  const net = (r?.pnl ?? 0) - (r?.fee ?? 0) + (r?.funding ?? 0);
  const r4 = (v: number) => Number(v.toFixed(4));
  return { days, pnlPct: r4(r?.pnl ?? 0), feePct: r4(r?.fee ?? 0), fundingPct: r4(r?.funding ?? 0), netPct: r4(net), aprPct: days >= 7 ? Number(((net / days) * 365).toFixed(2)) : null, exposure: r4(r?.exposure ?? 0) };
}

/** Денна крива Trend Basket: накопичений результат, % капіталу. */
async function trendCurve(db: D1Database, since: string) {
  const rows = await db.prepare("SELECT day, pnl_pct + funding_pct - fee_pct AS net, exposure FROM trend_days WHERE day >= ? ORDER BY day").bind(since).all<{ day: string; net: number; exposure: number }>();
  let sum = 0;
  return rows.results.map((r) => ({ day: r.day, net: Number((sum += r.net).toFixed(4)), exposure: r.exposure }));
}

/** Сторінка Trend Basket: налаштування, остання доба, позиції, епізоди, підсумки й крива за період. */
async function trendPage(db: D1Database, days: number | null) {
  const since = days === null ? "" : new Date(Date.now() - days * 86_400_000).toISOString();
  const keys = [...Object.values(TREND_KEYS), botEnabledKey("trend"), "fee_taker_pct"];
  const [values, cycles, period, curve, rows] = await Promise.all([
    settingValues(db, keys),
    botCycles(db, "trend", 30),
    trendPeriod(db, since.slice(0, 10)),
    trendCurve(db, since.slice(0, 10)),
    db.prepare("SELECT * FROM trend_holdings WHERE status = 'open' OR closed_at >= ? ORDER BY id DESC LIMIT 500").bind(since).all<TrendRow>(),
  ]);
  const withNet = rows.results.map((r) => ({ ...r, weight: r.units * r.last_price, net_pct: Number(((r.pnl - r.fee + r.funding) * 100).toFixed(4)) }));
  const closed = withNet.filter((r) => r.status === "closed");
  return {
    bot: BOTS.find((b) => b.id === "trend"),
    enabled: values[botEnabledKey("trend")] !== "off",
    config: trendConfig(values),
    takerPct: typeof values.fee_taker_pct === "number" ? values.fee_taker_pct : 0.05,
    from: since || null,
    last: cycles[0] ?? null,
    cycles: cycles.map((x) => ({ at: x.at, status: x.status, error: x.error, detail: x.detail })),
    period,
    curve,
    open: withNet.filter((r) => r.status === "open"),
    closed,
    closedSummary: { count: closed.length, wins: closed.filter((r) => r.net_pct > 0).length, netPct: Number(closed.reduce((sum, r) => sum + r.net_pct, 0).toFixed(4)) },
  };
}

interface CounterPositionRow {
  id: number;
  opened_at: string;
  symbol: string;
  side: "long" | "short";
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
  reason: string | null;
  pnl_pct: number;
  fee_pct: number;
  slip_pct: number;
  funding_pct: number;
  funding_events: number;
  body: string;
}

interface CounterOrderRow {
  id: number;
  created_at: string;
  symbol: string;
  side: "long" | "short";
  kind: "entry" | "add";
  position_id: number | null;
  rank: number;
  price: number;
  atr: number;
  entry: number;
  target: number;
  stop: number | null;
  basis: "profile" | "level" | "trend";
  offset_atr: number;
  expires_at: string | null;
  status: "pending" | "cancelled" | "filled";
  resolved_at: string | null;
  body: string;
}

/** Результат позиції Counter Trend у % капіталу бота: рух ціни мінус комісії й проковзування плюс фандинг. */
const counterNetPct = (p: Pick<CounterPositionRow, "pnl_pct" | "fee_pct" | "slip_pct" | "funding_pct">) =>
  Number((p.pnl_pct - p.fee_pct - (p.slip_pct ?? 0) + p.funding_pct).toFixed(4));

/** Підсумок Counter Trend за дні з ctr_days, % капіталу бота. */
async function counterPeriod(db: D1Database, bot: CounterBotId, since: string) {
  const r = await db
    .prepare(
      "SELECT COUNT(*) AS days, COALESCE(SUM(pnl_pct), 0) AS pnl, COALESCE(SUM(fee_pct), 0) AS fee, COALESCE(SUM(slip_pct), 0) AS slip, COALESCE(SUM(funding_pct), 0) AS funding, COALESCE(SUM(trades), 0) AS trades, COALESCE(SUM(open > 0), 0) AS busy FROM ctr_days WHERE bot = ? AND day >= ?",
    )
    .bind(bot, since)
    .first<{ days: number; pnl: number; fee: number; slip: number; funding: number; trades: number; busy: number }>();
  const days = r?.days ?? 0;
  const net = (r?.pnl ?? 0) - (r?.fee ?? 0) - (r?.slip ?? 0) + (r?.funding ?? 0);
  const r4 = (v: number) => Number(v.toFixed(4));
  return {
    days,
    pnlPct: r4(r?.pnl ?? 0),
    feePct: r4(r?.fee ?? 0),
    slipPct: r4(r?.slip ?? 0),
    fundingPct: r4(r?.funding ?? 0),
    netPct: r4(net),
    aprPct: days >= 7 ? Number(((net / days) * 365).toFixed(2)) : null,
    trades: r?.trades ?? 0,
    busyDays: r?.busy ?? 0,
  };
}

/** Денна крива контртрендового бота: накопичений результат, % капіталу. */
async function counterCurve(db: D1Database, bot: CounterBotId, since: string) {
  const rows = await db
    .prepare("SELECT day, pnl_pct + funding_pct - fee_pct - slip_pct AS net FROM ctr_days WHERE bot = ? AND day >= ? ORDER BY day")
    .bind(bot, since)
    .all<{ day: string; net: number }>();
  let sum = 0;
  return rows.results.map((r) => ({ day: r.day, net: Number((sum += r.net).toFixed(4)) }));
}

/** Сторінка контртрендового бота: налаштування, остання година, лімітки, позиції й підсумки за період. */
async function counterPage(db: D1Database, bot: CounterBotId, days: number | null) {
  const since = days === null ? "" : new Date(Date.now() - days * 86_400_000).toISOString();
  const keys = [...Object.values(bot === "ctr" ? COUNTER_KEYS : DUAL_KEYS[bot]), botEnabledKey(bot), "fee_maker_pct", "fee_taker_pct", "deposit_usd"];
  const [values, cycles, period, curve, positions, orders] = await Promise.all([
    settingValues(db, keys),
    botCycles<CounterCycleDetail>(db, bot, 24),
    counterPeriod(db, bot, since.slice(0, 10)),
    counterCurve(db, bot, since.slice(0, 10)),
    db.prepare("SELECT * FROM ctr_positions WHERE bot = ? AND (status = 'open' OR closed_at >= ?) ORDER BY id DESC LIMIT 300").bind(bot, since).all<CounterPositionRow>(),
    db.prepare("SELECT * FROM ctr_orders WHERE bot = ? AND (status = 'pending' OR created_at >= ?) ORDER BY id DESC LIMIT 400").bind(bot, since).all<CounterOrderRow>(),
  ]);
  const withNet = positions.results.map((r) => ({ ...r, body: JSON.parse(r.body) as unknown, net_pct: counterNetPct(r) }));
  const open = withNet.filter((r) => r.status === "open");
  const closed = withNet.filter((r) => r.status === "closed");
  const last = cycles[0] ?? null;
  return {
    bot: BOTS.find((b) => b.id === bot),
    enabled: values[botEnabledKey(bot)] !== "off",
    config: counterCfg(bot, values),
    fees: { makerPct: typeof values.fee_maker_pct === "number" ? values.fee_maker_pct : 0.02, takerPct: typeof values.fee_taker_pct === "number" ? values.fee_taker_pct : 0.05 },
    depositUsd: typeof values.deposit_usd === "number" ? values.deposit_usd : null,
    from: since || null,
    last,
    cycles: cycles.map((x) => ({ at: x.at, status: x.status, error: x.error, detail: x.detail })),
    period,
    curve,
    open,
    closed,
    closedSummary: {
      count: closed.length,
      wins: closed.filter((r) => r.net_pct > 0).length,
      netPct: Number(closed.reduce((sum, r) => sum + r.net_pct, 0).toFixed(4)),
      byReason: ["target", "stop", "timeout", "liquidation"].map((reason) => ({
        reason,
        count: closed.filter((r) => r.reason === reason).length,
        netPct: Number(closed.filter((r) => r.reason === reason).reduce((sum, r) => sum + r.net_pct, 0).toFixed(4)),
      })),
    },
    pending: orders.results.filter((r) => r.status === "pending").map((r) => ({ ...r, body: JSON.parse(r.body) as unknown })),
    orders: orders.results.map(({ body: _b, ...r }) => r),
  };
}

// ── Event Driven ─────────────────────────────────────────────────────────────

interface EventPositionRecord {
  id: number;
  event_id: number;
  opened_at: string;
  symbol: string;
  side: "long" | "short";
  entry: number;
  stop: number;
  target: number;
  atr_1h: number;
  max_hold_hours: number;
  status: "open" | "target" | "stop" | "timeout";
  closed_at: string | null;
  exit_price: number | null;
  result_r: number | null;
  fee_r: number | null;
  body: string;
}

interface EventRecord {
  id: number;
  seen_at: string;
  event_at: string;
  kind: "announce" | "news";
  source: string;
  announce_type: string | null;
  news_id: number | null;
  symbol: string;
  url: string;
  side: "long" | "short" | null;
  age_min: number | null;
  move_pct: number | null;
  move_sigma: number | null;
  vol_mult: number | null;
  decision: string;
  ai_verdict: string | null;
  ai_probability: number | null;
  ai_reason: string | null;
  ai_note: string | null;
  position_id: number | null;
}

/** Результат угоди бота подій після комісій, R. */
const eventNetR = (r: Pick<EventPositionRecord, "result_r" | "fee_r">) =>
  r.result_r === null ? null : Number((r.result_r - (r.fee_r ?? 0)).toFixed(3));

/** Підсумок за період: R після комісій і скільки подій дійшло до угоди. */
async function eventPeriod(db: D1Database, since: string) {
  const r = await db
    .prepare(
      "SELECT COUNT(*) AS days, COALESCE(SUM(result_r), 0) AS result, COALESCE(SUM(fee_r), 0) AS fee, COALESCE(SUM(trades), 0) AS trades, COALESCE(SUM(events), 0) AS events, COALESCE(SUM(traded), 0) AS traded FROM evt_days WHERE day >= ?",
    )
    .bind(since)
    .first<{ days: number; result: number; fee: number; trades: number; events: number; traded: number }>();
  const days = r?.days ?? 0;
  const trades = r?.trades ?? 0;
  const net = (r?.result ?? 0) - (r?.fee ?? 0);
  const r3 = (v: number) => Number(v.toFixed(3));
  return {
    days,
    resultR: r3(r?.result ?? 0),
    feeR: r3(r?.fee ?? 0),
    netR: r3(net),
    avgR: trades ? r3(net / trades) : null,
    trades,
    events: r?.events ?? 0,
    traded: r?.traded ?? 0,
    perDay: days ? Number((trades / days).toFixed(2)) : null,
  };
}

/** Крива накопиченого R по днях. */
async function eventCurve(db: D1Database, since: string) {
  const rows = await db.prepare("SELECT day, result_r - fee_r AS net FROM evt_days WHERE day >= ? ORDER BY day").bind(since).all<{ day: string; net: number }>();
  let sum = 0;
  return rows.results.map((r) => ({ day: r.day, net: Number((sum += r.net).toFixed(3)) }));
}

/**
 * Сторінка Event Driven: налаштування, останні кроки, події (зокрема відхилені — саме з них видно,
 * чи працюють сита), позиції й підсумки за період.
 */
async function eventPage(db: D1Database, days: number | null) {
  const since = days === null ? "" : new Date(Date.now() - days * 86_400_000).toISOString();
  const keys = [...Object.values(EVENT_KEYS), botEnabledKey("evt"), "evt_fast_pulse", "fee_maker_pct", "fee_taker_pct", "deposit_usd"];
  const [values, cycles, pulse, period, curve, positions, events] = await Promise.all([
    settingValues(db, keys),
    botCycles<EventCycleDetail>(db, "evt", 24),
    // Швидкий шлях пише рядок лише коли щось поставив у чергу або коли джерело відмовило:
    // без цього відмова оголошень Bybit із рушія була б невидимою.
    db
      .prepare("SELECT started_at, status, error, detail FROM runs WHERE kind = 'pulse' ORDER BY id DESC LIMIT 1")
      .first<{ started_at: string; status: string; error: string | null; detail: string }>(),
    eventPeriod(db, since.slice(0, 10)),
    eventCurve(db, since.slice(0, 10)),
    db.prepare("SELECT * FROM evt_positions WHERE status = 'open' OR closed_at >= ? ORDER BY id DESC LIMIT 300").bind(since).all<EventPositionRecord>(),
    db.prepare("SELECT * FROM evt_events WHERE seen_at >= ? ORDER BY id DESC LIMIT 300").bind(since).all<EventRecord>(),
  ]);
  const withNet = positions.results.map((r) => ({ ...r, body: JSON.parse(r.body) as unknown, net_r: eventNetR(r) }));
  const open = withNet.filter((r) => r.status === "open");
  const closed = withNet.filter((r) => r.status !== "open");
  const rs = closed.map((r) => r.net_r ?? 0);
  const byDecision = new Map<string, number>();
  for (const e of events.results) byDecision.set(e.decision, (byDecision.get(e.decision) ?? 0) + 1);
  return {
    bot: BOTS.find((b) => b.id === "evt"),
    enabled: values[botEnabledKey("evt")] !== "off",
    fastPulse: values.evt_fast_pulse !== "off",
    config: eventConfig(values),
    fees: {
      makerPct: typeof values.fee_maker_pct === "number" ? values.fee_maker_pct : 0.02,
      takerPct: typeof values.fee_taker_pct === "number" ? values.fee_taker_pct : 0.05,
    },
    depositUsd: typeof values.deposit_usd === "number" ? values.deposit_usd : null,
    from: since || null,
    last: cycles[0] ?? null,
    pulse: pulse ? { at: pulse.started_at, status: pulse.status, error: pulse.error, detail: JSON.parse(pulse.detail) as Record<string, number> } : null,
    cycles: cycles.map((x) => ({ at: x.at, status: x.status, error: x.error, detail: x.detail })),
    period,
    curve,
    open,
    closed,
    closedSummary: {
      count: closed.length,
      wins: rs.filter((r) => r > 0).length,
      netR: Number(rs.reduce((sum, r) => sum + r, 0).toFixed(3)),
      avgR: rs.length ? Number((rs.reduce((sum, r) => sum + r, 0) / rs.length).toFixed(3)) : null,
      byStatus: (["target", "stop", "timeout"] as const).map((status) => ({
        status,
        count: closed.filter((r) => r.status === status).length,
        netR: Number(closed.filter((r) => r.status === status).reduce((sum, r) => sum + (r.net_r ?? 0), 0).toFixed(3)),
      })),
    },
    events: events.results,
    /** Скільки подій зупинилось на кожному ситі: головна діагностика бота. */
    byDecision: [...byDecision.entries()].map(([decision, count]) => ({ decision, count })).sort((a, b) => b.count - a.count),
  };
}


interface SpikePositionRecord {
  id: number;
  opened_at: string;
  symbol: string;
  side: "long" | "short";
  entry: number;
  stop: number;
  target: number;
  atr_1h: number;
  max_hold_hours: number;
  status: "open" | "target" | "stop" | "timeout";
  closed_at: string | null;
  exit_price: number | null;
  result_r: number | null;
  fee_r: number | null;
  body: string;
}

interface SpikeRecord {
  id: number;
  seen_at: string;
  spike_at: string;
  symbol: string;
  side: "long" | "short" | null;
  age_min: number | null;
  move_pct: number | null;
  move_sigma: number | null;
  vol_mult: number | null;
  turnover_m: number | null;
  decision: string;
  position_id: number | null;
}

/** Результат угоди бота стрибків після комісій, R. */
const spikeNetR = (r: Pick<SpikePositionRecord, "result_r" | "fee_r">) =>
  r.result_r === null ? null : Number((r.result_r - (r.fee_r ?? 0)).toFixed(3));

/** Підсумок за період: R після комісій і скільки стрибків дійшло до угоди. */
async function spikePeriod(db: D1Database, since: string) {
  const r = await db
    .prepare(
      "SELECT COUNT(*) AS days, COALESCE(SUM(result_r), 0) AS result, COALESCE(SUM(fee_r), 0) AS fee, COALESCE(SUM(trades), 0) AS trades, COALESCE(SUM(spikes), 0) AS spikes, COALESCE(SUM(traded), 0) AS traded FROM spk_days WHERE day >= ?",
    )
    .bind(since)
    .first<{ days: number; result: number; fee: number; trades: number; spikes: number; traded: number }>();
  const days = r?.days ?? 0;
  const trades = r?.trades ?? 0;
  const net = (r?.result ?? 0) - (r?.fee ?? 0);
  const r3 = (v: number) => Number(v.toFixed(3));
  return {
    days,
    resultR: r3(r?.result ?? 0),
    feeR: r3(r?.fee ?? 0),
    netR: r3(net),
    avgR: trades ? r3(net / trades) : null,
    trades,
    spikes: r?.spikes ?? 0,
    traded: r?.traded ?? 0,
    perDay: days ? Number((trades / days).toFixed(2)) : null,
  };
}

/** Крива накопиченого R по днях. */
async function spikeCurve(db: D1Database, since: string) {
  const rows = await db.prepare("SELECT day, result_r - fee_r AS net FROM spk_days WHERE day >= ? ORDER BY day").bind(since).all<{ day: string; net: number }>();
  let sum = 0;
  return rows.results.map((r) => ({ day: r.day, net: Number((sum += r.net).toFixed(3)) }));
}

/**
 * Сторінка Volume Spike: налаштування, останні кроки, стрибки (зокрема відхилені — з них видно, чому
 * угод менше, ніж стрибків), позиції й підсумки за період.
 */
async function spikePage(db: D1Database, days: number | null) {
  const since = days === null ? "" : new Date(Date.now() - days * 86_400_000).toISOString();
  const keys = [...Object.values(SPIKE_KEYS), botEnabledKey("spk"), "fee_maker_pct", "fee_taker_pct", "deposit_usd"];
  const [values, cycles, period, curve, positions, spikes] = await Promise.all([
    settingValues(db, keys),
    botCycles<SpikeCycleDetail>(db, "spk", 24),
    spikePeriod(db, since.slice(0, 10)),
    spikeCurve(db, since.slice(0, 10)),
    db.prepare("SELECT * FROM spk_positions WHERE status = 'open' OR closed_at >= ? ORDER BY id DESC LIMIT 300").bind(since).all<SpikePositionRecord>(),
    db.prepare("SELECT * FROM spk_spikes WHERE seen_at >= ? ORDER BY id DESC LIMIT 300").bind(since).all<SpikeRecord>(),
  ]);
  const withNet = positions.results.map((r) => ({ ...r, body: JSON.parse(r.body) as unknown, net_r: spikeNetR(r) }));
  const open = withNet.filter((r) => r.status === "open");
  const closed = withNet.filter((r) => r.status !== "open");
  const rs = closed.map((r) => r.net_r ?? 0);
  const byDecision = new Map<string, number>();
  for (const e of spikes.results) byDecision.set(e.decision, (byDecision.get(e.decision) ?? 0) + 1);
  return {
    bot: BOTS.find((b) => b.id === "spk"),
    enabled: values[botEnabledKey("spk")] !== "off",
    config: spikeConfig(values),
    fees: {
      makerPct: typeof values.fee_maker_pct === "number" ? values.fee_maker_pct : 0.02,
      takerPct: typeof values.fee_taker_pct === "number" ? values.fee_taker_pct : 0.05,
    },
    depositUsd: typeof values.deposit_usd === "number" ? values.deposit_usd : null,
    from: since || null,
    last: cycles[0] ?? null,
    cycles: cycles.map((x) => ({ at: x.at, status: x.status, error: x.error, detail: x.detail })),
    period,
    curve,
    open,
    closed,
    closedSummary: {
      count: closed.length,
      wins: rs.filter((r) => r > 0).length,
      netR: Number(rs.reduce((sum, r) => sum + r, 0).toFixed(3)),
      avgR: rs.length ? Number((rs.reduce((sum, r) => sum + r, 0) / rs.length).toFixed(3)) : null,
      byStatus: (["target", "stop", "timeout"] as const).map((status) => ({
        status,
        count: closed.filter((r) => r.status === status).length,
        netR: Number(closed.filter((r) => r.status === status).reduce((sum, r) => sum + (r.net_r ?? 0), 0).toFixed(3)),
      })),
    },
    spikes: spikes.results,
    /** Скільки стрибків зупинилось на кожному ситі: головна діагностика бота. */
    byDecision: [...byDecision.entries()].map(([decision, count]) => ({ decision, count })).sort((a, b) => b.count - a.count),
  };
}

/** Список ботів: назва, стан і підсумок за 30 днів. */
app.get("/api/bots", async (c) => {
  const db = c.env.DB;
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  // Ризик на угоду потрібен застосунку, щоб звести ботів в R і ботів у % капіталу до одного вимірника для порядку списку.
  const opts = await settingValues(db, [
    ...BOTS.map((b) => botEnabledKey(b.id)),
    "risk_per_trade_pct",
    // Стан реальної торгівлі: картка бота показує його іконкою й веде на сторінку в «Трейдінгу».
    LIVE_ENABLED_KEY,
    ...LIVE_BOT_IDS.flatMap((id) => Object.values(liveKeys(id))),
  ]);
  const liveOf = (id: BotId) => {
    if (!isLiveBot(id)) return null;
    const cfg = liveConfig(id, opts);
    return cfg.status === "off" ? null : { status: cfg.status, exchange: cfg.exchange, leverage: cfg.leverage, master: opts[LIVE_ENABLED_KEY] === "on" };
  };
  const bots = await Promise.all(
    BOTS.map(async (b) => {
      if (b.id === "trend") {
        const [period, open, cycles] = await Promise.all([
          trendPeriod(db, since.slice(0, 10)),
          db.prepare("SELECT symbol, units * last_price AS weight FROM trend_holdings WHERE status = 'open' ORDER BY id").all<{ symbol: string; weight: number }>(),
          botCycles(db, b.id, 1),
        ]);
        const last = cycles[0] ?? null;
        return {
          ...b,
          enabled: opts[botEnabledKey(b.id)] !== "off",
          live: liveOf(b.id),
          trend: { ...period, open: open.results.map((r) => r.symbol), weight: Number(open.results.reduce((sum, r) => sum + Math.abs(r.weight), 0).toFixed(4)) },
          lastCycle: last ? { at: last.at, bias: null, chosen: last.detail.chosen, placed: last.detail.placed, open: last.detail.open, note: last.detail.note } : null,
        };
      }
      if (isCounterBot(b.id)) {
        const [period, open, cycles] = await Promise.all([
          counterPeriod(db, b.id, since.slice(0, 10)),
          db
            .prepare("SELECT symbol, side, entry, share, adds, target, stop, liq, leverage, opened_at FROM ctr_positions WHERE bot = ? AND status = 'open' ORDER BY id DESC LIMIT 1")
            .bind(b.id)
            .first<CounterPositionRow>(),
          botCycles<CounterCycleDetail>(db, b.id, 1),
        ]);
        const last = cycles[0] ?? null;
        const price = last?.detail.position?.price ?? null;
        return {
          ...b,
          enabled: opts[botEnabledKey(b.id)] !== "off",
          live: liveOf(b.id),
          counter: {
            ...period,
            open: open ? { symbol: open.symbol, side: open.side, adds: open.adds, share: open.share, roiPct: price === null ? null : Number(counterRoiPct({ side: open.side, entry: open.entry, leverage: open.leverage }, price).toFixed(2)) } : null,
          },
          lastCycle: last ? { at: last.at, bias: last.detail.bias, chosen: last.detail.chosen, placed: last.detail.placed, open: last.detail.open, note: last.detail.note } : null,
        };
      }
      if (b.id === "evt") {
        const [period, open, cycles] = await Promise.all([
          eventPeriod(db, since.slice(0, 10)),
          db.prepare("SELECT symbol, side FROM evt_positions WHERE status = 'open' ORDER BY id").all<{ symbol: string; side: "long" | "short" }>(),
          botCycles<EventCycleDetail>(db, b.id, 1),
        ]);
        const last = cycles[0] ?? null;
        return {
          ...b,
          enabled: opts[botEnabledKey(b.id)] !== "off",
          live: liveOf(b.id),
          event: { ...period, open: open.results },
          lastCycle: last
            ? { at: last.at, bias: null, chosen: [...new Set(last.detail.events.map((e) => e.symbol))], placed: last.detail.opened, open: last.detail.open, note: last.detail.note }
            : null,
        };
      }
      if (b.id === "spk") {
        const [period, open, cycles] = await Promise.all([
          spikePeriod(db, since.slice(0, 10)),
          db.prepare("SELECT symbol, side FROM spk_positions WHERE status = 'open' ORDER BY id").all<{ symbol: string; side: "long" | "short" }>(),
          botCycles<SpikeCycleDetail>(db, b.id, 1),
        ]);
        const last = cycles[0] ?? null;
        return {
          ...b,
          enabled: opts[botEnabledKey(b.id)] !== "off",
          live: liveOf(b.id),
          spike: { ...period, open: open.results },
          lastCycle: last
            ? { at: last.at, bias: null, chosen: [...new Set(last.detail.spikes.map((e) => e.symbol))], placed: last.detail.opened, open: last.detail.open, note: last.detail.note }
            : null,
        };
      }
      if (b.id === "carry") {
        const [period, open, cycles] = await Promise.all([
          carryPeriod(db, since.slice(0, 10)),
          db.prepare("SELECT symbol FROM carry_positions WHERE status = 'open' ORDER BY id").all<{ symbol: string }>(),
          botCycles(db, b.id, 1),
        ]);
        const last = cycles[0] ?? null;
        return {
          ...b,
          enabled: opts[botEnabledKey(b.id)] !== "off",
          live: liveOf(b.id),
          carry: { ...period, open: open.results.map((r) => r.symbol) },
          lastCycle: last ? { at: last.at, bias: null, chosen: last.detail.chosen, placed: last.detail.placed, open: last.detail.open, note: last.detail.note } : null,
        };
      }
      const [rows, cycles] = await Promise.all([db.prepare(BOT_ORDERS).bind(b.id, since, 20000).all<TubeRecord>(), botCycles(db, b.id, 1)]);
      const last = cycles[0] ?? null;
      return {
        ...b,
        enabled: opts[botEnabledKey(b.id)] !== "off",
        live: liveOf(b.id),
        stats30: tubeGroup(rows.results),
        lastCycle: last ? { at: last.at, bias: last.detail.bias, chosen: last.detail.chosen, placed: last.detail.placed, open: last.detail.open, note: last.detail.note } : null,
      };
    }),
  );
  return c.json({ bots, riskPct: typeof opts.risk_per_trade_pct === "number" ? opts.risk_per_trade_pct : 0.5 });
});

/**
 * Сторінка бота: налаштування, остання година (рейтинг монет, напрямок ринку), робочі ордери й позиції,
 * підсумки й угоди за період. period=all | 7 | 30 | 90 (днів).
 */
app.get("/api/bots/:id", async (c) => {
  const id = c.req.param("id");
  if (!isBotId(id)) return c.json({ error: "not found" }, 404);
  const period = c.req.query("period") ?? "all";
  const days = period === "all" ? null : Number(period);
  if (days !== null && ![7, 30, 90].includes(days)) return c.json({ error: "period must be all, 7, 30 or 90" }, 400);
  const db = c.env.DB;
  if (id === "carry") return c.json(await carryPage(db, days));
  if (isCounterBot(id)) return c.json(await counterPage(db, id, days));
  if (id === "evt") return c.json(await eventPage(db, days));
  if (id === "spk") return c.json(await spikePage(db, days));
  if (id === "trend") return c.json(await trendPage(db, days));
  const since = days === null ? "" : new Date(Date.now() - days * 86_400_000).toISOString();
  const channel = isChannelBot(id);
  const profile = id === "vp";
  const retest = id === "rts";
  const keys = [
    ...Object.values(isChannelBot(id) ? channelKeys(id) : profile ? PROFILE_KEYS : retest ? RETEST_KEYS : botKeys(id as TubeBotId)),
    botEnabledKey(id),
    "risk_per_trade_pct",
    "deposit_usd",
    "fee_maker_pct",
    "fee_taker_pct",
  ];
  const [rows, cycles, values, active] = await Promise.all([
    db.prepare(BOT_ORDERS).bind(id, since, 50000).all<TubeRecord>(),
    // Боти каналу торгують раз на кілька днів: журнал довший, щоб у ньому були денні сигнали.
    botCycles(db, id, channel ? 72 : 24),
    settingValues(db, keys),
    db.prepare("SELECT * FROM bot_orders WHERE bot = ? AND status IN ('pending', 'open') ORDER BY rank, symbol, side").bind(id).all<TubeRecord & { body: string }>(),
  ]);
  const trades = rows.results.filter((r) => r.filled_at !== null);
  return c.json({
    bot: BOTS.find((b) => b.id === id),
    enabled: values[botEnabledKey(id)] !== "off",
    config: isChannelBot(id) ? channelCfg(id, values) : profile ? profileConfig(values) : retest ? retestConfig(values) : tubeConfig(values, id as TubeBotId),
    riskPct: typeof values.risk_per_trade_pct === "number" ? values.risk_per_trade_pct : 0.5,
    depositUsd: typeof values.deposit_usd === "number" ? values.deposit_usd : null,
    from: since || null,
    last: cycles[0] ?? null,
    cycles: cycles.map((x) => ({
      at: x.at, status: x.status, error: x.error, bias: x.detail.bias, chosen: x.detail.chosen, placed: x.detail.placed, resolved: x.detail.resolved, open: x.detail.open, note: x.detail.note,
      ...(channel ? { coins: channelCoins(x.detail), trailed: x.detail.trailed ?? [], errors: x.detail.errors ?? [] } : {}),
    })),
    active: active.results.map((r) => ({ ...r, body: JSON.parse(r.body) })),
    summary: tubeSummarize(rows.results),
    trades: trades.map((r) => ({ ...r, outcome: outcomeOf(r), net_r: tubeNetR(r) })),
  });
});

/** Один ордер бота з ознаками монети в момент постановки. */
app.get("/api/bots/:id/orders/:order{[0-9]+}", async (c) => {
  const row = await c.env.DB.prepare("SELECT * FROM bot_orders WHERE bot = ? AND id = ?")
    .bind(c.req.param("id"), Number(c.req.param("order")))
    .first<TubeRecord & { body: string }>();
  if (!row) return c.json({ error: "not found" }, 404);
  return c.json({ ...row, body: JSON.parse(row.body), outcome: outcomeOf(row), net_r: tubeNetR(row) });
});

// ── Трейдінг: реальна торгівля ──────────────────────────────────────────────

/**
 * Останні цикли реальної торгівлі бота. Пошук по `runs_live_id` — один рядок на один LIMIT.
 *
 * `before` — курсор сторінки: `id` останнього вже показаного рядка. Умова саме по `id`, а не по
 * часу, бо індекс відсортований ним (правило проєкту про запити до `runs`); окремий текст запиту
 * на сторінку без курсора — щоб у плані лишився SEARCH, а не OR, якого планувальник боїться.
 */
async function liveCycles(
  db: D1Database,
  bot: LiveBotId,
  limit: number,
  before = 0,
): Promise<{ id: number; at: string; status: string; error: string | null; detail: Partial<LiveCycleDetail> }[]> {
  const where = "kind = 'live' AND json_extract(detail, '$.bot') = ?" + (before ? " AND id < ?" : "");
  const stmt = db.prepare(`SELECT id, started_at, status, error, detail FROM runs WHERE ${where} ORDER BY id DESC LIMIT ?`);
  const rows = await (before ? stmt.bind(bot, before, limit) : stmt.bind(bot, limit)).all<{
    id: number;
    started_at: string;
    status: string;
    error: string | null;
    detail: string;
  }>();
  return rows.results.map((r) => ({ id: r.id, at: r.started_at, status: r.status, error: r.error, detail: JSON.parse(r.detail) as Partial<LiveCycleDetail> }));
}

/**
 * Скільки рядків журналу віддає сторінка бота, і скільки — сторінка повного списку.
 *
 * Сторінці бота потрібен хвіст, а не історія: за ним дивляться, чи йде зараз на біржу те, що
 * задумано. Усе інше — за кнопкою, сторінками, бо журнал росте на ~48 циклів на добу на кожного
 * бота, і тягнути його цілком у застосунок означало б платити рядками D1 за те, чого ніхто не
 * гортає.
 */
const LIVE_TAIL = 20;
const LIVE_PAGE = 100;

/** Сторінка журналу ордерів: курсор — `id`, індекс `live_orders_bot_id`. */
async function liveOrders(db: D1Database, bot: LiveBotId, limit: number, before = 0) {
  const where = "bot = ?" + (before ? " AND id < ?" : "");
  const stmt = db.prepare(
    `SELECT id, ts, exchange, action, symbol, side, kind, client_id, qty, price, stop, target, status, note FROM live_orders WHERE ${where} ORDER BY id DESC LIMIT ?`,
  );
  const rows = await (before ? stmt.bind(bot, before, limit) : stmt.bind(bot, limit)).all();
  return rows.results;
}

/** Курсор сторінки з запиту: `id` останнього показаного рядка, 0 — перша сторінка. */
const beforeOf = (v: string | undefined): number => Math.max(0, Math.trunc(Number(v ?? 0)) || 0);

/**
 * Результат бота за 30 днів для розділу «Трейдінг» — у тій самій формі, що й у `/api/bots`, щоб
 * застосунок рахував відсоток тією самою `botResultPct`. Відмінність від `/api/bots` одна, але
 * важлива для ліміту D1: боти в R рахуються агрегатом у SQL, а не вичиткою всіх ордерів за 30 діб.
 */
async function liveRank(db: D1Database, id: LiveBotId, sinceIso: string, sinceDay: string): Promise<BotRankInput> {
  if (isCounterBot(id)) {
    const { days, netPct } = await counterPeriod(db, id, sinceDay);
    return { enabled: true, counter: { days, netPct } };
  }
  if (id === "trend") {
    const { days, netPct } = await trendPeriod(db, sinceDay);
    return { enabled: true, trend: { days, netPct } };
  }
  if (id === "evt") {
    const { trades, netR } = await eventPeriod(db, sinceDay);
    return { enabled: true, event: { trades, netR } };
  }
  if (id === "spk") {
    const { trades, netR } = await spikePeriod(db, sinceDay);
    return { enabled: true, spike: { trades, netR } };
  }
  const r = await db
    .prepare(
      "SELECT COUNT(*) AS closed, COALESCE(SUM(result_r - COALESCE(fee_r, 0)), 0) AS total FROM bot_orders WHERE bot = ? AND created_at >= ? AND status IN ('target', 'stop', 'timeout') AND result_r IS NOT NULL",
    )
    .bind(id, sinceIso)
    .first<{ closed: number; total: number }>();
  return { enabled: true, stats30: { closed: r?.closed ?? 0, totalR: Number((r?.total ?? 0).toFixed(2)) } };
}

/**
 * Розділ «Трейдінг»: боти, у яких реальна торгівля не вимкнена, плюс головний вимикач і стан ключів.
 * Самі ключі не віддаються ніколи — лише те, чи вони взагалі задані.
 */
app.get("/api/live", async (c) => {
  const db = c.env.DB;
  const keys = [LIVE_ENABLED_KEY, "risk_per_trade_pct", ...LIVE_BOT_IDS.flatMap((id) => Object.values(liveKeys(id))), ...LIVE_BOT_IDS.map((id) => botEnabledKey(id))];
  const values = await settingValues(db, keys);
  const master = values[LIVE_ENABLED_KEY] === "on";
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const bots = await Promise.all(
    LIVE_BOT_IDS.map(async (id) => {
      const cfg = liveConfig(id, values);
      const [last, rank] = await Promise.all([cfg.status === "off" ? [] : liveCycles(db, id, 1), liveRank(db, id, since, since.slice(0, 10))]);
      return {
        ...BOTS.find((b) => b.id === id)!,
        live: cfg,
        /** Чи працює сам бот: вимкнений паперовий бот наміру не створює, тож на біржу не піде нічого. */
        paperEnabled: values[botEnabledKey(id)] !== "off",
        last: last[0] ?? null,
        /** Паперовий результат за 30 днів: за ним список сортується й показує відсоток. */
        rank,
      };
    }),
  );
  return c.json({
    enabled: master,
    /** Ризик на угоду: ним боти в R зводяться до % капіталу, як у розділі «Боти». */
    riskPct: typeof values.risk_per_trade_pct === "number" ? values.risk_per_trade_pct : 0.5,
    /** Стан ключів кожної біржі: джерело, хвіст, демо-режим. Значень ключів тут немає й бути не може. */
    keys: await engineStub(c.env).exchangeKeys(),
    bots,
    blocked: Object.entries(LIVE_BOT_BLOCKED).map(([id, why]) => ({ id, why, name: BOTS.find((b) => b.id === id)?.name ?? id })),
  });
});

/** Один бот у розділі «Трейдінг»: налаштування, останні цикли й журнал дій на біржі. */
/**
 * Ключі бірж. Значення ключа не повертається звідси НІКОЛИ — ні цілком, ні частиною, ні в тексті
 * помилки: назовні йдуть лише «задано/не задано», останні 4 символи, джерело, режим і час.
 * Записати можна, прочитати назад — ні; це єдина різниця з рештою налаштувань, і вона навмисна.
 */
app.get("/api/live/keys", async (c) => c.json({ keys: await engineStub(c.env).exchangeKeys() }));

app.put("/api/live/keys/:exchange", async (c) => {
  const exchange = c.req.param("exchange");
  if (!isLiveExchange(exchange)) return c.json({ error: "невідома біржа" }, 404);
  const body = await c.req.json<{ apiKey?: unknown; apiSecret?: unknown; demo?: unknown }>().catch(() => null);
  if (!body || typeof body !== "object") return c.json({ error: "очікується об'єкт" }, 400);
  const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  const apiSecret = typeof body.apiSecret === "string" ? body.apiSecret.trim() : "";
  const bad = checkKeyPair(apiKey, apiSecret);
  if (bad) return c.json({ error: bad }, 400);
  await saveKeys(c.env.DB, exchange, apiKey, apiSecret, body.demo === true, new Date());
  return c.json({ keys: await engineStub(c.env).exchangeKeys() });
});

app.delete("/api/live/keys/:exchange", async (c) => {
  const exchange = c.req.param("exchange");
  if (!isLiveExchange(exchange)) return c.json({ error: "невідома біржа" }, 404);
  await dropKeys(c.env.DB, exchange);
  return c.json({ keys: await engineStub(c.env).exchangeKeys() });
});

/** Пробний запит до біржі тим ключем, який зараз діє. Запит іде з рушія, як і всі інші назовні. */
app.post("/api/live/keys/:exchange/test", async (c) => {
  const exchange = c.req.param("exchange");
  if (!isLiveExchange(exchange)) return c.json({ error: "невідома біржа" }, 404);
  return c.json(await engineStub(c.env).testExchange(exchange));
});

app.get("/api/live/:id", async (c) => {
  const id = c.req.param("id");
  if (!isLiveBot(id)) return c.json({ error: "not found" }, 404);
  const db = c.env.DB;
  const [values, cycles, orders] = await Promise.all([
    settingValues(db, [LIVE_ENABLED_KEY, ...Object.values(liveKeys(id)), botEnabledKey(id)]),
    liveCycles(db, id, LIVE_TAIL),
    liveOrders(db, id, LIVE_TAIL),
  ]);
  const cfg = liveConfig(id, values);
  const keys = await engineStub(c.env).exchangeKeys();
  return c.json({
    bot: BOTS.find((b) => b.id === id),
    enabled: values[LIVE_ENABLED_KEY] === "on",
    paperEnabled: values[botEnabledKey(id)] !== "off",
    keyReady: keys[cfg.exchange].set,
    keyDemo: keys[cfg.exchange].demo,
    live: cfg,
    limits: LIVE_LIMITS,
    last: cycles[0] ?? null,
    cycles,
    orders,
  });
});

/**
 * Повний журнал бота сторінками: кроки й дії на біржі окремо.
 *
 * Два маршрути, а не прапорець у сторінці бота, бо гортають завжди щось одне, і сторінка повного
 * списку не має тягнути за собою ні налаштування, ні стан ключів. `more` рахується зайвим рядком
 * у вибірці (LIMIT + 1), щоб не платити окремим COUNT за кожну сторінку.
 */
app.get("/api/live/:id/cycles", async (c) => {
  const id = c.req.param("id");
  if (!isLiveBot(id)) return c.json({ error: "not found" }, 404);
  const rows = await liveCycles(c.env.DB, id, LIVE_PAGE + 1, beforeOf(c.req.query("before")));
  return c.json({ rows: rows.slice(0, LIVE_PAGE), more: rows.length > LIVE_PAGE });
});

app.get("/api/live/:id/orders", async (c) => {
  const id = c.req.param("id");
  if (!isLiveBot(id)) return c.json({ error: "not found" }, 404);
  const rows = await liveOrders(c.env.DB, id, LIVE_PAGE + 1, beforeOf(c.req.query("before")));
  return c.json({ rows: rows.slice(0, LIVE_PAGE), more: rows.length > LIVE_PAGE });
});

/**
 * Закриті позиції з результатом БІРЖІ, а не з паперового обліку бота.
 *
 * Окремим запитом, а не всередині сторінки бота, з двох причин. Перша: він єдиний на цій сторінці
 * ходить у біржу, тож його відмова (ключ не прийнято, локація, таймаут) не має забирати з собою
 * налаштування й журнал. Друга: сторінку відкривають і заради налаштувань, а зайвий запит до
 * біржі за кожне відкриття краще робити окремо й видимо.
 *
 * Список рахунковий: біржа закриті позиції ботами не підписує (`orderLinkId` у звіті немає), тож
 * «чий рядок» тут вирішується за власним журналом `live_orders` — за монетами, які цей бот
 * справді надсилав. Журнал читається хвостом у `LIVE_PNL_LOG` рядків по індексу `live_orders_bot_id`,
 * а не за датою: ціна запиту тоді не залежить від того, скільки бот наторгував за весь час.
 * Монета, якою бот торгував давніше за цей хвіст, лишиться непозначеною — це видно в застосунку,
 * де перемикач показує й увесь рахунок.
 */
const LIVE_PNL_ROWS = 50;
const LIVE_PNL_LOG = 600;

async function botSymbols(db: D1Database, bot: LiveBotId): Promise<Set<string>> {
  const rows = await db
    .prepare("SELECT DISTINCT symbol FROM (SELECT symbol FROM live_orders WHERE bot = ? ORDER BY id DESC LIMIT ?)")
    .bind(bot, LIVE_PNL_LOG)
    .all<{ symbol: string }>();
  return new Set(rows.results.map((r) => r.symbol));
}

app.get("/api/live/:id/pnl", async (c) => {
  const id = c.req.param("id");
  if (!isLiveBot(id)) return c.json({ error: "not found" }, 404);
  const values = await settingValues(c.env.DB, [liveKeys(id).exchange]);
  const cfg = liveConfig(id, values);
  const [got, mine] = await Promise.all([engineStub(c.env).closedPnl(cfg.exchange, LIVE_PNL_ROWS), botSymbols(c.env.DB, id)]);
  return c.json({
    exchange: cfg.exchange,
    error: got.error ?? null,
    rows: got.rows.map((r) => ({ ...r, mine: mine.has(r.symbol) })),
  });
});

/**
 * Зміна налаштувань реальної торгівлі бота. Поля ті самі, що в `settings`, і перевіряє їх та сама
 * схема, що й `PUT /api/settings`: іншого шляху до цих ключів немає.
 */
app.put("/api/live/:id", async (c) => {
  const id = c.req.param("id");
  if (!isLiveBot(id)) return c.json({ error: "not found" }, 404);
  const body = await c.req.json<Partial<Record<keyof LiveConfig, unknown>>>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "очікується об'єкт поле: значення" }, 400);
  const k = liveKeys(id);
  const changes: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(body)) {
    const key = k[field as keyof LiveConfig];
    if (!key) return c.json({ error: `невідоме поле: ${field}` }, 400);
    changes[key] = value;
  }
  const { values, errors } = validateSettings(changes);
  if (Object.keys(errors).length) {
    // Помилки повертаються полями, а не ключами таблиці: форма на сторінці знає саме поля.
    const byField = Object.fromEntries(Object.entries(errors).map(([key, msg]) => [Object.entries(k).find(([, v]) => v === key)?.[0] ?? key, msg]));
    return c.json({ error: "некоректні значення", errors: byField }, 400);
  }
  const upsert = c.env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value");
  const entries = Object.entries(values);
  if (entries.length) await c.env.DB.batch(entries.map(([key, v]) => upsert.bind(key, JSON.stringify(v))));
  const fresh = await settingValues(c.env.DB, Object.values(k));
  return c.json({ ok: true, live: liveConfig(id, fresh) });
});

/** Публічний ключ VAPID для підписки в браузері. */
app.get("/api/push/key", (c) => c.json({ key: c.env.VAPID_PUBLIC_KEY ?? null }));

app.post("/api/push/subscribe", async (c) => {
  const sub = parseSubscription(await c.req.json().catch(() => null));
  if (!sub) return c.json({ error: "invalid subscription" }, 400);
  await c.env.DB.prepare(
    "INSERT INTO push_subscriptions (endpoint, keys, device, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (endpoint) DO UPDATE SET keys = excluded.keys",
  )
    .bind(sub.endpoint, JSON.stringify(sub.keys), (c.req.header("User-Agent") ?? "").slice(0, 200), new Date().toISOString())
    .run();
  return c.json({ ok: true });
});

app.post("/api/push/unsubscribe", async (c) => {
  const { endpoint } = await c.req.json<{ endpoint?: string }>().catch(() => ({ endpoint: undefined }));
  if (typeof endpoint !== "string") return c.json({ error: "endpoint required" }, 400);
  await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(endpoint).run();
  return c.json({ ok: true });
});

/** Пробне сповіщення: надсилає рушій. */
app.post("/api/push/test", async (c) => c.json(await engineStub(c.env).pushTest()));

/** Ручна перевірка доступності джерел з рушія в ЄС. */
app.post("/api/probe", async (c) => c.json(await engineStub(c.env).probe()));

/** Ручний запуск скану. 409, якщо скан уже триває. */
app.post("/api/scan", async (c) => {
  const res = await engineStub(c.env).scanNow();
  return res.queued ? c.json(res) : c.json({ error: "scan already running" }, 409);
});

/** Знімки ознак останнього скану. */
app.get("/api/snapshots/latest", async (c) => {
  const run = await c.env.DB.prepare(
    "SELECT id, started_at, status, detail FROM runs WHERE kind = 'scan' AND desk = ? ORDER BY id DESC LIMIT 1",
  )
    .bind(deskOf(c))
    .first<{ id: number; started_at: string; status: string; detail: string | null }>();
  if (!run) return c.json({ run: null, snapshots: [] });
  const rows = await c.env.DB.prepare("SELECT features FROM snapshots WHERE run_id = ? ORDER BY id")
    .bind(run.id)
    .all<{ features: string }>();
  return c.json({
    run: { ...run, detail: run.detail ? JSON.parse(run.detail) : null },
    snapshots: rows.results.map((r) => JSON.parse(r.features)),
  });
});

app.notFound((c) => c.json({ error: "not found" }, 404));

export default {
  fetch: app.fetch,
  /**
   * Cron лише будить рушій; сам назовні не ходить. Розкладів два: хвилинний будить швидкий шлях
   * бота подій (pulse: лише опитати оголошення й поставити крок у чергу), решта планує звичайний цикл.
   */
  async scheduled(event, env, ctx) {
    const engine = engineStub(env);
    ctx.waitUntil(event.cron === FAST_CRON ? engine.pulse() : engine.tick());
  },
} satisfies ExportedHandler<Env>;
