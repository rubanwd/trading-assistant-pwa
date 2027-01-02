import { DurableObject } from "cloudflare:workers";
import { isTeamDomain, type AccessJwk } from "./access";
import { marketContext } from "./context";
import { BinanceAccount } from "./exchange/binance";
import { BybitAccount } from "./exchange/bybit";
import type { ClosedPnl, ExchangeAccount } from "./exchange/types";
import { credentials, keyStates, type SecretPresence } from "./live/keys";
import { runLive, type LiveCycleDetail } from "./live/run";
import {
  exchangeHost,
  isLiveBot,
  liveActive,
  liveConfig,
  LIVE_BOT_IDS,
  LIVE_ENABLED_KEY,
  type ExchangeKeyState,
  type LiveBotId,
  type LiveConfig,
  type LiveExchange,
} from "../shared/live";
import type { NewsField } from "./modelInput";
import type { Env } from "./env";
import { AGENTS, AI_KEYS, aiFromSettings, type AgentConfig, type AgentId, type AiConfig, type ModelInfo } from "../shared/ai";
import {
  compactModels,
  costUsd,
  decideModel,
  LlmError,
  monthStart,
  OPENROUTER,
  openRouterTransport,
  parseKeyInfo,
  type KeyInfo,
  type Pipeline,
  type Transport,
} from "./llm";
import {
  type DualRegime,
  type DualNeutral,
  type DualExtras,
  type CounterBotId,
  isCounterBot,
  counterWindowKey,
  counterCfg,
  COUNTER_BOT_IDS,
  COUNTER_LIMITS,
  DUAL_LIMITS,
  PROFILE_LIMITS,
  TUBE_LIMITS,
  BOT_IDS,
  BOT_FALLBACK,
  botEnabledKey,
  botInfo,
  carryConfig,
  channelCfg,
  isChannelBot,
  EVENT_IMPACTS,
  eventConfig,
  isTubeBot,
  profileConfig,
  retestConfig,
  spikeConfig,
  SPOT_TAKER_PCT,
  trendConfig,
  TUBE_BOT_IDS,
  TUBE_FALLBACK,
  tubeConfig,
  type BotId,
  type BotMode,
  type ChannelBotId,
  type CounterConfig,
  type EventConfig,
  type ProfileConfig,
  type ProfileEntryMode,
  type RetestConfig,
  type SpikeConfig,
  type TubeBotId,
  type TubeConfig,
} from "../shared/bots";
import { DAY_MS as TREND_DAY, trendState, trendTargets, withBand, type TrendState } from "./bots/trend";
import { carryLegCost, carryNetPct, DAY_MS as CARRY_DAY, fundingApr, planCarry, spotBase, type FundingEvent } from "./bots/carry";
import {
  advanceChannel,
  channelFeeR,
  channelFunding,
  channelR,
  channelAdmit,
  channelSignal,
  channelStop,
  fillChannel,
  nextLevels,
  openTrack,
  type ChannelAction,
  type ChannelExit,
  type ChannelFunding,
  type ChannelSignal,
  type ChannelTrack,
} from "./bots/channel";
import { planCycle, resolveTube, TUBE_H1_LIMIT, TUBE_H4_LIMIT, tubeFeatures, tubeFeeR, type CyclePlan, type TubeBias, type TubeFeatures, type TubeStatus } from "./bots/tube";
import {
  planProfileCycle,
  PROFILE_H1_LIMIT,
  profileFeatures,
  profileFillMode,
  type ProfileCyclePlan,
  type ProfileFeatures,
  type VolumeProfile,
} from "./bots/profile";
import {
  COUNTER_H1_LIMIT,
  counterFeePct,
  counterFrom,
  counterLevel,
  counterFeatures,
  counterLiq,
  counterPnlPct,
  counterSlipPct,
  counterRoiPct,
  counterStop,
  counterSide,
  counterTarget,
  needsAdd,
  planCounterCycle,
  replayCounter,
  type CounterBasis,
  type CounterCyclePlan,
  type CounterFeatures,
  type CounterOrder,
  type CounterPosition,
} from "./bots/counter";
import { hotUniverse, marketCaps, topUniverse } from "./bots/universe";
import { atr, ema, last as lastOf, percentileOfLast } from "./indicators";
import {
  atr1hAt,
  baseline,
  eventFeeR,
  eventOrder,
  findSpike,
  resolveEvent,
  windowMove,
  type Move,
} from "./bots/event";
import { cooldownEnd, latestSpike, planSpikes, type SpikeDecision, type SpikeFind, type SpikeRules } from "./bots/spike";
import {
  cooldownEnd as retestCooldownEnd,
  latestBreakout,
  planRetest,
  RETEST_M15_LIMIT,
  type RetestDecision,
  type RetestFind,
} from "./bots/retest";
import {
  announcementCandidates,
  ANNOUNCE_TYPES,
  fetchAnnouncements,
  type EventCandidate,
  type RawAnnouncement,
} from "./events/sources";
import {
  EVENT_SCHEMA,
  EVENT_SYSTEM,
  eventReviewInput,
  sanitizeEventVerdict,
  type EventVerdict,
} from "./events/review";
import { choosePick, PICK_RULES_VERSION, PICK_SCHEMA, PICK_SYSTEM, pickInput, rankPicks, resolvePick, sanitizePick, shortMarket, type PickAi, type PickOption, type PickStyle, type ShortMarket } from "./pick";
import { aiConfig, aiEnabled, AI_EXTRA_IDS, isAiBot, type AiBotConfig, type AiBotId } from "../shared/aiBots";
import { aiSystem } from "./pickPrompts";
import { BinanceFutures } from "./market/binance";
import { BybitLinear } from "./market/bybit";
import { FailoverMarket } from "./market/failover";
import type { Candle, MarketData } from "./market/types";
import { nextPause, splitFeeds, type FeedPauses } from "./news/pause";
import { newsHash, parseFeed } from "./news/rss";
import { categoriesFor, sanitizeTriage, triageSchema, triageSystem, triageUser, type TriageInput } from "./news/triage";
import { CRYPTO_LEADER, DESK_LABEL, deskKey, parseDesk, STOCKS_LEADER_DEFAULT, usSessionOpen, type Desk } from "../shared/desk";
import { forDesk } from "./desk";
import { parseSubscription, sendPush, type PushMessage, type PushOutcome, type StoredSubscription } from "./push";
import type { MarketRegime } from "./regime";
import { CANDLE_LIMIT, CHUNK_SIZE, marketFromSnapshots, scanChunk, type ChunkResult } from "./scan";
import { CachedMarket, SqlCandleStorage } from "./market/cache";
import { feeR, positionSize, stopDistancePct, type Fees } from "../shared/risk";
import { detect, EXIT_BARS } from "./signals/detectors";
import { candidateKey, minutesToMacro, reject, shortlist, type Rejection } from "./signals/filter";
import {
  ANALYST_SCHEMA,
  ANALYST_SYSTEM,
  decide,
  PLAYBOOK_DEFAULT,
  reviewInput,
  sanitizeAnalyst,
  sanitizeSkeptic,
  SKEPTIC_SCHEMA,
  SKEPTIC_SYSTEM,
  type Reasoning,
  type SkepticView,
} from "./signals/review";
import { replay, type EventType } from "./signals/track";
import { SETUP_NAME, type Candidate, type SetupId, type SignalStatus } from "./signals/types";
import { timeframeFeatures, type Snapshot } from "./snapshot";
import { inQuietHours, localTime } from "./time";

export interface ProbeTarget {
  name: string;
  ok: boolean;
  status: number | null;
  ms: number;
  note?: string;
}

export interface ProbeResult {
  at: string;
  targets: ProbeTarget[];
}

/** Стан одного режиму (крипто або акції) у циклі. */
interface DeskState {
  /** Список інструментів на момент планування: усі кроки скану працюють з тим самим списком. */
  symbols: string[];
  /** Орієнтир ринку: BTCUSDT для крипто, ETF індексу для акцій. */
  leader: string;
  scan?: { runId: number; market: MarketRegime };
  candidates?: Candidate[];
  signals?: SignalsSummary;
}

/** Стан циклу між кроками. Лежить у сховищі Durable Object, тож переживає перезапуск рушія. */
interface PipelineState {
  startedAt: number;
  desks: Partial<Record<Desk, DeskState>>;
  /**
   * Черга кроків. Раз на годину першими йдуть кроки ботів: bot:universe, bot:data:N (спільні), bot:<id>:run.
   * Для кожного режиму: scan:<desk>:N, scan:<desk>:done, news:<desk>, signals:<desk>, review:<desk>:N, pick:<desk>;
   * потім context і cleanup.
   */
  steps: string[];
  log: { step: string; ms: number; requests: number; error?: string }[];
}

const PIPELINE_KEY = "pipeline";
const PIPELINE_STALE_MS = 25 * 60_000;

/** Як часто оновлювати фон ринку (домінація BTC, страх і жадібність): числа добові, джерел два. */
const CONTEXT_TTL_MS = 6 * 3_600_000;

/** Тіло ідеї скану в picks.body. */
export interface PickBody {
  v: 1;
  /** З чого склався бал вибраного варіанта. */
  factors: PickOption["factors"];
  roomAtr: number | null;
  /** Усі варіанти, які бачила модель, від найвищого балу. */
  options: PickOption[];
  ai: PickAi | null;
  /** Чому модель не відповіла. */
  note: string | null;
  market: MarketRegime;
  /** Стиль балу і ринок «зараз»; у старих ідеях полів немає (тоді це swing). */
  style?: PickStyle;
  /** Поріг фільтра імпульсу на момент ідеї; 0 — вимкнено, у старих ідеях поля немає. */
  minRsi1h?: number;
  marketNow?: ShortMarket | null;
  /** Повні правила бота на момент ідеї: без них історію родини не порізати на однорідні періоди. */
  rules?: AiBotConfig;
}

export interface SignalsSummary {
  /** Скільки відкритих сигналів змінило стан. */
  updated: number;
  /** Чи шукали нові сетапи: лише одразу після закриття свічки 1h. */
  detection: boolean;
  detected: number;
  filtered: Partial<Record<Rejection, number>>;
  /** Кандидати, що пройшли фільтр і пішли до моделі. */
  reviewed: number;
  published: number;
  rejected: number;
  notes: string[];
}

interface SignalRow {
  id: number;
  created_at: string;
  symbol: string;
  side: "long" | "short";
  setup: string;
  entry_low: number;
  entry_high: number;
  stop: number;
  tp1: number | null;
  tp2: number | null;
  rr: number | null;
  status: SignalStatus;
  expires_at: string;
  hit: 0 | 1 | null;
}

const HOUR = 3_600_000;
/** Монети, які кожен бот реальної торгівлі веде зараз: `{ <бот>: ["BTCUSDT", …] }`. */
const LIVE_CLAIMS_KEY = "live-claims";

/** Скільки рушій тримає прочитані налаштування, не перечитуючи таблицю (див. settingsMap). */
const SETTINGS_TTL_MS = 60_000;
/** Паузи стрічок новин у сховищі рушія, окремо на кожен режим (функції — у news/pause.ts). */
const feedPauseKey = (desk: Desk): string => `news-pause:${desk}`;
const SIDE_NAME = { long: "лонг", short: "шорт" } as const;

const BOT_CHUNK = 5;
/**
 * Найбільший список, який може попросити бот зі свічками 1h: стеля схеми, а не поточне значення
 * налаштувань. Саме стільки частин `bot-part:N` читають кроки run, тож число МУСИТЬ покривати все, що
 * крок `bot:data` міг записати (він ріже список по `BOT_CHUNK`). Було 50 жорстко, і коли Counter Trend
 * розширили до топ-80, кроки run мовчки читали б лише перші 10 частин: монети 51–80 рахувались би щогодини
 * й нікуди не йшли, а сито `features.length < topN / 2` цього не показало б, бо 50 монет його проходять.
 * Тепер межа береться зі стель налаштувань (`DUAL_LIMITS` покриває всю контртрендову родину), тож новий
 * бот або піднята стеля списку не можуть розійтися з цим числом.
 */
const BOT_MAX_TOP_N = Math.max(DUAL_LIMITS.topN.max, COUNTER_LIMITS.topN.max, PROFILE_LIMITS.topN.max, TUBE_LIMITS.topN.max);
const BOT_PARTS = Math.ceil(BOT_MAX_TOP_N / BOT_CHUNK);
/** Список монет ботів у сховищі рушія: спільний для всіх ботів. */
const UNIVERSE_KEY = "bot-universe";
/** Невиконаний ордер живе годину: до наступного циклу бота. */
const ORDER_TTL_MS = HOUR;
/** Режим входу Volume Profile на момент попередньої години: за ним доводяться вже поставлені ордери. */
const PROFILE_MODE_KEY = "vp-mode";

/** Черга подій, які побачив швидкий шлях бота подій; крок bot:evt:run її вичитує й очищає. */
const EVENT_QUEUE_KEY = "evt-queue";
/** Час найновішого оголошення Bybit, яке бот подій уже бачив. */
const EVENT_SEEN_KEY = "evt-ann-at";
/** Усі безстрокові контракти Bybit: список, із яким звіряються оголошення. Оновлюється раз на добу. */
const EVENT_SYMBOLS_KEY = "evt-symbols";
/** Як довго список контрактів вважається свіжим. */
const EVENT_SYMBOLS_TTL = 20 * HOUR;
/** Коли швидкий шлях останнього разу записав відмову: щоб не писати рядок кожні 2 хвилини. */
const EVENT_PULSE_ERR_KEY = "evt-pulse-err";
/** Як часто записувати ту саму відмову швидкого шляху. */
const EVENT_PULSE_ERR_EVERY = 60 * 60_000;
/** Скільки свічок 5m просить бот подій: 400 ≈ 33 години — вистачає і на вікно порівняння, і на супровід. */
const EVENT_M5_LIMIT = 400;
/** Скільком подіям крок дає раду за один запуск: кожна коштує два запити свічок і один виклик моделі. */
const EVENT_PER_STEP = 2;
/** Вікно для atr_rank бота подій, свічок 1h. */
const EVENT_ATR_RANK_WINDOW = 480;

/**
 * Скільки свічок 5m просить бот стрибків: вікно порівняння (288 = доба) плюс запас на супровід
 * відкритих позицій (12 годин = 144 свічки).
 */
const SPIKE_M5_LIMIT = 440;
/** Знайдені стрибки частини списку: крок bot:spk:run їх вичитує й видаляє. */
const SPIKE_PART_KEY = (index: number) => `spk-part:${index}`;
/** Скільки стрибків крок записує в spk_spikes за раз: решта лишається тільки в підсумку кроку. */
const SPIKE_LOG_MAX = 20;

/** Список найгарячіших монет бота Breakout Retest і коли його оновили. */
const RETEST_LIST_KEY = "rts-list";
/** Знайдені сетапи частини списку: крок bot:rts:run їх вичитує й видаляє. */
const RETEST_PART_KEY = (index: number) => `rts-part:${index}`;
/** Контракти Bybit для списку за обігом: оновлюються раз на добу (без них обіг не відділити від акцій). */
const RETEST_INSTRUMENTS_KEY = "rts-instruments";

/** Тіло ордера бота Breakout Retest у bot_orders.body: рівні сетапу, з яких складено ордер. */
export interface RetestOrderBody {
  v: 1;
  setup: {
    /** Свічка пробою, UTC. */
    at: string;
    ageBars: number;
    /** Рівень, який пробили. */
    prevHigh: number;
    /** Новий максимум: на ньому тейк. */
    peak: number;
    rangeAtr: number;
    breakPct: number;
    /** Ціна на момент постановки й наскільки лімітка нижче неї, %. */
    price: number;
    gapPct: number;
    turnoverM: number;
    targetR: number;
  };
  cfg: Pick<RetestConfig, "lookback" | "entryPullback" | "targetGap" | "stopAtr" | "maxHoldHours" | "hardHoldHours">;
}

export interface RetestCycleDetail {
  bot: "rts";
  /** Що бот зробив із кожним знайденим сетапом. */
  setups: {
    symbol: string;
    rank: number;
    side: "long" | "short";
    at: string;
    ageBars: number;
    rangeAtr: number;
    breakPct: number;
    gapPct: number | null;
    targetR: number | null;
    turnoverM: number;
    decision: RetestDecision;
  }[];
  /** Список монет: скільки їх, звідки й коли оновлено. */
  universe: { size: number; at: string | null; top: string[]; error: string | null };
  /** Скільки монет просканував цикл і скільки частин списку дійшло до кроку. */
  scanned: { symbols: number; parts: number };
  resolved: Record<"filled" | "target" | "stop" | "timeout" | "cancelled", number>;
  /** Скільки ліміток поставлено цього циклу. */
  placed: number;
  open: number;
  note: string | null;
  errors: string[];
  /** Для спільних частин застосунку: у цього бота напрямку ринку немає. */
  bias: null;
  chosen: string[];
}

/** Що бот подій зробив із подією. Пишеться в evt_events.decision і йде в статистику. */
export type EventDecision =
  | "traded"
  | "no_confirm"
  | "stale"
  | "no_direction"
  | "no_slot"
  | "cooldown"
  | "no_candles"
  | "ai_skip"
  | "ai_low_prob"
  | "ai_budget"
  | "disabled"
  | "error";

interface EventPositionRow {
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
}

/** Рядок новини, що вже пройшла сортувальник: лише поля, а не заголовок. */
interface EventNewsRow {
  id: number;
  ts: string;
  source: string;
  url: string;
  relevance: number | null;
  impact: string | null;
  sentiment: string | null;
  symbols: string | null;
  category: string | null;
}

/** Тіло позиції бота подій: подія, реакція ціни й відповідь моделі на момент входу. */
interface EventPositionBody {
  v: 1;
  event: {
    kind: "announce" | "news";
    source: string;
    announceType: string | null;
    at: string;
    url: string;
    news: { category: string; impact: string; sentiment: string; relevance: number } | null;
  };
  /** `movePct`/`moveSigma`/`volMult` — свічка сплеску; `sincePct` — рух від події до входу. */
  reaction: { movePct: number; moveSigma: number; volMult: number; sincePct: number; ageMin: number };
  ai: EventVerdict | null;
}

/** Підсумок кроку бота подій для runs.detail. */
export interface EventCycleDetail {
  bot: "evt";
  /** Що бот зробив із кожною подією цього кроку. */
  events: {
    symbol: string;
    kind: "announce" | "news";
    source: string;
    at: string;
    ageMin: number;
    decision: EventDecision;
    side: "long" | "short" | null;
    movePct: number | null;
    moveSigma: number | null;
    volMult: number | null;
    /** Рух від події до моменту рішення, %: скільки ціна пройшла без бота. */
    sincePct: number | null;
    aiVerdict: string | null;
    aiProbability: number | null;
    aiReason: string | null;
    aiNote: string | null;
  }[];
  /** Скільки оголошень лежало в черзі швидкого шляху. */
  queue: number;
  /**
   * Скільки контрактів у списку, з яким звіряються оголошення. Кілька сотень — повний список Bybit;
   * стільки ж, скільки `evt_top_n` — швидкий шлях ще не оновив список або біржа відмовила.
   */
  symbols: number;
  resolved: Record<"target" | "stop" | "timeout", number>;
  opened: number;
  open: number;
  resultR: number;
  feeR: number;
  aiCalls: number;
  note: string | null;
  errors: string[];
}

/** Рядок spk_positions, який читає супровід. */
interface SpikePositionRow {
  id: number;
  opened_at: string;
  symbol: string;
  side: "long" | "short";
  entry: number;
  stop: number;
  target: number;
  atr_1h: number;
  max_hold_hours: number;
}

/** JSON spk_positions.body: сам стрибок на момент входу. */
export interface SpikePositionBody {
  v: 1;
  spike: {
    /** Час закриття свічки стрибка, UTC. */
    at: string;
    /** Вік стрибка на момент входу, хв. */
    ageMin: number;
    /** Рух свічки стрибка, %. */
    movePct: number;
    /** Той самий рух у типових рухах свічки. */
    moveSigma: number;
    /** Обсяг свічки, разів до середнього у вікні. */
    volMult: number;
    /** Обіг монети за вікно перед стрибком, млн USDT. */
    turnoverM: number;
    /** Закриття свічки стрибка: ціна, з якої рух починався. */
    price: number;
  };
}

/** Підсумок кроку бота стрибків для runs.detail. */
export interface SpikeCycleDetail {
  bot: "spk";
  /** Що бот зробив із кожним знайденим стрибком. */
  spikes: {
    symbol: string;
    at: string;
    ageMin: number;
    decision: SpikeDecision;
    side: "long" | "short" | null;
    movePct: number;
    moveSigma: number;
    volMult: number;
    turnoverM: number;
  }[];
  /** Скільки монет просканував цикл і скільки частин списку дійшло до кроку. */
  scanned: { symbols: number; parts: number };
  resolved: Record<"target" | "stop" | "timeout", number>;
  opened: number;
  open: number;
  resultR: number;
  feeR: number;
  note: string | null;
  errors: string[];
}

/** Ключ дедуплікації події: вид, джерело, адреса й монета. Та сама подія не розглядається двічі. */
async function eventHash(c: EventCandidate): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${c.kind}|${c.source}|${c.url}|${c.symbol}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Тренд монети на 1h для входу моделі: ціна проти EMA20 і EMA50. */
function eventTrend1h(h1: Candle[]): "up" | "down" | "range" | null {
  const closes = h1.map((c) => c.close);
  const price = lastOf(closes);
  const e20 = lastOf(ema(closes, 20));
  const e50 = lastOf(ema(closes, 50));
  if (price === null || e20 === null || e50 === null) return null;
  if (price > e20 && e20 > e50) return "up";
  if (price < e20 && e20 < e50) return "down";
  return "range";
}

const feeNum = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : fallback);
/** Комісії ботів із налаштувань. */
const botFees = (values: Record<string, unknown>): Fees => ({ makerPct: feeNum(values.fee_maker_pct, 0.02), takerPct: feeNum(values.fee_taker_pct, 0.05) });
/** Скільки денних свічок бере Channel 20/10: канали й перерахунок стопа за тривалу позицію. */
const CHANNEL_D1_LIMIT = 120;
/** Свічки 15m для супроводу: в одномонетного бота з запасом на простій рушія, у багатомонетних коротше — їх беруть на кілька монет. */
/**
 * Скільки свічок 15m брати кожній монеті з ордером або позицією контртрендового бота. Було 500 (125 год)
 * при чотирьох лімітках, стало 300 (75 год) при вісьмох: `replayCounter` відновлюється від `trackedTo`,
 * тож історія потрібна лише на розрив між циклами плюс час життя позиції (24 год, у cts 48), а не на
 * п'ять діб. Кількість свічок у пам'яті кроку при цьому лишається тією самою: 8 монет × 300 ≈ 5 × 500.
 */
const COUNTER_M15_LIMIT = 300;

const CHANNEL_M15_LIMIT = 500;
const CHANNEL_M15_MULTI = 240;

/** Список монет ботів у сховищі рушія. */
interface BotUniverse {
  /** Коли список востаннє вдалося оновити; 0 — ще ніколи. */
  at: number;
  symbols: string[];
  /**
   * Скільки монет просили, коли список будували. Саме за цим числом видно, чи список добрано під
   * поточні налаштування: сам `symbols` буває коротшим, бо контракт на Bybit є не в кожної монети.
   * У списках, збережених до цього поля, його немає — там читається довжина, як було раніше.
   */
  size?: number;
  source: "coingecko" | "fallback";
  error?: string;
}

interface BotPart {
  features: TubeFeatures[];
  /** Профілі обсягу для бота Volume Profile; у частинах старих циклів поля немає. */
  profiles?: ProfileFeatures[];
  /** Ознаки з профілем і рівнями для бота Counter Trend; у частинах старих циклів поля немає. */
  /** Ознаки контртрендових ботів за ключем вікна профілю («240:50»); масив — старий формат одного вікна. */
  counters?: Record<string, CounterFeatures[]> | CounterFeatures[];
  errors: string[];
}

interface BotActiveRow {
  id: number;
  created_at: string;
  symbol: string;
  side: "long" | "short";
  entry: number;
  stop: number;
  target: number;
  expires_at: string;
  max_hold_hours: number;
  status: "pending" | "open";
  filled_at: string | null;
}

/** Тіло ордера бота в bot_orders.body. */
export interface TubeOrderBody {
  v: 1;
  /** Ознаки монети в момент постановки. */
  features: TubeFeatures;
  offsetAtr: number;
  market: MarketRegime;
  cfg: Pick<TubeConfig, "entryAtr" | "biasRatio" | "biasSide" | "stopAtr" | "targetR" | "minStopPct" | "trendOnly" | "skipNeutral">;
}

/** Тіло ордера бота Volume Profile у bot_orders.body. */
export interface ProfileOrderBody {
  v: 1;
  /** Ознаки монети в момент постановки. Сам масив смуг лежить окремо, у bins. */
  features: Omit<ProfileFeatures, "profile"> & { profile: Omit<VolumeProfile, "bins" | "total"> };
  /** Висоти смуг профілю для графіка: частка від найбільшої смуги, від нижньої. */
  bins: number[];
  offsetAtr: number;
  targetR: number;
  market: MarketRegime;
  cfg: Pick<
    ProfileConfig,
    "entryMode" | "profileHours" | "bins" | "valueAreaPct" | "stopAtr" | "targetR" | "minTargetR" | "minStopPct" | "maxEdgeAtr" | "balanceMax" | "trendOnly" | "skipNeutral"
  >;
}

/** Підсумок години бота Volume Profile у runs.detail (kind = 'bot'). */
export interface ProfileCycleDetail {
  bot: "vp";
  bias: TubeBias | null;
  market: MarketRegime | null;
  universe: { source: string; at: string | null; size: number; error: string | null };
  /** Монети в порядку вибору, з рівнями профілю. */
  ranked: (Pick<ProfileFeatures, "symbol" | "price" | "atrPct" | "zone" | "balance" | "edgeAtr" | "pocAtr" | "vaWidthAtr"> & { poc: number; vah: number; val: number })[];
  chosen: string[];
  placed: number;
  skipped: ProfileCyclePlan["skipped"];
  resolved: Record<"filled" | "target" | "stop" | "timeout" | "cancelled", number>;
  open: number;
  note: string | null;
  errors: string[];
}

/** Підсумок години бота в runs.detail (kind = 'bot'). */
export interface TubeCycleDetail {
  bot: string;
  bias: CyclePlan["bias"] | null;
  market: MarketRegime | null;
  universe: { source: string; at: string | null; size: number; error: string | null };
  ranked: Pick<TubeFeatures, "symbol" | "price" | "atrPct" | "volRatio" | "score" | "trend4h" | "change24hPct" | "ema20">[];
  chosen: string[];
  placed: number;
  skipped: CyclePlan["skipped"];
  resolved: Record<"filled" | "target" | "stop" | "timeout" | "cancelled", number>;
  open: number;
  note: string | null;
  errors: string[];
}

/** Підсумок доби Funding Carry у runs.detail (kind = 'bot'). Поля bias, chosen, placed, open — як у інших ботів. */
export interface CarryCycleDetail {
  bot: "carry";
  universe: { source: string; size: number; withSpot: number; error: string | null };
  /** Фандинг монет списку й відкритих позицій, % річних, від найвищого; spot — чи є спот на Bybit. */
  ranked: { symbol: string; apr: number | null; spot: boolean; open: boolean }[];
  entered: { symbol: string; apr: number }[];
  exited: { symbol: string; apr: number | null; reason: string; netPct: number }[];
  /** Нараховано за позиціями до цього циклу й комісії входів і виходів доби, % капіталу. */
  fundingPct: number;
  feePct: number;
  bias: null;
  chosen: string[];
  placed: number;
  open: number;
  note: string | null;
  errors: string[];
}

/** Підсумок доби Trend Basket у runs.detail (kind = 'bot'). Поля bias, chosen, placed, open — як у інших ботів. */
export interface TrendCycleDetail {
  bot: "trend";
  universe: { source: string; size: number; error: string | null };
  /** Монети списку й позиції: закриття, середня, волатильність, ціль і частка після циклу (знакові частки капіталу). */
  ranked: (Omit<TrendState, "dir"> & { dir: -1 | 0 | 1 | null; target: number | null; weight: number })[];
  entered: { symbol: string; weight: number }[];
  exited: { symbol: string; reason: string; pnlPct: number }[];
  resized: { symbol: string; from: number; to: number }[];
  pnlPct: number;
  feePct: number;
  fundingPct: number;
  exposure: number;
  bias: null;
  chosen: string[];
  placed: number;
  open: number;
  note: string | null;
  errors: string[];
}

/** Ознаки монети Counter Trend у тілі ордера: сам масив смуг профілю лежить окремо, у bins. */
export type CounterBody = Omit<CounterFeatures, "profile"> & { profile: Omit<VolumeProfile, "bins" | "total"> | null };

/** Тіло лімітки Counter Trend у ctr_orders.body. */
export interface CounterOrderBody {
  v: 1;
  features: CounterBody;
  /** Висоти смуг профілю для графіка: частка від найбільшої смуги, від нижньої. */
  bins: number[];
  basis: CounterBasis;
  offsetAtr: number;
  volumeShare: number | null;
  cfg: Pick<CounterConfig, "parts" | "leverage" | "takePct" | "stopPct" | "addLossPct" | "addTakePct" | "maxAdds" | "maxHoldHours" | "profileHours" | "bins" | "minEntryAtr" | "maxEntryAtr" | "trendFactor" | "sides"> & {
    /** Сита ботів із шортами; null — у Counter Trend їх немає. */
    regime: DualRegime | null;
    neutral: DualNeutral | null;
    hardHoldHours: number | null;
    /** Реальне виконання (Counter Trend Real); null — бот його не книжить. */
    minTurnoverM: number | null;
    slippagePct: number | null;
    fillDepthPct: number | null;
  };
}

/** Рядок відкритої позиції контртрендового бота. */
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
  tracked_to: string | null;
  fee_pct: number;
  slip_pct: number;
  body: string;
}

/** Рядок лімітки Counter Trend, що чекає. */
interface CounterOrderRow {
  id: number;
  symbol: string;
  side: "long" | "short";
  kind: "entry" | "add";
  entry: number;
  created_at: string;
  expires_at: string | null;
  rank: number;
  body: string;
}

/** Тіло позиції Counter Trend у ctr_positions.body: лімітка входу й кожне виконання. */
export interface CounterPositionBody {
  v: 1;
  /** Лімітка, якою бот увійшов; null — ордер уже не знайти. */
  entry: CounterOrderBody | null;
  /** Кожне виконання: коли, за якою ціною і яку частку капіталу додало. */
  legs: { at: string; price: number; share: number; kind: "entry" | "add" }[];
}

/** Підсумок години Counter Trend у runs.detail (kind = 'bot'). Поля bias, chosen, placed, open — як у інших ботів. */
export interface CounterCycleDetail {
  bot: CounterBotId;
  universe: { source: string; at: string | null; size: number; error: string | null };
  /** Монети в порядку сили руху з боком, у який бот входив би. */
  ranked: (Pick<TubeFeatures, "symbol" | "price" | "atrPct" | "volRatio" | "score" | "trend4h" | "change24hPct" | "ema20"> & { side: "long" | "short" })[];
  /** Лімітки, поставлені цієї години. */
  orders: { symbol: string; side: "long" | "short"; entry: number; target: number; stop: number | null; basis: CounterBasis; offsetAtr: number }[];
  /** Відкрита позиція після циклу. */
  position:
    | { id: number; symbol: string; side: "long" | "short"; entry: number; share: number; adds: number; target: number; stop: number | null; liq: number; price: number | null; roiPct: number | null; hours: number }
    | null;
  resolved: { filled: number; cancelled: number; added: number; target: number; stop: number; timeout: number; liquidation: number };
  /** Результат закритих цього циклу позицій, % капіталу бота. */
  pnlPct: number;
  feePct: number;
  /** Проковзування ринкових виходів, % капіталу бота; 0 у ботів, які його не книжать. */
  slipPct: number;
  fundingPct: number;
  /** Настрій ринку, за яким працювало сито режиму; null — сита немає (Counter Trend). */
  bias: TubeBias | null;
  /** Монети, які цикл пропустив, і чому. */
  skipped: { symbol: string; reason: "level" | "side" | "regime" | "turnover" | "far" }[];
  chosen: string[];
  placed: number;
  open: number;
  note: string | null;
  errors: string[];
}

/** Тіло ордера Channel 20/10 у bot_orders.body: сигнал, стан супроводу, перерахунки стопа, вихід і фандинг. */
export interface ChannelOrderBody {
  v: 1;
  kind: "channel";
  signal: ChannelSignal;
  cfg: { entryDays: number; exitDays: number };
  /** ATR(14) 1d у % від ціни на свічці сигналу. */
  atrPct: number | null;
  track: ChannelTrack | null;
  trailed: { day: string; stop: number }[];
  exit: ChannelExit | null;
  funding: ChannelFunding | null;
  /** Чому вхід не відбувся: beyond_stop — ціна вже за стопом, no_price — немає ціни у вікні входу. */
  skip: "beyond_stop" | "no_price" | null;
}

/** Позиція (або ордер, що чекає входу) однієї монети в підсумку години. */
export interface ChannelPositionState {
  id: number;
  side: "long" | "short";
  status: "pending" | "open";
  entry: number;
  stop: number;
  initialStop: number;
  filledAt: string | null;
  r: number | null;
}

/** Стан однієї монети бота в підсумку години. */
export interface ChannelCoinState {
  symbol: string;
  price: number | null;
  /** Межі каналу на наступне денне закриття й стоп, яким був би вхід зараз. */
  levels: ReturnType<typeof nextLevels>;
  /** Сигнал свіжої денної свічки (лише в першу годину нової доби). */
  signal: (Omit<ChannelSignal, "day"> & { day: string; action: ChannelAction; note: string | null }) | null;
  /** Відкриті позиції монети та ордери, що чекають входу: з пірамідингом їх може бути кілька. */
  positions: ChannelPositionState[];
}

/** Підсумок години бота родини Channel у runs.detail (kind = 'bot'). Поля bias, chosen, placed, open — як у ботів «труби». */
export interface ChannelCycleDetail {
  bot: ChannelBotId;
  coins: ChannelCoinState[];
  resolved: { filled: number; stop: number; cancelled: number };
  trailed: { symbol: string; day: string; stop: number }[];
  bias: null;
  chosen: string[];
  placed: number;
  open: number;
  note: string | null;
  errors: string[];
}

/**
 * Монети в підсумку години бота каналу. Старі рядки `runs` (до Channel Multi) тримали одну монету в полях
 * symbol / levels / signal / position — їх читаємо як список з одного елемента, щоб журнал лишався читабельним.
 */
export function channelCoins(detail: Partial<ChannelCycleDetail> & { symbol?: unknown; price?: unknown; levels?: unknown; position?: unknown; signal?: unknown }): ChannelCoinState[] {
  if (Array.isArray(detail.coins)) return detail.coins;
  const symbol = typeof detail.symbol === "string" ? detail.symbol : null;
  if (!symbol) return [];
  const position = (detail.position ?? null) as ChannelPositionState | null;
  return [
    {
      symbol,
      price: (detail.price as number | null | undefined) ?? null,
      levels: (detail.levels ?? null) as ChannelCoinState["levels"],
      signal: (detail.signal ?? null) as ChannelCoinState["signal"],
      positions: position ? [position] : [],
    },
  ];
}

const coin = (symbol: string) => symbol.replace(/USDT$/, "");
/** Префікс сповіщень режиму акцій: крипто лишається як було. */
const deskTitle = (desk: Desk, title: string) => (desk === "crypto" ? title : `${DESK_LABEL[desk]} · ${title}`);
/** Посилання зі сповіщення відкриває застосунок у потрібному режимі. */
const deskUrl = (desk: Desk, path: string) => (desk === "crypto" ? path : `${path}&desk=${desk}`);

/**
 * Рушій. Усі серверні запити назовні (біржа, Claude API, новини)
 * виходять тільки звідси: об'єкт закріплено в юрисдикції eu.
 */
export class Engine extends DurableObject<Env> {
  /** Лічильник зовнішніх запитів поточного кроку: безкоштовний план Workers дозволяє 50 за один запуск. */
  private requests = 0;
  /** Усі запити назовні йдуть через цю обгортку, щоб їх рахувати. */
  private readonly http = (input: string, init?: RequestInit): Promise<Response> => {
    this.requests++;
    return fetch(input, init);
  };

  // ── Цикл кроками ─────────────────────────────────────────────────────────

  /**
   * Викликається з Cron Trigger раз на 30 хв. Лише планує цикл: самі кроки виконує будильник (alarm),
   * по одному на запуск. Кожен запуск має власні ліміти (50 запитів, 10 мс процесора на безкоштовному плані),
   * тож цикл не впирається в них, хоч би скільки монет було в списку.
   */
  async tick(): Promise<{ queued: boolean; steps?: string[] }> {
    return this.startPipeline(Date.now());
  }

  private async pipelineState(): Promise<PipelineState | undefined> {
    return this.ctx.storage.get<PipelineState>(PIPELINE_KEY);
  }

  /** Чи триває цикл. Завислий понад 25 хв вважається мертвим і не заважає новому. */
  private async busy(): Promise<boolean> {
    const state = await this.pipelineState();
    return !!state && Date.now() - state.startedAt < PIPELINE_STALE_MS;
  }

  private async startPipeline(now: number): Promise<{ queued: boolean; steps?: string[] }> {
    if (await this.busy()) return { queued: false };
    this.settingsCache = null;
    const desks: PipelineState["desks"] = {};
    // Бот іде першим: ордери години ставляться якомога ближче до закриття свічки 1h.
    const steps: string[] = await this.botSteps(now);
    // Бот стрибків — одразу за щогодинними кроками ботів і в КОЖНОМУ циклі: вхід у нього за ринком,
    // тож кожна хвилина від стрибка до рішення — це гірша ціна входу, і чекати на скан чи новини
    // йому нема чого. Сканування ділиться на порції монет, останнім іде крок рішення.
    steps.push(...(await this.spikeSteps()));
    // Бот пробою з відкатом — теж у КОЖНОМУ циклі: лімітка живе півгодини, тож пропущений цикл
    // означає і пропущений відкат, і ордер за застарілими рівнями.
    steps.push(...(await this.retestSteps()));
    // Реальна торгівля — одразу за кроками ботів: намір уже порахований, і що менше часу між
    // рішенням бота й ордером на біржі, то ближча ціна виконання до паперової.
    steps.push(...(await this.liveSteps()));
    const active = await this.activeDesks();
    for (const desk of active) {
      const leader = await this.leader(desk);
      const list = await this.watchlist(desk);
      // Орієнтир акцій потрібен для настрою ринку, тож скан бере його завжди.
      const symbols = desk === "stocks" && !list.includes(leader) ? [leader, ...list] : list;
      desks[desk] = { symbols, leader };
      steps.push(
        ...Array.from({ length: Math.ceil(symbols.length / CHUNK_SIZE) }, (_, i) => `scan:${desk}:${i}`),
        `scan:${desk}:done`,
        `news:${desk}`,
        // Відразу після новин, і в кожному циклі: новина живе 'evt_max_age_min' хвилин, а крок новин
        // ходить раз на півгодини. Коли бот подій ішов перед ними (разом з рештою ботів, раз на годину),
        // найсвіжіша новина в базі була щонайменше на 30 хвилин старша за вікно й жодна не проходила.
        ...(desk === "crypto" ? ["bot:evt:run"] : []),
        `signals:${desk}`,
        // AI Analyst першим: його крок доводить до результату відкриті ідеї всіх чотирьох ботів родини.
        `pick:${desk}`,
        ...AI_EXTRA_IDS.map((id) => `pick:${desk}:${id}`),
      );
    }
    steps.push("context", "cleanup");
    await this.ctx.storage.put<PipelineState>(PIPELINE_KEY, { startedAt: now, desks, steps, log: [] });
    await this.ctx.storage.setAlarm(Date.now());
    return { queued: true, steps };
  }

  /** Один крок циклу на один запуск будильника. Збій кроку записується й не зупиняє наступні. */
  async alarm(): Promise<void> {
    const state = await this.pipelineState();
    if (!state) return;
    // Цикл, запланований до появи режимів: його кроки вже не зрозумілі, наступний Cron почне новий.
    if (!state.desks) return void (await this.ctx.storage.delete(PIPELINE_KEY));
    const step = state.steps.shift();
    if (!step) return this.finishPipeline(state);
    // Крок знімається з черги до виконання: якщо запуск упаде посередині, цикл не застрягне на ньому.
    await this.ctx.storage.put(PIPELINE_KEY, state);
    this.settingsCache = null;
    this.requests = 0;
    const t0 = Date.now();
    let error: string | undefined;
    try {
      await this.runStep(step, state);
    } catch (e) {
      error = String(e).slice(0, 500);
      console.error(`крок ${step}:`, e);
    }
    state.log.push({ step, ms: Date.now() - t0, requests: this.requests, ...(error ? { error } : {}) });
    if (!state.steps.length) return this.finishPipeline(state);
    await this.ctx.storage.put(PIPELINE_KEY, state);
    await this.ctx.storage.setAlarm(Date.now());
  }

  private async runStep(step: string, state: PipelineState): Promise<void> {
    const now = Date.now();
    if (step.startsWith("bot:")) return this.runBotStep(step, now);
    if (step.startsWith("live:")) {
      const bot = step.slice("live:".length);
      return isLiveBot(bot) ? this.liveRun(bot, now) : undefined;
    }
    const [name, deskArg, arg] = step.split(":");
    const desk = parseDesk(deskArg);
    const ds = state.desks[desk];
    switch (name) {
      case "scan":
        if (!ds) return;
        return arg === "done" ? this.finishScan(desk, ds, state.startedAt) : this.scanPart(desk, ds, Number(arg), state.startedAt);
      case "news":
        return this.runNews(now, desk);
      case "signals":
        if (!ds) return;
        return this.runSignals(state, desk, ds, now);
      case "review":
        if (!ds) return;
        return this.reviewCandidate(state, desk, ds, Number(arg), now);
      case "pick": {
        if (!ds) return;
        // Без аргументу це AI Analyst: саме його крок закриває ідеї всієї родини.
        const bot = arg ?? "ai";
        if (!isAiBot(bot)) return;
        return this.runPick(desk, ds, now, bot);
      }
      case "cleanup":
        return this.cleanup(now);
      case "context":
        return this.refreshContext(now);
    }
  }

  /** Підсумок циклу: що зроблено, скільки запитів пішло на кожен крок. */
  private async finishPipeline(state: PipelineState): Promise<void> {
    await this.ctx.storage.delete(PIPELINE_KEY);
    const db = this.env.DB;
    const failed = state.log.filter((l) => l.error);
    const statements = [
      db
        .prepare("INSERT INTO runs (kind, started_at, status, duration_ms, detail, error) VALUES ('pipeline', ?, ?, ?, ?, ?)")
        .bind(
          new Date(state.startedAt).toISOString(),
          failed.length ? "error" : "ok",
          Date.now() - state.startedAt,
          JSON.stringify({ steps: state.log }),
          failed.length ? failed.map((l) => `${l.step}: ${l.error}`).join("; ").slice(0, 2000) : null,
        ),
    ];
    for (const [desk, ds] of Object.entries(state.desks)) {
      if (!ds?.signals) continue;
      statements.push(
        db
          .prepare("INSERT INTO runs (kind, desk, started_at, status, duration_ms, candidates, detail, error) VALUES ('signals', ?, ?, 'ok', ?, ?, ?, NULL)")
          .bind(desk, new Date(state.startedAt).toISOString(), Date.now() - state.startedAt, ds.signals.reviewed, JSON.stringify(ds.signals)),
      );
    }
    await db.batch(statements);
  }

  /** Пробне сповіщення на всі підписки й у Telegram. */
  async pushTest(): Promise<PushOutcome> {
    return this.push({ title: "Асистент трейдера", body: "Сповіщення працюють.", url: "/", tag: "test" });
  }

  /** Ручний запуск циклу з API. Результат з'являється за хвилину: кроки йдуть через будильник. */
  async scanNow(): Promise<{ queued: boolean; steps?: string[] }> {
    return this.startPipeline(Date.now());
  }

  private marketCache = new Map<Desk, { source: string; market: MarketData }>();
  private candleStorage: SqlCandleStorage | null = null;

  /**
   * Джерело ринкових даних режиму. Крипто: за settings.market_source binance, bybit або auto
   * (Binance, а якщо він відмовляє за локацією, то Bybit до перезапуску рушія).
   * Акції: лише Bybit, лінійні контракти на акції та ETF США.
   * Свічки йдуть через кеш у сховищі рушія (символи акцій і монет не перетинаються): біржа докачує лише нові.
   */
  private async market(desk: Desk = "crypto"): Promise<MarketData> {
    const source = desk === "stocks" ? "bybit" : await this.setting("market_source", "auto");
    const cached = this.marketCache.get(desk);
    if (cached?.source === source) return cached.market;
    const binance = () => new BinanceFutures(this.http);
    // Повтори після відмови Bybit за частотою лише з запасом до ліміту 50 запитів на крок.
    const bybit = () => new BybitLinear(this.http, undefined, undefined, () => this.requests < 40);
    const inner = source === "binance" ? binance() : source === "bybit" ? bybit() : new FailoverMarket(binance(), bybit());
    this.candleStorage ??= new SqlCandleStorage(this.ctx.storage.sql);
    const market = new CachedMarket(inner, this.candleStorage);
    this.marketCache.set(desk, { source, market });
    return market;
  }

  private universeCache: { at: number; symbols: string[] } | null = null;

  /**
   * Контракти Bybit на акції та ETF США, що зараз торгуються. Кеш на 6 годин і в сховищі рушія:
   * два запити до біржі не частіше ніж раз на 6 годин.
   */
  async stockSymbols(): Promise<string[]> {
    this.universeCache ??= (await this.ctx.storage.get<{ at: number; symbols: string[] }>("stock-universe")) ?? null;
    if (this.universeCache && Date.now() - this.universeCache.at < 6 * HOUR) return this.universeCache.symbols;
    const bybit = new BybitLinear(this.http);
    const [stocks, etfs] = await Promise.all([bybit.instruments("stock"), bybit.instruments("ETF")]);
    const symbols = [...new Set([...stocks, ...etfs])].sort();
    if (!symbols.length) throw new Error("Bybit не повернув жодного контракту на акції");
    this.universeCache = { at: Date.now(), symbols };
    await this.ctx.storage.put("stock-universe", this.universeCache);
    return symbols;
  }

  /** Частина скану: кілька інструментів, результат чекає в сховищі рушія на крок scan:<desk>:done. */
  private async scanPart(desk: Desk, ds: DeskState, index: number, startedAt: number): Promise<void> {
    let symbols = ds.symbols.slice(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE);
    let missing: string[] = [];
    if (desk === "stocks") {
      // Символ без контракту на Bybit не запитуємо: інакше біржа відповідає помилкою на кожну свічку.
      // Це помилка в налаштуваннях, а не збій скану: такий символ іде в попередження, а не в помилки.
      const universe = await this.stockSymbols().catch(() => null);
      if (universe) {
        const known = new Set(universe);
        missing = symbols.filter((s) => !known.has(s));
        symbols = symbols.filter((s) => known.has(s));
      }
    }
    const part: ChunkResult & { missing: string[] } = { ...(await scanChunk(await this.market(desk), symbols, startedAt)), missing };
    await this.ctx.storage.put(`scan-part:${desk}:${index}`, part);
  }

  /** Збирає частини скану: режим ринку, запис запуску й знімків у базу, денні ціни. */
  private async finishScan(desk: Desk, ds: DeskState, startedAt: number): Promise<void> {
    const db = this.env.DB;
    const keys = Array.from({ length: Math.ceil(ds.symbols.length / CHUNK_SIZE) }, (_, i) => `scan-part:${desk}:${i}`);
    const parts = await this.ctx.storage.get<ChunkResult & { missing?: string[] }>(keys);
    const snapshots: Snapshot[] = [];
    const errors: ChunkResult["errors"] = [];
    /** Символи зі списку, яких немає на біржі: попередження, скан через них не вважається невдалим. */
    const missing: string[] = [];
    for (const key of keys) {
      const part = parts.get(key);
      if (!part) {
        errors.push({ symbol: null, message: `частина скану ${key.split(":")[2]} не виконалась` });
        continue;
      }
      snapshots.push(...part.snapshots);
      missing.push(...(part.missing ?? []));
      // Збій фандингу повторюється в кожній частині: лишаємо один запис.
      for (const e of part.errors) if (e.symbol !== null || !errors.some((x) => x.message === e.message)) errors.push(e);
    }
    const market = marketFromSnapshots(snapshots, ds.leader);
    const source = (await this.market(desk)).name;
    const scanned = ds.symbols.length - missing.length;
    const failed = scanned <= 0 || snapshots.length < scanned;
    // symbols — скільки інструментів справді сканували; пропущені без контракту окремо в missing.
    const summary = { source, market, leader: ds.leader, symbols: scanned, snapshots: snapshots.length, errors, missing };
    const run = await db
      .prepare("INSERT INTO runs (kind, desk, started_at, status, duration_ms, detail, error) VALUES ('scan', ?, ?, ?, ?, ?, ?) RETURNING id")
      .bind(
        desk,
        new Date(startedAt).toISOString(),
        failed ? "error" : "ok",
        Date.now() - startedAt,
        JSON.stringify(summary),
        failed
          ? errors.map((e) => (e.symbol ? `${e.symbol}: ${e.message}` : e.message)).join("; ").slice(0, 2000) ||
              (missing.length ? `жодного символу зі списку немає на біржі: ${missing.join(", ")}` : "порожній список монет")
          : null,
      )
      .first<{ id: number }>();
    const runId = run!.id;
    // Кілька знімків одним запитом: менше звернень до бази за запуск (ліміт 100 параметрів на запит).
    const statements: D1PreparedStatement[] = [];
    for (let i = 0; i < snapshots.length; i += 30) {
      const rows = snapshots.slice(i, i + 30);
      statements.push(
        db
          .prepare(`INSERT INTO snapshots (run_id, symbol, features) VALUES ${rows.map(() => "(?, ?, ?)").join(", ")}`)
          .bind(...rows.flatMap((s) => [runId, s.symbol, JSON.stringify(s)])),
      );
    }
    if (statements.length) await db.batch(statements);
    await this.ctx.storage.delete(keys);
    ds.scan = { runId, market };
    await this.recordDailyPrices(desk, snapshots.map((s) => s.symbol)).catch((e) => console.error("денні ціни:", e));
  }

  /**
   * Денні закриття для порівняння з утриманням BTC. Щоразу пишемо останню закриту денну свічку;
   * якщо таблиця порожня, заповнюємо 120 днів історії. Свічки беруться з кешу, біржу не питаємо.
   */
  private async recordDailyPrices(desk: Desk, symbols: string[]): Promise<void> {
    const db = this.env.DB;
    // Історію заповнюємо, коли для орієнтира режиму ще немає жодного рядка: так і акції отримують свої 120 днів.
    const leader = await this.leader(desk);
    const empty = (await db.prepare("SELECT 1 AS x FROM prices_daily WHERE symbol = ? LIMIT 1").bind(leader).first()) === null;
    const market = await this.market(desk);
    const rows: [string, string, number][] = [];
    for (const symbol of symbols) {
      const daily = await market.candles(symbol, "1d", CANDLE_LIMIT);
      for (const d of daily.slice(empty ? -120 : -1)) rows.push([symbol, new Date(d.closeTime).toISOString().slice(0, 10), d.close]);
    }
    const statements: D1PreparedStatement[] = [];
    for (let i = 0; i < rows.length; i += 30) {
      const part = rows.slice(i, i + 30);
      statements.push(
        db.prepare(`INSERT OR IGNORE INTO prices_daily (symbol, date, close) VALUES ${part.map(() => "(?, ?, ?)").join(", ")}`).bind(...part.flat()),
      );
    }
    if (statements.length) await db.batch(statements);
  }

  private async watchlist(desk: Desk = "crypto"): Promise<string[]> {
    const key = deskKey(desk, "watchlist");
    const list = await this.setting<unknown>(key, []);
    if (!Array.isArray(list)) throw new Error(`settings.${key} має бути масивом`);
    return list.filter((s): s is string => typeof s === "string" && /^[A-Z0-9]{2,20}$/.test(s));
  }

  /** Орієнтир ринку режиму: BTC для крипто, налаштування stocks_benchmark для акцій. */
  private async leader(desk: Desk): Promise<string> {
    if (desk === "crypto") return CRYPTO_LEADER;
    const s = await this.setting<unknown>("stocks_benchmark", STOCKS_LEADER_DEFAULT);
    return typeof s === "string" && /^[A-Z0-9]{2,20}USDT$/.test(s) ? s : STOCKS_LEADER_DEFAULT;
  }

  private async deskEnabled(desk: Desk): Promise<boolean> {
    return desk === "crypto" || (await this.setting("stocks_enabled", "on")) !== "off";
  }

  /** Режими, які працюють у циклі: крипто завжди, акції — якщо не вимкнені. */
  private async activeDesks(): Promise<Desk[]> {
    return (await this.deskEnabled("stocks")) ? ["crypto", "stocks"] : ["crypto"];
  }

  /** Свічки для графіка в застосунку: з кешу рушія, біржа докачує лише нові. */
  async candles(symbol: string, timeframe: "15m" | "1h" | "4h" | "1d", limit: number, desk: Desk = "crypto"): Promise<Candle[]> {
    if (!/^[A-Z0-9]{2,20}USDT$/.test(symbol)) throw new Error("невідомий символ");
    const n = Math.min(Math.max(Math.trunc(limit) || 96, 10), 300);
    return (await (await this.market(desk)).candles(symbol, timeframe, n)).slice(-n);
  }

  private accessKeysCache: { domain: string; keys: AccessJwk[]; at: number } | null = null;

  /** Публічні ключі команди Cloudflare Access для перевірки токенів у Worker. Кеш на 10 хв. */
  async accessKeys(teamDomain: string): Promise<AccessJwk[]> {
    if (!isTeamDomain(teamDomain)) throw new Error("ACCESS_TEAM_DOMAIN має бути <команда>.cloudflareaccess.com");
    const cached = this.accessKeysCache;
    if (cached && cached.domain === teamDomain && Date.now() - cached.at < 10 * 60_000) return cached.keys;
    const res = await this.http(`https://${teamDomain}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`ключі Access: HTTP ${res.status}`);
    const keys = ((await res.json()) as { keys?: AccessJwk[] }).keys ?? [];
    this.accessKeysCache = { domain: teamDomain, keys, at: Date.now() };
    return keys;
  }

  /** Перевірка: чи відповідають Binance і Claude API з дата-центру рушія. */
  async probe(): Promise<ProbeResult> {
    const started = Date.now();
    const at = new Date(started).toISOString();
    const targets = await Promise.all([
      this.check("binance-futures", "https://fapi.binance.com/fapi/v1/time"),
      this.check("binance-spot-data", "https://data-api.binance.vision/api/v3/time"),
      this.check("bybit-linear", "https://api.bybit.com/v5/market/time"),
      this.checkOpenRouter(),
    ]);
    const ok = targets.every((t) => t.ok);
    await this.env.DB.prepare(
      "INSERT INTO runs (kind, started_at, status, duration_ms, detail, error) VALUES (?, ?, ?, ?, ?, ?)",
    )
      .bind(
        "probe",
        at,
        ok ? "ok" : "error",
        Date.now() - started,
        JSON.stringify(targets),
        ok ? null : targets.filter((t) => !t.ok).map((t) => `${t.name}: ${t.status ?? t.note}`).join("; "),
      )
      .run();
    return { at, targets };
  }

  private async check(name: string, url: string): Promise<ProbeTarget> {
    const t0 = Date.now();
    try {
      const res = await this.http(url, { signal: AbortSignal.timeout(10_000) });
      await res.body?.cancel();
      return {
        name,
        ok: res.ok,
        status: res.status,
        ms: Date.now() - t0,
        note: res.status === 451 ? "заборонена локація" : undefined,
      };
    } catch (e) {
      return { name, ok: false, status: null, ms: Date.now() - t0, note: String(e) };
    }
  }

  /** OpenRouter: з ключем перевіряємо сам ключ, без ключа лише доступність каталогу моделей. */
  private async checkOpenRouter(): Promise<ProbeTarget> {
    const t0 = Date.now();
    const key = this.env.OPENROUTER_API_KEY;
    try {
      const res = await this.http(key ? `${OPENROUTER}/key` : `${OPENROUTER}/models`, {
        headers: key ? { authorization: `Bearer ${key}` } : {},
        signal: AbortSignal.timeout(10_000),
      });
      await res.body?.cancel();
      return {
        name: "openrouter",
        ok: res.ok,
        status: res.status,
        ms: Date.now() - t0,
        note: key ? (res.status === 401 ? "ключ не прийнято" : undefined) : "ключ не задано, перевірено лише доступність",
      };
    } catch (e) {
      return { name: "openrouter", ok: false, status: null, ms: Date.now() - t0, note: String(e) };
    }
  }

  // ── Налаштування ─────────────────────────────────────────────────────────

  private settingsCache: { at: number; values: Map<string, unknown> } | null = null;

  /**
   * Усі налаштування одним запитом і кеш: на безкоштовному плані за один запуск можна не більше
   * 50 звернень до бази, а на добу — 5 млн прочитаних рядків на весь рахунок.
   *
   * Кеш тримається хвилину, а не 5 секунд, як було: читань цієї таблиці виходило 3 496 на добу по 287 рядків
   * (1.0 млн рядків, п'ята частина добового ліміту), бо майже кожен крок циклу читав її наново. Зміна
   * налаштування доходить до рушія протягом хвилини — цикл іде раз на годину, тож це нічого не змінює.
   */
  private async settingsMap(): Promise<Map<string, unknown>> {
    if (this.settingsCache && Date.now() - this.settingsCache.at < SETTINGS_TTL_MS) return this.settingsCache.values;
    const rows = await this.env.DB.prepare("SELECT key, value FROM settings").all<{ key: string; value: string }>();
    const values = new Map<string, unknown>();
    for (const r of rows.results) {
      try {
        values.set(r.key, JSON.parse(r.value));
      } catch {
        // Пошкоджене значення: візьметься значення за замовчуванням.
      }
    }
    this.settingsCache = { at: Date.now(), values };
    return values;
  }

  private async setting<T>(key: string, fallback: T): Promise<T> {
    const value = (await this.settingsMap()).get(key);
    return value === undefined ? fallback : (value as T);
  }

  /**
   * Кілька ключів замість усієї таблиці. Швидкий Cron будиться кожні 2 хвилини й здебільшого одразу виходить,
   * тож читати заради двох прапорців усі 287 рядків налаштувань (207 тис. рядків на добу) немає за що.
   */
  private async settingsSome(keys: string[]): Promise<Record<string, unknown>> {
    if (this.settingsCache && Date.now() - this.settingsCache.at < SETTINGS_TTL_MS) {
      const cached = this.settingsCache.values;
      return Object.fromEntries(keys.map((k) => [k, cached.get(k)]));
    }
    // Тут ключів завжди два-три. Якби їх стало більше ста, запит відмовився б: межа D1 — 100
    // змінних на запит (див. `settingsRead.ts`, через це 28.12 лягли «Боти» й «Трейдінг»).
    const rows = await this.env.DB.prepare(`SELECT key, value FROM settings WHERE key IN (${keys.map(() => "?").join(",")})`)
      .bind(...keys)
      .all<{ key: string; value: string }>();
    const values: Record<string, unknown> = {};
    for (const r of rows.results) {
      try {
        values[r.key] = JSON.parse(r.value);
      } catch {
        // Пошкоджене значення: візьметься значення за замовчуванням.
      }
    }
    return values;
  }

  private async logRun(kind: string, started: number, detail: unknown, error: string | null, desk: Desk | null = null): Promise<void> {
    await this.env.DB.prepare(
      "INSERT INTO runs (kind, desk, started_at, status, duration_ms, detail, error) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(kind, desk, new Date(started).toISOString(), error ? "error" : "ok", Date.now() - started, JSON.stringify(detail), error?.slice(0, 2000) ?? null)
      .run();
  }

  // ── Модель ───────────────────────────────────────────────────────────────

  /** Підміняється в тестах; у роботі це OpenRouter. */
  protected transport(): Transport {
    if (!this.env.OPENROUTER_API_KEY) throw new LlmError("OPENROUTER_API_KEY не задано");
    return openRouterTransport(this.env.OPENROUTER_API_KEY, this.env.APP_ORIGIN || undefined, this.http);
  }

  private async aiConfig(): Promise<AiConfig> {
    return aiFromSettings(Object.fromEntries(await this.settingsMap()));
  }

  private async spentThisMonth(): Promise<number> {
    const row = await this.env.DB.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS spent FROM llm_calls WHERE ts >= ?")
      .bind(monthStart(Date.now()))
      .first<{ spent: number }>();
    return row?.spent ?? 0;
  }

  /**
   * Єдиний шлях до моделі: стеля місячних витрат перевіряється перед викликом,
   * кожен виклик пишеться в llm_calls. Модель, рівень міркування й ліміт беруться з налаштувань агента.
   * null, якщо стеля не дозволяє цей конвеєр.
   */
  private async llm(
    pipeline: Exclude<Pipeline, "test">,
    req: { system: string; user: string; schema: Record<string, unknown> },
  ): Promise<{ data: unknown; model: string; costUsd: number } | null> {
    const ai = await this.aiConfig();
    const decision = decideModel(pipeline, await this.spentThisMonth(), ai);
    if (!decision.allowed) return null;
    const res = await this.call(pipeline, decision.agent, ai, req);
    return { data: JSON.parse(res.text) as unknown, model: res.model, costUsd: res.cost };
  }

  /** Виклик і запис у llm_calls. Вартість: від OpenRouter, інакше за ціною з каталогу. */
  private async call(pipeline: Pipeline, agent: AgentConfig, ai: AiConfig, req: { system: string; user: string; schema: Record<string, unknown> }) {
    const t0 = Date.now();
    const res = await this.transport()({
      ...req,
      model: agent.model,
      fallback: agent.fallback,
      effort: agent.effort,
      maxTokens: agent.maxTokens,
      dataCollection: ai.dataCollection,
    });
    const price = res.costUsd === null ? ((await this.models().catch(() => [] as ModelInfo[])).find((m) => m.id === res.model) ?? null) : null;
    const cost = costUsd(res.costUsd, res.usage, price);
    const latencyMs = Date.now() - t0;
    await this.env.DB.prepare(
      "INSERT INTO llm_calls (ts, pipeline, model, tokens_in, tokens_out, cost_usd, latency_ms) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(new Date(t0).toISOString(), pipeline, res.model, res.usage.inputTokens, res.usage.outputTokens, cost, latencyMs)
      .run();
    return { ...res, cost, latencyMs };
  }

  private modelsCache: { at: number; models: ModelInfo[] } | null = null;

  /** Каталог моделей OpenRouter із підтримкою JSON-схеми. Кеш на 6 годин. */
  async models(): Promise<ModelInfo[]> {
    // Стиснутий каталог живе й у сховищі рушія: великий файл OpenRouter розбирається не частіше ніж раз на 6 годин,
    // навіть якщо рушій перезапускався (безкоштовний план дає 10 мс процесора на запуск).
    this.modelsCache ??= (await this.ctx.storage.get<{ at: number; models: ModelInfo[] }>("models")) ?? null;
    if (this.modelsCache && Date.now() - this.modelsCache.at < 6 * HOUR) return this.modelsCache.models;
    const res = await this.http(`${OPENROUTER}/models`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`каталог моделей OpenRouter: HTTP ${res.status}`);
    const models = compactModels(((await res.json()) as { data?: Parameters<typeof compactModels>[0] }).data ?? []);
    this.modelsCache = { at: Date.now(), models };
    await this.ctx.storage.put("models", this.modelsCache);
    return models;
  }

  /** Стан ключа OpenRouter: використано, ліміт. null, якщо ключа немає. */
  async keyInfo(): Promise<KeyInfo | null> {
    const key = this.env.OPENROUTER_API_KEY;
    if (!key) return null;
    const res = await this.http(`${OPENROUTER}/key`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(res.status === 401 ? "OpenRouter не прийняв ключ" : `OpenRouter: HTTP ${res.status}`);
    return parseKeyInfo(await res.json());
  }

  /**
   * Пробний виклик агента з поточними (або переданими з форми) налаштуваннями: чи відповідає модель JSON за схемою.
   * Теж під стелею витрат і теж пишеться в llm_calls.
   */
  async testAgent(
    id: AgentId,
    override?: AgentConfig,
  ): Promise<{ ok: boolean; model?: string; latencyMs?: number; costUsd?: number; error?: string }> {
    if (!AGENTS.some((a) => a.id === id)) return { ok: false, error: "невідомий агент" };
    const ai = await this.aiConfig();
    if ((await this.spentThisMonth()) >= ai.budgetUsd) return { ok: false, error: `стелю $${ai.budgetUsd} вичерпано` };
    try {
      const res = await this.call("test", override ?? ai.agents[id], ai, {
        system: "Ти перевіряєш з'єднання. Поверни JSON за схемою: ok = true, echo = слово з поля word у вхідних даних.",
        user: JSON.stringify({ word: "ping" }),
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "echo"],
          properties: { ok: { type: "boolean" }, echo: { type: "string" } },
        },
      });
      const data = JSON.parse(res.text) as { ok?: unknown };
      const ok = data.ok === true;
      return { ok, model: res.model, latencyMs: res.latencyMs, costUsd: res.cost, ...(ok ? {} : { error: "модель відповіла не за схемою" }) };
    } catch (e) {
      return { ok: false, error: e instanceof LlmError ? e.message : String(e) };
    }
  }

  // ── Новини ───────────────────────────────────────────────────────────────

  /** Нові заголовки зі стрічок у news, потім сортувальник перетворює їх на поля. */
  private async runNews(now: number, desk: Desk = "crypto"): Promise<void> {
    const started = Date.now();
    const errors: string[] = [];
    const feeds = (await this.setting<{ source: string; url: string }[]>(deskKey(desk, "news_feeds"), [])).filter(
      (f) => typeof f?.source === "string" && typeof f?.url === "string" && f.url.startsWith("https://"),
    );
    // Стрічка, що відмовила, йде на паузу, яка подвоюється: coindesk віддавав 429 кожні півгодини сім діб поспіль,
    // і кожен такий цикл витрачав запит намарно й писав червоний рядок у журнал.
    const paused = (await this.ctx.storage.get<FeedPauses>(feedPauseKey(desk))) ?? {};
    let pausesChanged = false;
    const { due, waiting } = splitFeeds(feeds, paused, now);
    let added = 0;
    await Promise.all(
      due.map(async (feed) => {
        try {
          const res = await this.http(feed.url, {
            headers: { accept: "application/rss+xml, application/atom+xml, application/xml, text/xml" },
            signal: AbortSignal.timeout(10_000),
          });
          if (!res.ok) {
            await res.body?.cancel();
            throw new Error(`HTTP ${res.status}`);
          }
          const items = parseFeed((await res.text()).slice(0, 2_000_000), 30).filter(
            (i) => i.ts === null || (i.ts >= now - 24 * HOUR && i.ts <= now + HOUR),
          );
          if (!items.length) return;
          const insert = this.env.DB.prepare(
            "INSERT OR IGNORE INTO news (desk, ts, source, url, title, hash) VALUES (?, ?, ?, ?, ?, ?)",
          );
          const results = await this.env.DB.batch(
            await Promise.all(
              items.map(async (i) =>
                insert.bind(desk, new Date(i.ts ?? now).toISOString(), feed.source.slice(0, 40), i.url, i.title, await newsHash(i.url)),
              ),
            ),
          );
          added += results.reduce((n, r) => n + (r.meta.changes ?? 0), 0);
        } catch (e) {
          errors.push(`${feed.source}: ${String(e)}`);
          paused[feed.source] = nextPause(paused[feed.source], now);
          pausesChanged = true;
        }
      }),
    );
    // Стрічка без свіжих новин виходить раніше (`return`), тож пауза з неї знімається аж тут.
    for (const feed of due) {
      if (!errors.some((e) => e.startsWith(`${feed.source}: `)) && paused[feed.source]) {
        delete paused[feed.source];
        pausesChanged = true;
      }
    }
    if (pausesChanged) await this.ctx.storage.put(feedPauseKey(desk), paused);
    const feedErrors = errors.length;

    let triaged = 0;
    let skipped: string | null = null;
    try {
      const pending = await this.env.DB.prepare(
        "SELECT id, source, title FROM news WHERE desk = ? AND relevance IS NULL AND ts >= ? ORDER BY ts DESC LIMIT 40",
      )
        .bind(desk, new Date(now - 24 * HOUR).toISOString())
        .all<TriageInput>();
      if (pending.results.length) {
        const leader = await this.leader(desk);
        const list = await this.watchlist(desk);
        const symbols = desk === "stocks" && !list.includes(leader) ? [leader, ...list] : list;
        const categories = categoriesFor(desk);
        const res = await this.llm("news", {
          system: triageSystem(desk),
          user: triageUser(pending.results),
          schema: triageSchema(symbols, categories),
        });
        if (!res) skipped = "стелю витрат вичерпано";
        else {
          const rows = sanitizeTriage(res.data, pending.results, symbols, categories);
          const update = this.env.DB.prepare(
            "UPDATE news SET relevance = ?, impact = ?, sentiment = ?, symbols = ?, category = ? WHERE id = ?",
          );
          if (rows.length) {
            await this.env.DB.batch(
              rows.map((r) => update.bind(r.relevance, r.impact, r.sentiment, JSON.stringify(r.symbols), r.category, r.id)),
            );
          }
          triaged = rows.length;
        }
      }
    } catch (e) {
      errors.push(`сортувальник: ${String(e)}`);
    }
    // Червоним крок стає, лише коли не лишилось жодної робочої стрічки або впав сортувальник: доти відмова однієї
    // стрічки видно в detail.errors, але цикл вважається вдалим — інакше постійний 429 ховав би справжні поломки.
    const dead = due.length > 0 && feedErrors === due.length;
    const fatal = errors.length > feedErrors || dead ? errors.join("; ") : null;
    await this.logRun("news", started, { feeds: feeds.length, tried: due.length, waiting, added, triaged, skipped, errors }, fatal, desk);
    if (fatal && !added && !triaged) throw new Error(fatal);
  }

  // ── Сигнали ──────────────────────────────────────────────────────────────

  /**
   * Супровід відкритих сигналів, потім пошук нових сетапів на свіжій свічці 4h.
   * Кандидати, що пройшли фільтр, стають окремими кроками review: так виклики моделей
   * не збираються в один запуск і не впираються в його ліміти.
   */
  private async runSignals(state: PipelineState, desk: Desk, ds: DeskState, now: number): Promise<void> {
    const summary: SignalsSummary = { updated: 0, detection: false, detected: 0, filtered: {}, reviewed: 0, published: 0, rejected: 0, notes: [] };
    ds.signals = summary;
    summary.updated = await this.trackSignals(now, desk, ds);
    // Сигнали вимкнені: відкриті доводимо до виходу, нових не шукаємо — ні кандидатів, ні викликів моделі.
    if ((await this.setting("signals_enabled", "on")) === "off") {
      summary.notes.push("сигнали вимкнені: нові сетапи не шукались");
      return;
    }
    if (!ds.scan) {
      summary.notes.push("скан не вдався: нові сетапи не шукались");
      return;
    }
    ds.candidates = await this.findCandidates(now, desk, ds.scan, summary);
    state.steps.unshift(...ds.candidates.map((_, i) => `review:${desk}:${i}`));
  }

  /** Стоп, вихід за каналом або закриття за часом для кожного відкритого сигналу режиму. Повертає кількість змін. */
  private async trackSignals(now: number, desk: Desk, ds: DeskState): Promise<number> {
    const db = this.env.DB;
    const open = await db
      .prepare("SELECT id, created_at, symbol, side, setup, entry_low, entry_high, stop, tp1, tp2, rr, status, expires_at, hit FROM signals WHERE desk = ? AND status IN ('pending', 'active') ORDER BY id")
      .bind(desk)
      .all<SignalRow>();
    const maxHoldMs = (await this.setting("signal_max_hold_hours", 120)) * HOUR;
    const fees: Fees = { makerPct: await this.setting("fee_maker_pct", 0.02), takerPct: await this.setting("fee_taker_pct", 0.05) };
    let updated = 0;
    const market = await this.market(desk);
    for (const sig of open.results) {
      // Свічки з кешу: якщо монета в списку, скан їх щойно оновив, і біржу не питаємо.
      const [h1, h4] = await Promise.all([market.candles(sig.symbol, "1h", CANDLE_LIMIT), market.candles(sig.symbol, "4h", CANDLE_LIMIT)]);
      const res = replay({ side: sig.side, entry: sig.entry_low, stop: sig.stop, createdAt: Date.parse(sig.created_at) }, h1, h4, maxHoldMs);
      const known = await db.prepare("SELECT type FROM signal_events WHERE signal_id = ?").bind(sig.id).all<{ type: string }>();
      const have = new Set(known.results.map((e) => e.type));
      const fresh = res.events.filter((e) => !have.has(e.type));
      if (!fresh.length && res.status === sig.status && res.hit === sig.hit) continue;
      updated++;
      const insert = db.prepare("INSERT INTO signal_events (signal_id, ts, type, price) VALUES (?, ?, ?, ?)");
      await db.batch([
        ...fresh.map((e) => insert.bind(sig.id, new Date(e.ts).toISOString(), e.type, e.price)),
        db
          .prepare("UPDATE signals SET status = ?, result_r = ?, fee_r = ?, resolved_at = ?, hit = ? WHERE id = ?")
          .bind(
            res.status,
            res.resultR,
            res.resolvedAt === null ? null : feeR(res.entry, sig.stop, res.exits, fees),
            res.resolvedAt === null ? null : new Date(res.resolvedAt).toISOString(),
            res.hit,
            sig.id,
          ),
      ]);
      const name = `${coin(sig.symbol)} ${SIDE_NAME[sig.side]}`;
      const signed = (r: number | null) => (r === null ? "" : `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r)}R`);
      // Про вхід сповіщає сам сигнал: вхід за ринком у момент публікації.
      const text: Partial<Record<EventType, [title: string, body: string]>> = {
        stop: [`Стоп: ${name}`, `Ціна дійшла до стопа ${sig.stop}. Результат ${signed(res.resultR)}.`],
        exit: [`Вихід: ${name}`, `Свічка 4h закрилась за каналом ${EXIT_BARS} свічок: закрий позицію. Результат ${signed(res.resultR)}.`],
        timeout: [`Закрито за часом: ${name}`, `Позиція відкрита найдовший дозволений час. Результат ${signed(res.resultR)}.`],
      };
      // Якщо за один запуск сталося кілька подій, сповіщаємо лише про останню.
      const lastEvent = [...fresh].reverse().find((e) => text[e.type]);
      if (lastEvent) {
        const [title, body] = text[lastEvent.type]!;
        await this.signalPush(sig.id, { title: deskTitle(desk, title), body, url: deskUrl(desk, `/?signal=${sig.id}`), tag: `signal-${sig.id}` }, now, "position");
      }
    }
    await this.trackShadows(now, maxHoldMs, fees, desk, ds);
    return updated;
  }

  /**
   * Тіньовий супровід відхилених моделлю кандидатів: ті самі правила, але без подій і сповіщень.
   * shadow_r зберігається вже після комісій. Потрібен, щоб калібрувати оцінки й бачити, що відсіяв скептик.
   */
  private async trackShadows(now: number, maxHoldMs: number, fees: Fees, desk: Desk, ds: DeskState): Promise<void> {
    const db = this.env.DB;
    const rows = await db
      .prepare(
        `SELECT id, created_at, symbol, side, entry_low, entry_high, stop, tp1, tp2, expires_at FROM signals
         WHERE desk = ? AND status = 'rejected' AND (shadow_status IS NULL OR shadow_status IN ('pending', 'active')) AND created_at >= ?`,
      )
      .bind(desk, new Date(now - maxHoldMs - 24 * HOUR).toISOString())
      .all<SignalRow>();
    const update = db.prepare("UPDATE signals SET shadow_status = ?, shadow_r = ?, shadow_hit = ? WHERE id = ?");
    const statements: D1PreparedStatement[] = [];
    const market = await this.market(desk);
    const watched = new Set(ds.symbols);
    for (const sig of rows.results) {
      // Тінь ведемо лише для монет зі списку: їхні свічки вже в кеші, зайвих запитів до біржі немає.
      if (!watched.has(sig.symbol)) continue;
      const [h1, h4] = await Promise.all([market.candles(sig.symbol, "1h", CANDLE_LIMIT), market.candles(sig.symbol, "4h", CANDLE_LIMIT)]);
      const res = replay({ side: sig.side, entry: sig.entry_low, stop: sig.stop, createdAt: Date.parse(sig.created_at) }, h1, h4, maxHoldMs);
      const shadowR = res.resultR === null ? null : Number((res.resultR - feeR(res.entry, sig.stop, res.exits, fees)).toFixed(3));
      statements.push(update.bind(res.status, shadowR, res.hit, sig.id));
    }
    if (statements.length) await db.batch(statements);
  }

  /**
   * Детектори → фільтр. Повертає кандидатів для моделі; самі виклики аналітика і скептика
   * йдуть окремими кроками review, по одному кандидату на запуск.
   */
  private async findCandidates(now: number, desk: Desk, scan: { runId: number; market: MarketRegime }, summary: SignalsSummary): Promise<Candidate[]> {
    const db = this.env.DB;
    const rows = await db.prepare("SELECT features FROM snapshots WHERE run_id = ?").bind(scan.runId).all<{ features: string }>();
    const snapshots = rows.results.map((r) => JSON.parse(r.features) as Snapshot);
    // Сетап шукаємо лише на свічці 4h, що закрилась щойно: наступні скани до закриття нової свічки його не шукають.
    const fresh = snapshots.filter((s) => now - Date.parse(s.tf["4h"].closedAt) <= 20 * 60_000);
    // Акції: вхід за ринком має сенс лише в основну сесію, поза нею контракт малоліквідний і ціна стоїть.
    if (fresh.length && desk === "stocks" && !usSessionOpen(now)) {
      summary.notes.push("фондовий ринок США закритий: нові сетапи не шукались");
      return [];
    }
    summary.detection = fresh.length > 0;
    if (!fresh.length) return [];

    const [minStopPct, maxActive, blackout, macro, cooldown, perScan] = await Promise.all([
      this.setting("min_stop_pct", 1),
      this.setting("max_active_signals", 10),
      this.setting("macro_blackout_hours", 2),
      this.setting<unknown>("macro_events", []),
      this.setting("signal_cooldown_hours", 6),
      this.setting("max_candidates_per_scan", 5),
    ]);
    // Ліміт відкритих сигналів рахується окремо для кожного режиму.
    const [open, recent] = await Promise.all([
      db.prepare("SELECT symbol FROM signals WHERE desk = ? AND status IN ('pending', 'active')").bind(desk).all<{ symbol: string }>(),
      db
        .prepare("SELECT symbol, setup, side FROM signals WHERE desk = ? AND created_at >= ?")
        .bind(desk, new Date(now - cooldown * HOUR).toISOString())
        .all<Pick<Candidate, "symbol" | "setup" | "side">>(),
    ]);
    const openSymbols = new Set(open.results.map((r) => r.symbol));
    const recentKeys = new Set(recent.results.map(candidateKey));
    const toMacro = minutesToMacro(macro, now);
    const market = await this.market(desk);

    const passed: Candidate[] = [];
    for (const snap of fresh) {
      // Свічки з кешу: скан щойно їх оновив, біржу не питаємо.
      const h4 = await market.candles(snap.symbol, "4h", CANDLE_LIMIT);
      for (const candidate of detect(snap.symbol, h4)) {
        summary.detected++;
        const reason = reject(candidate, {
          minStopPct,
          openSymbols,
          recent: recentKeys,
          minutesToMacro: toMacro,
          macroBlackoutHours: blackout,
          openCount: open.results.length,
          maxActive,
        });
        if (reason) summary.filtered[reason] = (summary.filtered[reason] ?? 0) + 1;
        else passed.push(candidate);
      }
    }
    // Один кандидат на монету, спершу найсильніші пробої; до моделі йде обмежена кількість за скан. Так само рахує бектест.
    return shortlist(passed, perScan);
  }

  /** Аналітик → скептик → публікація для одного кандидата. Окремий крок циклу. */
  private async reviewCandidate(state: PipelineState, desk: Desk, ds: DeskState, index: number, now: number): Promise<void> {
    const candidate = ds.candidates?.[index];
    const summary = ds.signals;
    const scan = ds.scan;
    if (!candidate || !summary || !scan) return;
    const db = this.env.DB;
    const [maxActive, macro, threshold, maxHold] = await Promise.all([
      this.setting("max_active_signals", 10),
      this.setting<unknown>("macro_events", []),
      this.setting("skeptic_threshold", 0.45),
      this.setting("signal_max_hold_hours", 120),
    ]);
    // Попередні кроки могли вже опублікувати сигнали: ліміт перевіряється заново.
    const open = await db.prepare("SELECT symbol FROM signals WHERE desk = ? AND status IN ('pending', 'active')").bind(desk).all<{ symbol: string }>();
    if (open.results.length >= maxActive || open.results.some((r) => r.symbol === candidate.symbol)) {
      const reason: Rejection = open.results.length >= maxActive ? "max_active" : "duplicate";
      summary.filtered[reason] = (summary.filtered[reason] ?? 0) + 1;
      return;
    }
    try {
      const snaps = await db
        .prepare("SELECT id, symbol, features FROM snapshots WHERE run_id = ? AND symbol IN (?, ?)")
        .bind(scan.runId, candidate.symbol, ds.leader)
        .all<{ id: number; symbol: string; features: string }>();
      const own = snaps.results.find((r) => r.symbol === candidate.symbol);
      if (!own) throw new Error("немає знімка інструмента");
      const btcRow = snaps.results.find((r) => r.symbol === ds.leader);
      const playbook = await this.playbook();
      const newsRows = await db
        .prepare("SELECT ts, category, impact, sentiment, symbols, relevance FROM news WHERE desk = ? AND ts >= ? AND relevance >= 0.4 ORDER BY relevance DESC, ts DESC LIMIT 30")
        .bind(desk, new Date(now - 12 * HOUR).toISOString())
        .all<{ ts: string; category: string; impact: string; sentiment: string; symbols: string; relevance: number }>();
      const news: NewsField[] = newsRows.results.map((n) => ({
        category: n.category,
        impact: n.impact,
        sentiment: n.sentiment,
        symbols: JSON.parse(n.symbols || "[]") as string[],
        relevance: n.relevance,
        age_hours: Math.round(((now - Date.parse(n.ts)) / HOUR) * 10) / 10,
      }));
      const toMacro = minutesToMacro(macro, now);
      const user = JSON.stringify(
        reviewInput({
          candidate,
          rule: playbook.rules[candidate.setup] ?? PLAYBOOK_DEFAULT[candidate.setup],
          snapshot: JSON.parse(own.features) as Snapshot,
          btc: btcRow ? (JSON.parse(btcRow.features) as Snapshot) : null,
          market: scan.market,
          news: news.filter((n) => n.symbols.includes(candidate.symbol) || n.symbols.includes("MARKET")).slice(0, 6),
          minutesToMacro: toMacro,
        }),
      );
      const stopReviews = () => {
        summary.notes.push("стелю витрат вичерпано: нові сигнали не публікуються");
        state.steps = state.steps.filter((s) => !s.startsWith("review:"));
      };
      const first = await this.llm("analyst", { user, system: forDesk(ANALYST_SYSTEM, desk, ds.leader), schema: ANALYST_SCHEMA });
      if (!first) return stopReviews();
      summary.reviewed++;
      const analyst = sanitizeAnalyst(first.data);
      // Скептик працює окремим викликом і не бачить відповіді аналітика.
      let skeptic: SkepticView | null = null;
      if (analyst.verdict === "take") {
        const second = await this.llm("skeptic", { user, system: forDesk(SKEPTIC_SYSTEM, desk, ds.leader), schema: SKEPTIC_SCHEMA });
        if (!second) return stopReviews();
        skeptic = sanitizeSkeptic(second.data);
      }
      const decision = decide(analyst, skeptic, threshold);
      const reasoning: Reasoning = { v: 1, facts: candidate.facts, analyst, skeptic, rejectedBy: decision.publish ? null : decision.by };
      const createdAt = new Date(now).toISOString();
      const row = await db
        .prepare(
          `INSERT INTO signals (desk, created_at, symbol, side, setup, entry_low, entry_high, stop, tp1, tp2, rr, p_analyst, p_skeptic,
             status, expires_at, resolved_at, reasoning, snapshot_id, playbook_version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        )
        .bind(
          desk, createdAt, candidate.symbol, candidate.side, candidate.setup, candidate.entry, candidate.entry, candidate.stop,
          null, null, null, analyst.probability, skeptic?.probability ?? null,
          decision.publish ? "active" : "rejected", new Date(now + maxHold * HOUR).toISOString(), decision.publish ? null : createdAt,
          JSON.stringify(reasoning), own.id, playbook.version,
        )
        .first<{ id: number }>();
      if (!decision.publish) {
        summary.rejected++;
        return;
      }
      summary.published++;
      await this.signalPush(row!.id, await this.signalMessage(row!.id, candidate, desk), now);
    } catch (e) {
      summary.notes.push(`${candidate.symbol} ${candidate.setup}: ${String(e)}`);
    }
  }

  /** Текст сповіщення про новий сигнал. Розмір позиції рахує код від ризику на угоду. */
  private async signalMessage(id: number, c: Candidate, desk: Desk = "crypto"): Promise<PushMessage> {
    const [deposit, riskPct] = await Promise.all([this.setting<number | null>("deposit_usd", null), this.setting("risk_per_trade_pct", 0.5)]);
    const size = deposit ? positionSize(deposit, riskPct, c.entry, c.stop) : null;
    return {
      title: deskTitle(desk, `Сигнал: ${coin(c.symbol)} ${SIDE_NAME[c.side]}`),
      body:
        `${SETUP_NAME[c.setup]} · вхід за ринком біля ${c.entry} · стоп ${c.stop} (${stopDistancePct(c.entry, c.stop).toFixed(1)}%) · ` +
        `вихід: закриття 4h за каналом ${EXIT_BARS} свічок` +
        (size ? ` · розмір $${Math.round(size.notionalUsd)}` : ""),
      url: deskUrl(desk, `/?signal=${id}`),
      tag: `signal-${id}`,
    };
  }

  /** Активні правила сетапів. Першу версію рушій кладе в базу сам; наступні вмикає людина. */
  private async playbook(): Promise<{ version: number; rules: Partial<Record<SetupId, string>> }> {
    const db = this.env.DB;
    const active = await db.prepare("SELECT version, content FROM playbook_versions WHERE active = 1 ORDER BY version DESC LIMIT 1").first<{ version: number; content: string }>();
    if (active) {
      try {
        return { version: active.version, rules: JSON.parse(active.content) as Partial<Record<SetupId, string>> };
      } catch {
        return { version: active.version, rules: {} };
      }
    }
    const created = await db
      .prepare("INSERT INTO playbook_versions (created_at, content, active) VALUES (?, ?, 1) RETURNING version")
      .bind(new Date().toISOString(), JSON.stringify(PLAYBOOK_DEFAULT))
      .first<{ version: number }>();
    return { version: created!.version, rules: PLAYBOOK_DEFAULT };
  }

  /**
   * Сповіщення про сигнал.
   * - kind "signal" (новий сигнал): не в тихі години і не більше ліміту на місцеву добу. Надіслане лягає
   *   в signal_events подією push, за нею і рахується ліміт.
   * - kind "position" (стоп, вихід за каналом, закриття за часом): завжди, бо це команда закрити відкриту позицію,
   *   а іншого способу дізнатися про вихід немає. Пишеться подією push_position і ліміт не витрачає.
   */
  private async signalPush(signalId: number, message: PushMessage, now: number, kind: "signal" | "position" = "signal"): Promise<void> {
    if (kind === "position") {
      await this.push(message);
      await this.env.DB.prepare("INSERT INTO signal_events (signal_id, ts, type, price) VALUES (?, ?, 'push_position', NULL)")
        .bind(signalId, new Date(now).toISOString())
        .run();
      return;
    }
    const [timezone, quiet, limit] = await Promise.all([
      this.setting("timezone", "Europe/Kyiv"),
      this.setting<{ from?: string; to?: string } | null>("quiet_hours", null),
      this.setting("max_signal_pushes_per_day", 5),
    ]);
    const local = localTime(now, timezone);
    if (inQuietHours(local.minutes, quiet)) return;
    const dayStart = new Date(now - local.minutes * 60_000).toISOString();
    const sent = await this.env.DB.prepare("SELECT COUNT(*) AS n FROM signal_events WHERE type = 'push' AND ts >= ?").bind(dayStart).first<{ n: number }>();
    if ((sent?.n ?? 0) >= limit) return;
    await this.push(message);
    await this.env.DB.prepare("INSERT INTO signal_events (signal_id, ts, type, price) VALUES (?, ?, 'push', NULL)")
      .bind(signalId, new Date(now).toISOString())
      .run();
  }

  // ── Ідея скану ───────────────────────────────────────────────────────────

  /**
   * Щопів години одна ідея: код рахує бал технічного аналізу для кожної монети й напрямку, ціни входу,
   * стоп і ціль; агент «Ідея скану» вибирає один із кількох найкращих варіантів або жоден.
   * Без моделі (стеля витрат, збій) ідея лишається технічною. Спершу код закриває попередні ідеї за свічками.
   */
  private async runPick(desk: Desk, ds: DeskState, now: number, bot: AiBotId): Promise<void> {
    // Закриття відкритих ідей — спільне на всю родину, тож робить його лише крок AI Analyst, першого в циклі.
    if (bot === "ai") await this.resolvePicks(desk, ds, now);
    const values = Object.fromEntries(await this.settingsMap());
    if (!ds.scan || !aiEnabled(bot, values)) return;
    // Акції: ідея з входом за ринком має сенс лише в основну сесію США.
    if (desk === "stocks" && !usSessionOpen(now)) return;
    const scan = ds.scan;
    const db = this.env.DB;
    const rules = aiConfig(bot, values);
    const minStopPct = typeof values.min_stop_pct === "number" ? values.min_stop_pct : 1;
    const macro = values.macro_events ?? [];
    const rows = await db.prepare("SELECT symbol, features FROM snapshots WHERE run_id = ?").bind(scan.runId).all<{ symbol: string; features: string }>();
    const snapshots = new Map(rows.results.map((r) => [r.symbol, JSON.parse(r.features) as Snapshot]));
    // Інструмент з відкритою ідеєю цього ж бота (ще чекає входу або в позиції) не береться знову, поки та не закриється.
    // Ідеї інших ботів родини не заважають: вони ведуть власний облік на тих самих монетах.
    const busy = await db.prepare("SELECT DISTINCT symbol FROM picks WHERE desk = ? AND bot = ? AND status = 'open'").bind(desk, bot).all<{ symbol: string }>();
    const exclude = new Set(busy.results.map((r) => r.symbol));
    const all = [...snapshots.values()];
    const marketNow = rules.style === "short" ? shortMarket(all, ds.leader) : null;
    const options = rankPicks(all, scan.market, {
      minStopPct, exclude, leader: ds.leader, style: rules.style, stop: { tf: rules.stopTf, atr: rules.stopAtr },
      minRsi1h: rules.minRsi1h, targetR: rules.targetR, entry: rules.entry, regime: rules.regime, neutral: rules.neutral, minScore: rules.minScore,
    });
    if (!options.length) return;

    const newsRows = await db
      .prepare("SELECT ts, category, impact, sentiment, symbols, relevance FROM news WHERE desk = ? AND ts >= ? AND relevance >= 0.4 ORDER BY relevance DESC, ts DESC LIMIT 30")
      .bind(desk, new Date(now - 12 * HOUR).toISOString())
      .all<{ ts: string; category: string; impact: string; sentiment: string; symbols: string; relevance: number }>();
    const news: NewsField[] = newsRows.results.map((n) => ({
      category: n.category,
      impact: n.impact,
      sentiment: n.sentiment,
      symbols: JSON.parse(n.symbols || "[]") as string[],
      relevance: n.relevance,
      age_hours: Math.round(((now - Date.parse(n.ts)) / HOUR) * 10) / 10,
    }));

    let ai: PickAi | null = null;
    let model: string | null = null;
    let note: string | null = null;
    try {
      const input = pickInput({
        options,
        snapshots,
        btc: snapshots.get(ds.leader) ?? null,
        market: scan.market,
        news,
        horizonHours: rules.horizonHours,
        minutesToMacro: minutesToMacro(macro, now),
        style: rules.style,
        marketNow,
        minRsi1h: rules.minRsi1h,
      });
      const system = bot === "ai" ? PICK_SYSTEM : aiSystem(bot, rules);
      const res = await this.llm(bot === "ai" ? "pick" : bot, { system: forDesk(system, desk, ds.leader), user: JSON.stringify(input), schema: PICK_SCHEMA });
      if (!res) note = "стелю витрат вичерпано: лише технічний аналіз";
      else {
        ai = sanitizePick(res.data, options);
        model = res.model;
      }
    } catch (e) {
      note = `модель не відповіла: ${e instanceof LlmError ? e.message : String(e)}`.slice(0, 300);
    }
    const choice = choosePick(options, ai)!;
    const { option, levels } = choice;
    const body: PickBody = {
      v: 1, factors: option.factors, roomAtr: option.roomAtr, options, ai, note, market: scan.market,
      style: rules.style, marketNow, minRsi1h: rules.minRsi1h, rules,
    };
    await db
      .prepare(
        `INSERT INTO picks (desk, bot, created_at, run_id, symbol, side, entry_kind, price, entry, stop, target, score, verdict, probability, model, horizon_hours, is_repeat,
                            rules_version, pick_style, min_rsi_1h, body)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        desk, bot, new Date(now).toISOString(), scan.runId, option.symbol, option.side, choice.entryKind, option.price,
        levels.entry, levels.stop, levels.target, option.score, choice.verdict, ai && ai.choice >= 0 ? ai.probability : null,
        model, rules.horizonHours, 0, PICK_RULES_VERSION, rules.style, rules.minRsi1h, JSON.stringify(body),
      )
      .run();
  }

  /** Закриває відкриті ідеї: ціль, стоп, без входу або за часом. Свічки 1h з кешу. */
  private async resolvePicks(desk: Desk, ds: DeskState, now: number): Promise<void> {
    const db = this.env.DB;
    const open = await db
      .prepare("SELECT id, created_at, symbol, side, entry_kind, entry, stop, target, horizon_hours FROM picks WHERE desk = ? AND status = 'open' ORDER BY id LIMIT 400")
      .bind(desk)
      .all<{ id: number; created_at: string; symbol: string; side: "long" | "short"; entry_kind: "market" | "pullback"; entry: number; stop: number; target: number; horizon_hours: number }>();
    if (!open.results.length) return;
    const market = await this.market(desk);
    const watched = new Set(ds.symbols);
    const update = db.prepare("UPDATE picks SET status = ?, result_r = ?, hit = ?, filled_at = ?, resolved_at = ? WHERE id = ?");
    const statements: D1PreparedStatement[] = [];
    const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString());
    const bySymbol = new Map<string, typeof open.results>();
    for (const row of open.results) bySymbol.set(row.symbol, [...(bySymbol.get(row.symbol) ?? []), row]);
    for (const [symbol, list] of bySymbol) {
      // Монету прибрали зі списку: свічок у кеші немає, тож прострочені ідеї закриваються без результату.
      if (!watched.has(symbol)) {
        for (const p of list) {
          if (Date.parse(p.created_at) + p.horizon_hours * HOUR <= now) statements.push(update.bind("expired", null, null, null, new Date(now).toISOString(), p.id));
        }
        continue;
      }
      const h1 = await market.candles(symbol, "1h", CANDLE_LIMIT);
      for (const p of list) {
        const res = resolvePick(
          { side: p.side, entryKind: p.entry_kind, entry: p.entry, stop: p.stop, target: p.target, createdAt: Date.parse(p.created_at), horizonMs: p.horizon_hours * HOUR },
          h1,
          now,
        );
        // hit лишається null, поки вхід не виконався: там події +1R не було й бути не могло.
        if (res.status !== "open" || res.filledAt !== null)
          statements.push(update.bind(res.status, res.resultR, res.filledAt === null ? null : res.hit ? 1 : 0, iso(res.filledAt), iso(res.resolvedAt), p.id));
      }
    }
    if (statements.length) await db.batch(statements);
  }

  // ── Боти ─────────────────────────────────────────────────────────────────

  private botMarketCache: MarketData | null = null;

  /**
   * Свічки Bybit для ботів. Окремий простір у кеші рушія: скан крипто може брати свічки з Binance,
   * а ті самі символи двох бірж змішувати не можна.
   */
  private botMarket(): MarketData {
    this.botMarketCache ??= new CachedMarket(
      new BybitLinear(this.http, undefined, undefined, () => this.requests < 40),
      new SqlCandleStorage(this.ctx.storage.sql, "bybit:"),
    );
    return this.botMarketCache;
  }

  private async botCfg(id: TubeBotId): Promise<TubeConfig> {
    return tubeConfig(Object.fromEntries(await this.settingsMap()), id);
  }

  /** Скільки монет потрібно ботам зі свічками 1h («труби» і Volume Profile): найбільший список серед увімкнених. 0 — усі вимкнені. */
  private async botUniverseSize(): Promise<number> {
    const values = Object.fromEntries(await this.settingsMap());
    const vp = values[botEnabledKey("vp")] !== "off" ? profileConfig(values).topN : 0;
    const counter = COUNTER_BOT_IDS.filter((id) => values[botEnabledKey(id)] !== "off").map((id) => counterCfg(id, values).topN);
    return Math.max(0, vp, ...counter, ...TUBE_BOT_IDS.filter((id) => values[botEnabledKey(id)] !== "off").map((id) => tubeConfig(values, id).topN));
  }

  /** Скільки монет має бути у спільному списку: боти «труби» і Funding Carry (йому свічки не потрібні). */
  private async botUniverseNeed(): Promise<number> {
    const values = Object.fromEntries(await this.settingsMap());
    const carry = values[botEnabledKey("carry")] !== "off" ? carryConfig(values).topN : 0;
    // Trend Basket тримає позицію, поки монета у вдвічі ширшому списку.
    const trend = values[botEnabledKey("trend")] !== "off" ? trendConfig(values).topN * 2 : 0;
    // Бот подій бере свічки сам (лише для монет своїх подій), але список монет йому потрібен: подію поза ним він не торгує.
    const event = values[botEnabledKey("evt")] !== "off" ? eventConfig(values).topN : 0;
    // Бот стрибків сканує весь свій список щоцикла, але свічки 5m бере сам, тож у botUniverseSize не входить.
    const spike = values[botEnabledKey("spk")] !== "off" ? spikeConfig(values).topN : 0;
    return Math.max(await this.botUniverseSize(), carry, trend, event, spike);
  }

  /**
   * Кроки ботів: раз на годину (перший цикл нової години UTC). Список монет і свічки спільні для всіх ботів,
   * далі кожен бот має свій крок run. Вимкнений бот лише знімає ордери й доводить відкриті позиції до закриття.
   *
   * Бот подій — виняток: його крок ставить `startPipeline` після кроку новин і в кожному циклі, а не раз
   * на годину. Він нічого не ставить на закриття свічки 1h, зате читає щойно зібрані новини, тож іти
   * попереду них йому немає сенсу. У `due` він лишається лише для того, щоб спільний список монет
   * оновлювався й тоді, коли з ботів увімкнено самого його.
   */
  private async botSteps(now: number): Promise<string[]> {
    const hour = Math.floor(now / HOUR);
    const due: string[] = [];
    for (const id of BOT_IDS) {
      const last = await this.ctx.storage.get<number>(`bot-last:${id}`);
      if (last === undefined || Math.floor(last / HOUR) !== hour) due.push(id);
    }
    if (!due.length) return [];
    const size = await this.botUniverseSize();
    const need = await this.botUniverseNeed();
    const data = need ? ["bot:universe", ...Array.from({ length: Math.ceil(size / BOT_CHUNK) }, (_, i) => `bot:data:${i}`)] : [];
    return [...data, ...due.filter((id) => id !== "evt" && id !== "spk" && id !== "rts").map((id) => `bot:${id}:run`)];
  }

  /**
   * Кроки реальної торгівлі: по одному на бота, стан якого не off, і лише коли ввімкнено головний
   * вимикач. Ідуть у КОЖНОМУ циклі, а не раз на годину, і після кроків самих ботів: намір береться
   * з уже оновлених паперових таблиць, а відкриту позицію на біржі краще звіряти частіше — саме цей
   * крок переносить на неї підтягнутий стоп і закриває те, що бот уже закрив.
   */
  private async liveSteps(): Promise<string[]> {
    const values = Object.fromEntries(await this.settingsMap());
    if (values[LIVE_ENABLED_KEY] !== "on") return [];
    return LIVE_BOT_IDS.filter((id) => liveConfig(id, values).status !== "off").map((id) => `live:${id}`);
  }

  private async runBotStep(step: string, now: number): Promise<void> {
    const [, a, b] = step.split(":");
    if (a === "universe") return this.botUniverse(now);
    if (a === "data") return this.botData(Number(b), now);
    if (isChannelBot(a) && b === "run") return this.channelRun(a, now);
    if (a === "carry" && b === "run") return this.carryRun(now);
    if (a === "trend" && b === "run") return this.trendRun(now);
    if (a === "vp" && b === "run") return this.profileRun(now);
    if (isCounterBot(a) && b === "run") return this.counterRun(a, now);
    if (a === "evt" && b === "run") return this.eventRun(now);
    if (a === "spk" && b === "data") return this.spikeData(Number(step.split(":")[3]), now);
    if (a === "spk" && b === "run") return this.spikeRun(now);
    if (a === "rts" && b === "list") return this.retestList(now);
    if (a === "rts" && b === "data") return this.retestData(Number(step.split(":")[3]), now);
    if (a === "rts" && b === "run") return this.retestRun(now);
    if (isTubeBot(a) && b === "run") return this.botRun(a, now);
  }

  /**
   * Список монет ботів: топ за капіталізацією з CoinGecko, що мають контракт на Bybit. Оновлюється раз на добу;
   * якщо джерело недоступне, боти працюють зі старим списком або зі стартовим і пробують знову за годину.
   *
   * Свіжість міряється полем `size` — скільки монет просили, — а не довжиною списку. Бо список коротший за
   * запит це нормальний стан: контракт на Bybit є не в кожної монети з верхівки капіталізації, і топ-80
   * цілком може віддати 70. Поки свіжість міряли довжиною (`symbols.length >= size`), такий список
   * вважався недобраним і CoinGecko опитувався щогодини замість раз на добу — при 50 монетах це не вилазило,
   * бо 50 набиралось завжди, але з ширшим списком стало б постійним зайвим запитом.
   */
  private async botUniverse(now: number): Promise<void> {
    const size = await this.botUniverseNeed();
    const cached = await this.ctx.storage.get<BotUniverse>(UNIVERSE_KEY);
    if (cached?.source === "coingecko" && now - cached.at < 24 * HOUR && (cached.size ?? cached.symbols.length) >= size) return;
    try {
      const [caps, instruments] = await Promise.all([marketCaps(this.http, this.env.COINGECKO_API_KEY, size), new BybitLinear(this.http).linearUsdt()]);
      const symbols = topUniverse(caps, instruments, size);
      if (symbols.length < Math.min(size, 5)) throw new Error(`знайдено лише ${symbols.length} монет з контрактом на Bybit`);
      await this.ctx.storage.put<BotUniverse>(UNIVERSE_KEY, { at: now, symbols, size, source: "coingecko" });
    } catch (e) {
      const symbols = cached?.symbols.length ? cached.symbols : BOT_FALLBACK.slice(0, size);
      await this.ctx.storage.put<BotUniverse>(UNIVERSE_KEY, { at: cached?.at ?? 0, symbols, source: cached?.source ?? "fallback", error: String(e).slice(0, 300) });
    }
  }

  /**
   * Частина списку: свічки 1h і 4h з Bybit (через кеш), ознаки монет і, якщо увімкнено Volume Profile,
   * профіль обсягу з тих самих свічок 1h. Результат чекає на кроки run ботів.
   */
  private async botData(index: number, now: number): Promise<void> {
    const values = Object.fromEntries(await this.settingsMap());
    const size = await this.botUniverseSize();
    const vpCfg = values[botEnabledKey("vp")] !== "off" ? profileConfig(values) : null;
    // Контртрендових ботів кілька, і кожен має власне вікно профілю. Ознаки рахуються один раз на кожне
    // вікно (стартово воно в усіх однакове, тож набір один) і лежать у частині за ключем «години:смуги».
    const ctrCfgs = new Map<string, CounterConfig>();
    for (const id of COUNTER_BOT_IDS) {
      if (values[botEnabledKey(id)] === "off") continue;
      const c = counterCfg(id, values);
      ctrCfgs.set(counterWindowKey(c), c);
    }
    const universe = await this.ctx.storage.get<BotUniverse>(UNIVERSE_KEY);
    const symbols = (universe?.symbols ?? BOT_FALLBACK).slice(0, size).slice(index * BOT_CHUNK, (index + 1) * BOT_CHUNK);
    const market = this.botMarket();
    const counters: Record<string, CounterFeatures[]> = {};
    const part: BotPart = { features: [], profiles: [], counters, errors: [] };
    // Не більше трьох монет одночасно, як у скані: спільні IP Cloudflare легко впираються в ліміт частоти Bybit.
    for (let i = 0; i < symbols.length; i += 3) {
      await Promise.all(
        symbols.slice(i, i + 3).map(async (symbol) => {
          try {
            const [h1, h4] = await Promise.all([
              market.candles(symbol, "1h", Math.max(TUBE_H1_LIMIT, PROFILE_H1_LIMIT, COUNTER_H1_LIMIT)),
              market.candles(symbol, "4h", TUBE_H4_LIMIT),
            ]);
            const h4f = h4.length ? timeframeFeatures(h4) : null;
            const f = tubeFeatures(symbol, h1, h4f);
            // Свіжа свічка 1h: інакше торги контрактом зупинено.
            if (f && f.closedAt >= now - 2 * HOUR) {
              part.features.push(f);
              for (const [key, c] of ctrCfgs) (counters[key] ??= []).push(counterFrom(f, h1, c));
            } else part.errors.push(`${symbol}: немає свіжих свічок 1h`);
            if (vpCfg) {
              const pf = profileFeatures(symbol, h1, h4f, vpCfg);
              if (pf && pf.closedAt >= now - 2 * HOUR) part.profiles!.push(pf);
            }
          } catch (e) {
            part.errors.push(`${symbol}: ${String(e)}`.slice(0, 200));
          }
        }),
      );
    }
    await this.ctx.storage.put(`bot-part:${index}`, part);
  }

  /**
   * Супровід ордерів бота: що сталося з ордерами минулої години й відкритими позиціями (за свічками 15m).
   * Невиконаний ордер знімається — нова година ставить нові. Спільне для всіх ботів, чиї ордери лежать у bot_orders
   * (High Value Tube, High Value Breakout, Volume Profile). Зміни повертаються готовими statements: їх разом із
   * новими ордерами виконує одна batch.
   */
  private async botMaintain(
    id: BotId,
    mode: BotMode,
    fees: Fees,
    now: number,
    /**
     * Правила виходу за часом поза `max_hold_hours` рядка. Передає їх лише Breakout Retest: у нього
     * позиція закривається за часом лише в плюсі (правило користувача), а в мінусі лишається до стопа.
     */
    hold: { profitOnlyTimeout?: boolean; hardHoldMs?: number } = {},
  ): Promise<{
    statements: D1PreparedStatement[];
    resolved: Record<"filled" | "target" | "stop" | "timeout" | "cancelled", number>;
    open: { symbol: string; side: "long" | "short" }[];
    errors: string[];
  }> {
    const db = this.env.DB;
    // 1. Супровід: ордери минулої години й відкриті позиції.
    const active = await db
      .prepare("SELECT id, created_at, symbol, side, entry, stop, target, expires_at, max_hold_hours, status, filled_at FROM bot_orders WHERE bot = ? AND status IN ('pending', 'open') ORDER BY id")
      .bind(id)
      .all<BotActiveRow>();
    const market = this.botMarket();
    const update = db.prepare("UPDATE bot_orders SET status = ?, filled_at = ?, resolved_at = ?, exit_price = ?, result_r = ?, fee_r = ? WHERE id = ?");
    const statements: D1PreparedStatement[] = [];
    const resolved: Record<"filled" | "target" | "stop" | "timeout" | "cancelled", number> = { filled: 0, target: 0, stop: 0, timeout: 0, cancelled: 0 };
    const open: { symbol: string; side: "long" | "short" }[] = [];
    const errors: string[] = [];
    const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString());
    const bySymbol = new Map<string, BotActiveRow[]>();
    for (const row of active.results) bySymbol.set(row.symbol, [...(bySymbol.get(row.symbol) ?? []), row]);
    for (const [symbol, rows] of bySymbol) {
      let m15: Candle[];
      try {
        m15 = await market.candles(symbol, "15m", 500);
      } catch (e) {
        // Без свічок стан не змінюємо: наступна година дорахує. Позиція лишається відкритою й займає місце.
        errors.push(`${symbol} 15m: ${String(e)}`.slice(0, 200));
        for (const r of rows) if (r.status === "open") open.push({ symbol, side: r.side });
        continue;
      }
      for (const r of rows) {
        let res = resolveTube(
          { side: r.side, entry: r.entry, stop: r.stop, target: r.target, placedAt: Date.parse(r.created_at), expiresAt: Date.parse(r.expires_at), maxHoldMs: r.max_hold_hours * HOUR, mode, ...hold },
          m15,
          now,
        );
        if (r.status === "open" && res.filledAt === null) {
          // Свічок від входу в кеші вже немає (рушій довго не працював): хід позиції не відтворити.
          // До терміну вона лишається відкритою, після — закривається за часом за останньою ціною.
          const filledAt = Date.parse(r.filled_at ?? r.created_at);
          const last = m15[m15.length - 1];
          if (!last || now < filledAt + r.max_hold_hours * HOUR) {
            open.push({ symbol, side: r.side });
            continue;
          }
          const risk = Math.abs(r.entry - r.stop);
          const resultR = risk ? Number((((last.close - r.entry) / risk) * (r.side === "long" ? 1 : -1)).toFixed(3)) : 0;
          // Вихід «лише в плюсі»: позицію в мінусі час не закриває, навіть коли свічок від входу вже немає.
          if (hold.profitOnlyTimeout && resultR <= 0 && !(hold.hardHoldMs && now >= filledAt + hold.hardHoldMs)) {
            open.push({ symbol, side: r.side });
            continue;
          }
          res = { status: "timeout", filledAt, resolvedAt: last.closeTime, exitPrice: last.close, resultR };
          errors.push(`${symbol}: свічок від входу вже немає, позицію закрито за часом за останньою ціною`);
        }
        // Нова година замінює ордери: невиконаний знімається зараз, навіть якщо його година ще не минула.
        const status: TubeStatus = res.status === "pending" ? "cancelled" : res.status;
        const resolvedAt = res.status === "pending" ? now : res.resolvedAt;
        if (status === "open") open.push({ symbol, side: r.side });
        if (status === "open" && r.status === "open") continue;
        if (r.status === "pending" && res.filledAt !== null) resolved.filled++;
        if (status !== "open") resolved[status]++;
        statements.push(update.bind(status, iso(res.filledAt), iso(resolvedAt), res.exitPrice, res.resultR, tubeFeeR(r, status, res.exitPrice, fees, mode), r.id));
      }
    }

    return { statements, resolved, open, errors };
  }

  /**
   * Година бота: спершу код рахує, що сталося з ордерами минулої години й відкритими позиціями (свічки 15m),
   * знімає невиконані ордери, потім ставить нові для найрухливіших монет. Ордери паперові: на біржу нічого не йде.
   */
  private async botRun(id: TubeBotId, now: number): Promise<void> {
    const started = Date.now();
    const db = this.env.DB;
    const values = Object.fromEntries(await this.settingsMap());
    const cfg = tubeConfig(values, id);
    const mode = botInfo(id).mode;
    const enabled = values[botEnabledKey(id)] !== "off";
    const word = mode === "breakout" ? "стоп-ордери" : "лімітки";
    const fees = botFees(values);
    await this.ctx.storage.put(`bot-last:${id}`, now);

    const { statements, resolved, open, errors } = await this.botMaintain(id, mode, fees, now);
    const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString());

    // 2. Нові ордери години. Ознаки спільні для всіх ботів; кожен бере лише свій розмір списку.
    let plan: CyclePlan | null = null;
    let note: string | null = null;
    const universe = await this.ctx.storage.get<BotUniverse>(UNIVERSE_KEY);
    const mine = new Set((universe?.symbols ?? BOT_FALLBACK).slice(0, cfg.topN));
    const parts = await this.ctx.storage.get<BotPart>(Array.from({ length: BOT_PARTS }, (_, i) => `bot-part:${i}`));
    // Лише свіжі ознаки: частина з циклу, що не дійшов до кінця, могла пролежати годину.
    const features = [...parts.values()].flatMap((p) => p.features).filter((f) => f.closedAt >= now - 2 * HOUR && mine.has(f.symbol));
    errors.push(...[...parts.values()].flatMap((p) => p.errors));
    if (!enabled) note = `бот вимкнено: нові ${word} не ставляться, відкриті позиції ведуться до закриття`;
    else if (features.length < Math.max(cfg.pickN, Math.ceil(cfg.topN / 2))) note = `ознаки лише для ${features.length} монет: ${word} цієї години не ставляться`;
    else {
      plan = planCycle(features, open, cfg, { mode });
      if (plan.idle === "neutral") note = `ринок без напрямку: ${word} цієї години не ставляться`;
      const insert = db.prepare(
        `INSERT INTO bot_orders (bot, desk, created_at, symbol, side, bias, near, rank, price, atr, entry, stop, target, expires_at, max_hold_hours, body)
         VALUES (?, 'crypto', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const byCoin = new Map(features.map((f) => [f.symbol, f]));
      for (const o of plan.orders) {
        const body: TubeOrderBody = {
          v: 1,
          features: byCoin.get(o.symbol)!,
          offsetAtr: o.offsetAtr,
          market: plan.market,
          cfg: {
            entryAtr: cfg.entryAtr, biasRatio: cfg.biasRatio, biasSide: cfg.biasSide, stopAtr: cfg.stopAtr, targetR: cfg.targetR, minStopPct: cfg.minStopPct,
            trendOnly: cfg.trendOnly, skipNeutral: cfg.skipNeutral,
          },
        };
        statements.push(
          insert.bind(
            id, iso(now), o.symbol, o.side, o.bias, o.near === null ? null : o.near ? 1 : 0, o.rank, o.price, o.atr, o.entry, o.stop, o.target,
            iso(now + ORDER_TTL_MS), cfg.maxHoldHours, JSON.stringify(body),
          ),
        );
      }
    }
    if (statements.length) await db.batch(statements);

    const detail: TubeCycleDetail = {
      bot: id,
      bias: plan?.bias ?? null,
      market: plan?.market ?? null,
      universe: { source: universe?.source ?? "fallback", at: universe?.at ? new Date(universe.at).toISOString() : null, size: features.length, error: universe?.error ?? null },
      ranked: (plan?.ranked ?? []).map((f) => ({ symbol: f.symbol, price: f.price, atrPct: f.atrPct, volRatio: f.volRatio, score: f.score, trend4h: f.trend4h, change24hPct: f.change24hPct, ema20: f.ema20 })),
      chosen: plan?.chosen ?? [],
      placed: plan?.orders.length ?? 0,
      skipped: plan?.skipped ?? [],
      resolved,
      open: open.length,
      note,
      errors: errors.slice(0, 20),
    };
    await this.logRun("bot", started, detail, plan || !enabled ? null : (note ?? `бот не поставив ордерів`), "crypto");
  }

  /**
   * Година бота Volume Profile: супровід ордерів минулої години, потім нові ордери на краях зони вартості
   * (у режимі fade — лімітки на VAL і VAH з тейком на POC; у режимі break — стоп-ордери за краями з тейком у R).
   * Профілі обсягу вже порахував крок bot:data з тих самих свічок 1h. Ордери паперові: на біржу нічого не йде.
   */
  private async profileRun(now: number): Promise<void> {
    const id = "vp" as const;
    const started = Date.now();
    const db = this.env.DB;
    const values = Object.fromEntries(await this.settingsMap());
    const cfg = profileConfig(values);
    const mode = profileFillMode(cfg.entryMode);
    const enabled = values[botEnabledKey(id)] !== "off";
    const word = cfg.entryMode === "break" ? "стоп-ордери" : "лімітки";
    const fees = botFees(values);
    await this.ctx.storage.put(`bot-last:${id}`, now);

    // 1. Супровід: ордери минулої години й відкриті позиції. Режим можна змінити в налаштуваннях, а ордери
    // минулої години треба довести за тими правилами, за якими їх поставлено (лімітка й стоп-ордер виконуються
    // по-різному й платять різну комісію), тож попередній режим лежить у сховищі рушія.
    const prevMode = (await this.ctx.storage.get<ProfileEntryMode>(PROFILE_MODE_KEY)) ?? cfg.entryMode;
    const { statements, resolved, open, errors } = await this.botMaintain(id, profileFillMode(prevMode), fees, now);
    if (prevMode !== cfg.entryMode) await this.ctx.storage.put<ProfileEntryMode>(PROFILE_MODE_KEY, cfg.entryMode);
    const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString());

    // 2. Нові ордери години. Профілі спільні з кроком bot:data; бот бере лише свій розмір списку.
    let plan: ProfileCyclePlan | null = null;
    let note: string | null = null;
    const universe = await this.ctx.storage.get<BotUniverse>(UNIVERSE_KEY);
    const mine = new Set((universe?.symbols ?? BOT_FALLBACK).slice(0, cfg.topN));
    const parts = await this.ctx.storage.get<BotPart>(Array.from({ length: BOT_PARTS }, (_, i) => `bot-part:${i}`));
    // Лише свіжі профілі: частина з циклу, що не дійшов до кінця, могла пролежати годину.
    const features = [...parts.values()].flatMap((x) => x.profiles ?? []).filter((f) => f.closedAt >= now - 2 * HOUR && mine.has(f.symbol));
    errors.push(...[...parts.values()].flatMap((x) => x.errors));
    if (!enabled) note = `бот вимкнено: нові ${word} не ставляться, відкриті позиції ведуться до закриття`;
    else if (features.length < Math.max(cfg.pickN, Math.ceil(cfg.topN / 2))) note = `профіль лише для ${features.length} монет: ${word} цієї години не ставляться`;
    else {
      plan = planProfileCycle(features, open, cfg);
      if (plan.idle === "neutral") note = `ринок без напрямку: ${word} цієї години не ставляться`;
      const insert = db.prepare(
        `INSERT INTO bot_orders (bot, desk, created_at, symbol, side, bias, near, rank, price, atr, entry, stop, target, expires_at, max_hold_hours, body)
         VALUES (?, 'crypto', ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const byCoin = new Map(features.map((f) => [f.symbol, f]));
      for (const o of plan.orders) {
        const f = byCoin.get(o.symbol)!;
        const { bins, total, ...levels } = f.profile;
        const peak = Math.max(...bins, 0);
        const body: ProfileOrderBody = {
          v: 1,
          features: { ...f, profile: levels },
          bins: peak > 0 ? bins.map((v) => Number((v / peak).toFixed(3))) : bins.map(() => 0),
          offsetAtr: o.offsetAtr,
          targetR: o.targetR,
          market: plan.market,
          cfg: {
            entryMode: cfg.entryMode, profileHours: cfg.profileHours, bins: cfg.bins, valueAreaPct: cfg.valueAreaPct, stopAtr: cfg.stopAtr, targetR: cfg.targetR,
            minTargetR: cfg.minTargetR, minStopPct: cfg.minStopPct, maxEdgeAtr: cfg.maxEdgeAtr, balanceMax: cfg.balanceMax, trendOnly: cfg.trendOnly, skipNeutral: cfg.skipNeutral,
          },
        };
        statements.push(
          insert.bind(id, iso(now), o.symbol, o.side, o.bias, o.rank, o.price, o.atr, o.entry, o.stop, o.target, iso(now + ORDER_TTL_MS), cfg.maxHoldHours, JSON.stringify(body)),
        );
      }
    }
    if (statements.length) await db.batch(statements);

    const detail: ProfileCycleDetail = {
      bot: id,
      bias: plan?.bias ?? null,
      market: plan?.market ?? null,
      universe: { source: universe?.source ?? "fallback", at: universe?.at ? new Date(universe.at).toISOString() : null, size: features.length, error: universe?.error ?? null },
      ranked: (plan?.ranked ?? []).map((f) => ({
        symbol: f.symbol, price: f.price, atrPct: f.atrPct, zone: f.zone, balance: f.balance, edgeAtr: f.edgeAtr, pocAtr: f.pocAtr, vaWidthAtr: f.vaWidthAtr,
        poc: f.profile.poc, vah: f.profile.vah, val: f.profile.val,
      })),
      chosen: plan?.chosen ?? [],
      placed: plan?.orders.length ?? 0,
      skipped: plan?.skipped ?? [],
      resolved,
      open: open.length,
      note,
      errors: errors.slice(0, 20),
    };
    await this.logRun("bot", started, detail, plan || !enabled ? null : (note ?? `бот не поставив ордерів`), "crypto");
  }


  /**
   * Година бота Counter Trend. Спершу код доводить те, що сталося між циклами (свічки 15m): виконання ліміток
   * (перша виконана скасовує решту), добір, тейк, ліквідацію й закриття за часом. Далі, якщо позиції немає,
   * ставить нові лімітки проти тренду на найрухливіших монетах; якщо позиція є — перевіряє, чи час добрати.
   * Ордери паперові: на біржу нічого не йде. Запитів: свічки 15m монет з ордерами (до 5), історія фандингу на
   * виході (один) і свічки 1h монети позиції, якщо її вже немає в списку (один).
   */
  private async counterRun(id: CounterBotId, now: number): Promise<void> {
    const started = Date.now();
    const db = this.env.DB;
    const values = Object.fromEntries(await this.settingsMap());
    // Схема налаштувань у всієї родини спільна: сита режиму й поля реального виконання є в кожного, просто вимкнені нулем.
    const cfg: CounterConfig & Partial<DualExtras> = counterCfg(id, values);
    const enabled = values[botEnabledKey(id)] !== "off";
    const fees = botFees(values);
    await this.ctx.storage.put(`bot-last:${id}`, now);
    const iso = (t: number) => new Date(t).toISOString();
    const r4 = (v: number) => Number(v.toFixed(4));
    const errors: string[] = [];
    const statements: D1PreparedStatement[] = [];
    const resolved = { filled: 0, cancelled: 0, added: 0, target: 0, stop: 0, timeout: 0, liquidation: 0 };

    // 1. Стан: відкрита позиція (вона одна) і лімітки, що чекають.
    const [row, pendingRows] = await Promise.all([
      db
        .prepare(
          "SELECT id, opened_at, symbol, side, leverage, share, entry, target, stop, liq, adds, tracked_to, fee_pct, slip_pct, body FROM ctr_positions WHERE bot = ? AND status = 'open' ORDER BY id DESC LIMIT 1",
        )
        .bind(id)
        .first<CounterPositionRow>(),
      db.prepare("SELECT id, symbol, side, kind, entry, created_at, expires_at, rank, body FROM ctr_orders WHERE bot = ? AND status = 'pending' ORDER BY rank, id").bind(id).all<CounterOrderRow>(),
    ]);
    const orders: CounterOrder[] = pendingRows.results.map((r) => ({
      id: r.id,
      symbol: r.symbol,
      side: r.side,
      kind: r.kind,
      entry: r.entry,
      placedAt: Date.parse(r.created_at),
      expiresAt: r.expires_at ? Date.parse(r.expires_at) : null,
      rank: r.rank,
    }));
    let live: CounterPosition | null = row
      ? { symbol: row.symbol, side: row.side, share: row.share, leverage: row.leverage, entry: row.entry, target: row.target, stop: row.stop, liq: row.liq, adds: row.adds, filledAt: Date.parse(row.opened_at) }
      : null;

    // 2. Свічки 15m монет, у яких є ордер або позиція.
    const market = this.botMarket();
    const symbols = [...new Set([...(live ? [live.symbol] : []), ...orders.map((o) => o.symbol)])];
    const candles = new Map<string, Candle[]>();
    for (let i = 0; i < symbols.length; i += 3) {
      await Promise.all(
        symbols.slice(i, i + 3).map(async (symbol) => {
          try {
            candles.set(symbol, await market.candles(symbol, "15m", COUNTER_M15_LIMIT));
          } catch (e) {
            errors.push(`${symbol} 15m: ${String(e)}`.slice(0, 200));
          }
        }),
      );
    }

    // 3. Що сталося між циклами.
    const replay = replayCounter({ orders, position: live, candles, now, cfg, trackedTo: row?.tracked_to ? Date.parse(row.tracked_to) : null });
    const orderById = new Map(pendingRows.results.map((r) => [r.id, r]));
    const markFilled = db.prepare("UPDATE ctr_orders SET status = 'filled', resolved_at = ?, position_id = ? WHERE id = ?");
    const markCancelled = db.prepare("UPDATE ctr_orders SET status = 'cancelled', resolved_at = ? WHERE id = ?");
    let posId = row?.id ?? null;
    let body: CounterPositionBody | null = row ? (JSON.parse(row.body) as CounterPositionBody) : null;
    let feePct = row?.fee_pct ?? 0;
    let slipPct = row?.slip_pct ?? 0;
    let cyclePnl = 0;
    let cycleFee = 0;
    let cycleSlip = 0;
    let cycleFunding = 0;
    let closedTrades = 0;
    const bybit = new BybitLinear(this.http);
    const legShare = 1 / cfg.parts;

    for (const ev of replay.events) {
      if (ev.type === "cancel") {
        resolved.cancelled++;
        statements.push(markCancelled.bind(iso(ev.at), ev.orderId));
      } else if (ev.type === "fill") {
        const entryBody = orderById.get(ev.orderId);
        const target = counterTarget(ev.price, ev.side, cfg.takePct, cfg.leverage);
        const stop = counterStop(ev.price, ev.side, cfg.stopPct, cfg.leverage);
        const liq = counterLiq(ev.price, ev.side, cfg.leverage);
        const fee = counterFeePct(legShare, cfg.leverage, "maker", fees);
        live = { symbol: ev.symbol, side: ev.side, share: legShare, leverage: cfg.leverage, entry: ev.price, target, stop, liq, adds: 0, filledAt: ev.at };
        feePct = fee;
        slipPct = 0;
        cycleFee += fee;
        resolved.filled++;
        body = {
          v: 1,
          entry: entryBody ? (JSON.parse(entryBody.body) as CounterOrderBody) : null,
          legs: [{ at: iso(ev.at), price: ev.price, share: legShare, kind: "entry" }],
        };
        const inserted = await db
          .prepare(
            `INSERT INTO ctr_positions (bot, opened_at, symbol, side, leverage, share, entry, target, stop, liq, adds, tracked_to, fee_pct, slip_pct, body)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0, ?) RETURNING id`,
          )
          .bind(id, iso(ev.at), ev.symbol, ev.side, cfg.leverage, legShare, ev.price, target, stop, liq, iso(ev.at), r4(fee), JSON.stringify(body))
          .first<{ id: number }>();
        posId = inserted?.id ?? null;
        statements.push(markFilled.bind(iso(ev.at), posId, ev.orderId));
      } else if (ev.type === "add" && live) {
        const fee = counterFeePct(legShare, cfg.leverage, "maker", fees);
        feePct += fee;
        cycleFee += fee;
        resolved.added++;
        live = { ...live, share: ev.share, entry: ev.entry, target: ev.target, stop: ev.stop, liq: counterLiq(ev.entry, live.side, live.leverage), adds: live.adds + 1 };
        body?.legs.push({ at: iso(ev.at), price: ev.price, share: legShare, kind: "add" });
        statements.push(markFilled.bind(iso(ev.at), posId, ev.orderId));
        statements.push(
          db
            .prepare("UPDATE ctr_positions SET share = ?, entry = ?, target = ?, stop = ?, liq = ?, adds = ?, fee_pct = ?, body = ? WHERE id = ?")
            .bind(live.share, live.entry, live.target, live.stop, live.liq, live.adds, r4(feePct), JSON.stringify(body), posId),
        );
      } else if (ev.type === "close" && live) {
        const taker = ev.reason !== "target";
        const fee = counterFeePct(live.share, live.leverage, taker ? "taker" : "maker", fees);
        feePct += fee;
        cycleFee += fee;
        // Проковзування лише на ринкових виходах (стоп, час, ліквідація): тейк — лімітка, вона
        // виконується за своєю ціною. Боти з slippagePct = 0 нічого не книжать, як і раніше.
        const slip = taker ? counterSlipPct(live.share, live.leverage, cfg.slippagePct) : 0;
        slipPct += slip;
        cycleSlip += slip;
        const pnl = counterPnlPct(live, ev.price);
        // Фандинг за час позиції: ставки Bybit у моменти нарахування, на обсяг, який позиція мала саме тоді.
        let funding = 0;
        let fundingEvents = 0;
        try {
          const dir = live.side === "long" ? 1 : -1;
          const legs = body?.legs ?? [{ at: iso(live.filledAt), price: live.entry, share: live.share, kind: "entry" as const }];
          for (const e of await bybit.fundingHistory(live.symbol, live.filledAt, ev.at, 2)) {
            if (e.at <= live.filledAt || e.at > ev.at) continue;
            const share = legs.filter((l) => Date.parse(l.at) <= e.at).reduce((s, l) => s + l.share, 0);
            funding += -dir * e.rate * share * live.leverage * 100;
            fundingEvents++;
          }
        } catch (e) {
          errors.push(`${live.symbol} фандинг: ${String(e)}`.slice(0, 200));
        }
        resolved[ev.reason]++;
        cyclePnl += pnl;
        cycleFunding += funding;
        closedTrades++;
        statements.push(
          db
            .prepare(
              "UPDATE ctr_positions SET status = 'closed', closed_at = ?, exit_price = ?, reason = ?, pnl_pct = ?, fee_pct = ?, slip_pct = ?, funding_pct = ?, funding_events = ?, tracked_to = ?, body = ? WHERE id = ?",
            )
            .bind(iso(ev.at), ev.price, ev.reason, r4(pnl), r4(feePct), r4(slipPct), r4(funding), fundingEvents, iso(ev.at), JSON.stringify(body), posId),
        );
        live = null;
        posId = null;
        body = null;
        feePct = 0;
        slipPct = 0;
      }
    }

    // 4. Нові лімітки або добір. Ознаки спільні з кроком bot:data; бот бере лише свій розмір списку.
    let plan: CounterCyclePlan | null = null;
    let note: string | null = null;
    const universe = await this.ctx.storage.get<BotUniverse>(UNIVERSE_KEY);
    const mine = new Set((universe?.symbols ?? BOT_FALLBACK).slice(0, cfg.topN));
    const parts = await this.ctx.storage.get<BotPart>(Array.from({ length: BOT_PARTS }, (_, i) => `bot-part:${i}`));
    const window = counterWindowKey(cfg);
    const features = [...parts.values()]
      .flatMap((x) => (Array.isArray(x.counters) ? x.counters : ((x.counters ?? {})[window] ?? [])))
      .filter((f) => f.closedAt >= now - 2 * HOUR && mine.has(f.symbol));
    errors.push(...[...parts.values()].flatMap((x) => x.errors));
    const insertOrder = db.prepare(
      `INSERT INTO ctr_orders (bot, created_at, symbol, side, kind, position_id, rank, price, atr, entry, target, stop, basis, offset_atr, expires_at, body)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const orderBody = (f: CounterFeatures, basis: CounterBasis, offsetAtr: number, volumeShare: number | null): CounterOrderBody => {
      const { profile, ...rest } = f;
      const bins = profile?.bins ?? [];
      const peak = Math.max(0, ...bins);
      const { bins: _b, total: _t, ...levels } = profile ?? { bins: [], total: 0 };
      return {
        v: 1,
        features: { ...rest, profile: profile ? (levels as Omit<VolumeProfile, "bins" | "total">) : null },
        bins: peak > 0 ? bins.map((v) => Number((v / peak).toFixed(3))) : [],
        basis,
        offsetAtr,
        volumeShare,
        cfg: {
          parts: cfg.parts, leverage: cfg.leverage, takePct: cfg.takePct, stopPct: cfg.stopPct, addLossPct: cfg.addLossPct, addTakePct: cfg.addTakePct, maxAdds: cfg.maxAdds,
          maxHoldHours: cfg.maxHoldHours, profileHours: cfg.profileHours, bins: cfg.bins, minEntryAtr: cfg.minEntryAtr, maxEntryAtr: cfg.maxEntryAtr, trendFactor: cfg.trendFactor,
          sides: cfg.sides, regime: cfg.regime ?? null, neutral: cfg.neutral ?? null, hardHoldHours: cfg.hardHoldHours ?? null,
          minTurnoverM: cfg.minTurnoverM ?? null, slippagePct: cfg.slippagePct ?? null, fillDepthPct: cfg.fillDepthPct ?? null,
        },
      };
    };
    const price = live ? (replay.last.get(live.symbol)?.price ?? null) : null;

    if (live) {
      // Поки позиція відкрита, нових входів немає: лишається тільки довести її до виходу.
      for (const o of replay.pending) {
        if (o.kind !== "entry") continue;
        resolved.cancelled++;
        statements.push(markCancelled.bind(iso(now), o.id));
      }
      const hasAdd = replay.pending.some((o) => o.kind === "add");
      if (price === null) note = "немає свіжих свічок 15m монети позиції: цикл нічого не змінив";
      else if (!hasAdd && needsAdd(live, price, now, cfg)) {
        let f = features.find((x) => x.symbol === live!.symbol) ?? null;
        if (!f) {
          // Монета випала зі списку: ознаки для добору доводиться брати окремо.
          try {
            f = counterFeatures(live.symbol, await market.candles(live.symbol, "1h", COUNTER_H1_LIMIT), null, cfg);
          } catch (e) {
            errors.push(`${live.symbol} 1h: ${String(e)}`.slice(0, 200));
          }
        }
        const level = f ? counterLevel(f, live.side, cfg) : null;
        if (!level || !f) note = `добір за правилами потрібен, але рівень для ${live.symbol} не порахувати`;
        else {
          note = `збиток ${counterRoiPct(live, price).toFixed(0)}% від суми позиції: поставлено добір ще на 1/${cfg.parts} капіталу`;
          statements.push(
            insertOrder.bind(
              id, iso(now), live.symbol, live.side, "add", posId, 1, f.price, f.atr, level.entry,
              counterTarget(level.entry, live.side, cfg.addTakePct, live.leverage),
              counterStop(level.entry, live.side, cfg.stopPct, live.leverage), level.basis, level.offsetAtr, null,
              JSON.stringify(orderBody(f, level.basis, level.offsetAtr, level.volumeShare)),
            ),
          );
        }
      }
      const seen = replay.last.get(live.symbol)?.at ?? (row?.tracked_to ? Date.parse(row.tracked_to) : null);
      if (seen !== null && posId !== null) statements.push(db.prepare("UPDATE ctr_positions SET tracked_to = ? WHERE id = ?").bind(iso(seen), posId));
    } else {
      // Позиції немає: минулі лімітки знімаються, і година ставить нові.
      for (const o of replay.pending) {
        resolved.cancelled++;
        statements.push(markCancelled.bind(iso(now), o.id));
      }
      if (!enabled) note = "бот вимкнено: нові лімітки не ставляться";
      else if (features.length < Math.max(cfg.pickN, Math.ceil(cfg.topN / 4))) note = `ознаки лише для ${features.length} монет: лімітки цієї години не ставляться`;
      else {
        plan = planCounterCycle(features, cfg);
        const byCoin = new Map(features.map((f) => [f.symbol, f]));
        for (const o of plan.orders) {
          const f = byCoin.get(o.symbol)!;
          statements.push(
            insertOrder.bind(
              id, iso(now), o.symbol, o.side, "entry", null, o.rank, o.price, o.atr, o.entry, o.target, o.stop, o.basis, o.offsetAtr, iso(now + ORDER_TTL_MS),
              JSON.stringify(orderBody(f, o.basis, o.offsetAtr, o.volumeShare)),
            ),
          );
        }
      }
    }

    statements.push(
      db
        .prepare(
          `INSERT INTO ctr_days (bot, day, pnl_pct, fee_pct, slip_pct, funding_pct, trades, open) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (bot, day) DO UPDATE SET pnl_pct = pnl_pct + excluded.pnl_pct, fee_pct = fee_pct + excluded.fee_pct,
             slip_pct = slip_pct + excluded.slip_pct, funding_pct = funding_pct + excluded.funding_pct, trades = trades + excluded.trades, open = excluded.open`,
        )
        .bind(id, iso(now).slice(0, 10), r4(cyclePnl), r4(cycleFee), r4(cycleSlip), r4(cycleFunding), closedTrades, live ? 1 : 0),
    );
    if (statements.length) await db.batch(statements);

    const detail: CounterCycleDetail = {
      bot: id,
      universe: { source: universe?.source ?? "fallback", at: universe?.at ? new Date(universe.at).toISOString() : null, size: features.length, error: universe?.error ?? null },
      ranked: (plan?.ranked ?? []).map((f) => ({
        symbol: f.symbol, price: f.price, atrPct: f.atrPct, volRatio: f.volRatio, score: f.score, trend4h: f.trend4h, change24hPct: f.change24hPct, ema20: f.ema20,
        side: counterSide(f),
      })),
      orders: (plan?.orders ?? []).map((o) => ({ symbol: o.symbol, side: o.side, entry: o.entry, target: o.target, stop: o.stop, basis: o.basis, offsetAtr: o.offsetAtr })),
      position: live
        ? {
            id: posId ?? 0, symbol: live.symbol, side: live.side, entry: live.entry, share: live.share, adds: live.adds, target: live.target, stop: live.stop, liq: live.liq,
            price, roiPct: price === null ? null : Number(counterRoiPct(live, price).toFixed(2)), hours: Number(((now - live.filledAt) / HOUR).toFixed(1)),
          }
        : null,
      resolved,
      pnlPct: r4(cyclePnl),
      feePct: r4(cycleFee),
      slipPct: r4(cycleSlip),
      fundingPct: r4(cycleFunding),
      bias: plan?.bias ?? null,
      skipped: plan?.skipped ?? [],
      chosen: plan?.chosen ?? (live ? [live.symbol] : []),
      placed: plan?.orders.length ?? 0,
      open: live ? 1 : 0,
      note,
      errors: errors.slice(0, 20),
    };
    await this.logRun("bot", started, detail, null, "crypto");
  }

  // ── Бот подій ────────────────────────────────────────────────────────────

  /**
   * Монети, по яких бот подій приймає оголошення біржі: усі безстрокові USDT-контракти Bybit, а не топ-30
   * за капіталізацією. Лістинги й делістинги якраз і стосуються дрібних монет, тож звіряння з топом не давало
   * жодного збігу: за перші чотири доби в проді жодне оголошення не потрапило навіть у чергу.
   *
   * Список лежить у сховищі рушія й оновлюється раз на добу. Оновлює його лише швидкий шлях (`refresh`):
   * крок бота на це запитів не витрачає й бере те, що є. Без списку (перший запуск, відмова біржі)
   * лишається топ за капіталізацією — гірше, але не гірше за те, що було.
   */
  private async eventSymbols(now: number, cfg: EventConfig, refresh: boolean): Promise<string[]> {
    const cached = await this.ctx.storage.get<{ at: number; symbols: string[] }>(EVENT_SYMBOLS_KEY);
    if (cached?.symbols.length && now - cached.at < EVENT_SYMBOLS_TTL) return cached.symbols;
    if (refresh) {
      try {
        const symbols = (await new BybitLinear(this.http).linearUsdt()).map((i) => i.symbol);
        if (symbols.length) {
          await this.ctx.storage.put(EVENT_SYMBOLS_KEY, { at: now, symbols });
          return symbols;
        }
      } catch {
        // Біржа не відповіла: працюємо зі старим списком, наступний опит спробує знову.
      }
    }
    if (cached?.symbols.length) return cached.symbols;
    return ((await this.ctx.storage.get<BotUniverse>(UNIVERSE_KEY))?.symbols ?? BOT_FALLBACK).slice(0, cfg.topN);
  }

  /**
   * Швидкий шлях бота подій: окремий Cron раз на 2 хвилини. Нічого не рахує, моделі не викликає
   * і в базу не пише, поки нічого не сталося — лише опитує оголошення Bybit (два запити) і,
   * якщо серед них є нове по монеті зі списку бота, ставить крок bot:evt:run у чергу.
   * Уся робота — у самому кроці: він має власні ліміти запитів і процесора.
   *
   * Новини цим шляхом не йдуть: заголовок має спершу пройти сортувальник, а той працює у звичайному
   * 30-хвилинному циклі (крок news). Оголошенню біржі модель для напряму не потрібна: тип події — перелік.
   */
  async pulse(): Promise<{ checked: boolean; fresh: number; queued: number; error?: string }> {
    const started = Date.now();
    // Вимкнений бот або вимкнений швидкий шлях не витрачають ні запитів, ні звернень до бази:
    // спершу два прапорці окремим запитом, і лише потім, якщо бот працює, уся таблиця налаштувань.
    const gate = await this.settingsSome([botEnabledKey("evt"), "evt_fast_pulse"]);
    if (gate[botEnabledKey("evt")] === "off" || gate.evt_fast_pulse === "off") return { checked: false, fresh: 0, queued: 0 };
    const values = Object.fromEntries(await this.settingsMap());
    const cfg = eventConfig(values);
    const now = Date.now();
    const symbols = await this.eventSymbols(now, cfg, true);
    const since = (await this.ctx.storage.get<number>(EVENT_SEEN_KEY)) ?? now - HOUR;

    const items: RawAnnouncement[] = [];
    const errors: string[] = [];
    await Promise.all(
      ANNOUNCE_TYPES.map(async (type) => {
        try {
          items.push(...(await fetchAnnouncements(this.http, type, 20)));
        } catch (e) {
          errors.push(String(e).slice(0, 200));
        }
      }),
    );
    const error = errors.length ? errors.join("; ") : undefined;
    let fresh = 0;
    let queued = 0;
    // Позначку рухаємо лише тоді, коли щось таки прийшло: інакше невдалий запит «проглитнув» би подію.
    if (items.length) {
      await this.ctx.storage.put(EVENT_SEEN_KEY, Math.max(since, ...items.map((i) => i.at)));
      const news = items.filter((i) => i.at > since && now - i.at <= cfg.maxAgeMin * 60_000);
      fresh = news.length;
      const candidates = announcementCandidates(news, symbols);
      if (candidates.length) {
        const queue = (await this.ctx.storage.get<EventCandidate[]>(EVENT_QUEUE_KEY)) ?? [];
        const key = (q: EventCandidate) => `${q.source}|${q.url}|${q.symbol}`;
        const seen = new Set(queue.map(key));
        const added = candidates.filter((q) => !seen.has(key(q)));
        if (added.length) {
          await this.ctx.storage.put(EVENT_QUEUE_KEY, [...queue, ...added].slice(-20));
          await this.enqueueUrgent("bot:evt:run");
          queued = added.length;
        }
      }
    }
    await this.logPulse(started, { types: ANNOUNCE_TYPES.length, items: items.length, fresh, queued, symbols: symbols.length }, error);
    return { checked: true, fresh, queued, ...(error ? { error } : {}) };
  }

  /**
   * Запис про швидкий шлях у `runs` (kind `pulse`) — лише коли є про що: поставлена в чергу подія
   * або відмова джерела. Відмова пишеться не частіше ніж раз на годину: Cron ходить кожні 2 хвилини,
   * і зламане джерело інакше залило б журнал. Успішне пусте опитування не пишеться взагалі.
   */
  private async logPulse(started: number, detail: Record<string, number>, error?: string): Promise<void> {
    if (error) {
      const last = (await this.ctx.storage.get<number>(EVENT_PULSE_ERR_KEY)) ?? 0;
      if (Date.now() - last < EVENT_PULSE_ERR_EVERY) return;
      await this.ctx.storage.put(EVENT_PULSE_ERR_KEY, Date.now());
    } else if (!detail.queued) return;
    await this.logRun("pulse", started, { bot: "evt", ...detail }, error ?? null, "crypto");
  }

  /**
   * Ставить крок у чергу поза розкладом: у поточний цикл наступним, а якщо циклу немає —
   * у власний цикл з одного кроку. Так подія не чекає наступного Cron.
   */
  private async enqueueUrgent(step: string): Promise<void> {
    const state = await this.pipelineState();
    if (state) {
      // Крок може вже стояти в плані циклу далеко позаду (bot:evt:run там тепер завжди):
      // подія чекати до нього не повинна, тож переносимо наперед, а не додаємо другий раз.
      const at = state.steps.indexOf(step);
      if (at > 0) state.steps.splice(at, 1);
      if (at !== 0) state.steps.unshift(step);
      await this.ctx.storage.put(PIPELINE_KEY, state);
      return;
    }
    await this.ctx.storage.put<PipelineState>(PIPELINE_KEY, { startedAt: Date.now(), desks: {}, steps: [step], log: [] });
    await this.ctx.storage.setAlarm(Date.now());
  }

  /** Скільком подіям модель уже дала оцінку за добу: власний ліміт бота, окремо від місячної стелі витрат. */
  private async eventAiToday(now: number): Promise<number> {
    const row = await this.env.DB.prepare("SELECT COUNT(*) AS n FROM evt_events WHERE ai_verdict IS NOT NULL AND seen_at >= ?")
      .bind(new Date(now - 24 * HOUR).toISOString())
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  /** Новини, що вже пройшли сортувальник і ще не розглядались, — кандидати для бота подій. */
  private async eventNewsCandidates(now: number, cfg: EventConfig, inUniverse: Set<string>): Promise<EventCandidate[]> {
    // minImpact — найслабший рівень, який бот бере: перелік упорядкований від найсильнішого.
    const impacts = EVENT_IMPACTS.slice(0, EVENT_IMPACTS.indexOf(cfg.minImpact) + 1);
    const rows = await this.env.DB.prepare(
      `SELECT n.id, n.ts, n.source, n.url, n.relevance, n.impact, n.sentiment, n.symbols, n.category
       FROM news n
       WHERE n.desk = 'crypto' AND n.relevance IS NOT NULL AND n.ts >= ?1 AND n.relevance >= ?2
         AND n.impact IN (${impacts.map(() => "?").join(", ")})
         AND NOT EXISTS (SELECT 1 FROM evt_events e WHERE e.news_id = n.id)
       ORDER BY n.ts DESC LIMIT 10`,
    )
      .bind(new Date(now - cfg.maxAgeMin * 60_000).toISOString(), cfg.minRelevance, ...impacts)
      .all<EventNewsRow>();

    const out: EventCandidate[] = [];
    for (const n of rows.results) {
      let list: unknown;
      try {
        list = JSON.parse(n.symbols ?? "[]");
      } catch {
        // Зіпсоване поле: новина просто не стає подією.
        continue;
      }
      // Одна новина — одна монета: кілька позицій на один заголовок були б однією ставкою, записаною кілька разів.
      const symbol = (Array.isArray(list) ? list : []).find((v): v is string => typeof v === "string" && inUniverse.has(v));
      if (!symbol) continue;
      out.push({
        kind: "news",
        source: n.source,
        announceType: null,
        symbol,
        at: Date.parse(n.ts),
        title: "",
        url: n.url,
        side: n.sentiment === "bullish" ? "long" : n.sentiment === "bearish" ? "short" : null,
        newsId: n.id,
        news: {
          category: n.category ?? "other",
          impact: n.impact ?? "low",
          sentiment: n.sentiment ?? "neutral",
          relevance: n.relevance ?? 0,
        },
      });
    }
    return out;
  }

  /**
   * Крок бота подій. Його кличе і швидкий шлях (щойно з'явилось оголошення), і звичайний цикл раз на годину —
   * тоді він доводить відкриті позиції й розглядає новини, які вже пройшли сортувальник.
   *
   * Спершу код рахує, що сталося з відкритими позиціями (свічки 5m), потім розглядає події. Кожна подія
   * проходить три сита, і всі три обов'язкові: монета зі списку й свіжість; цінове підтвердження (ринок уже
   * рухається в бік події на підвищеному обсязі, і рух ще не відпрацьований); згода агента.
   * Запитів: до maxPositions на супровід, по два на подію, не більше EVENT_PER_STEP подій за крок.
   * Паперова торгівля: на біржу нічого не йде.
   */
  private async eventRun(now: number): Promise<void> {
    const id = "evt" as const;
    const started = Date.now();
    const db = this.env.DB;
    const values = Object.fromEntries(await this.settingsMap());
    const cfg = eventConfig(values);
    const enabled = values[botEnabledKey(id)] !== "off";
    const fees = botFees(values);
    await this.ctx.storage.put(`bot-last:${id}`, now);
    const iso = (t: number) => new Date(t).toISOString();
    const r3 = (v: number) => Number(v.toFixed(3));
    const market = this.botMarket();
    const errors: string[] = [];
    const statements: D1PreparedStatement[] = [];
    const resolved = { target: 0, stop: 0, timeout: 0 };
    const seen: EventCycleDetail["events"] = [];
    let cycleR = 0;
    let cycleFee = 0;
    let closedTrades = 0;
    let note: string | null = null;

    // Свічки монети потрібні і супроводу, і перевірці нової події: беремо їх раз на крок.
    const m5by = new Map<string, Candle[]>();
    const candles5m = async (symbol: string): Promise<Candle[]> => {
      const have = m5by.get(symbol);
      if (have) return have;
      const got = await market.candles(symbol, "5m", EVENT_M5_LIMIT);
      m5by.set(symbol, got);
      return got;
    };

    // 1. Супровід відкритих позицій.
    const openRows = await db
      .prepare("SELECT id, event_id, opened_at, symbol, side, entry, stop, target, atr_1h, max_hold_hours FROM evt_positions WHERE status = 'open' ORDER BY id")
      .all<EventPositionRow>();
    let open = 0;
    for (const r of openRows.results) {
      const order = { side: r.side, entry: r.entry, stop: r.stop, target: r.target };
      try {
        const m5 = await candles5m(r.symbol);
        const res = resolveEvent({ ...order, entryAt: Date.parse(r.opened_at), maxHoldMs: r.max_hold_hours * HOUR }, m5, now);
        if (res.status === "open" || res.exitPrice === null || res.resultR === null) {
          open++;
          continue;
        }
        const fee = eventFeeR(order, res.status, res.exitPrice, fees);
        resolved[res.status]++;
        closedTrades++;
        cycleR += res.resultR;
        cycleFee += fee;
        statements.push(
          db
            .prepare("UPDATE evt_positions SET status = ?, closed_at = ?, exit_price = ?, result_r = ?, fee_r = ? WHERE id = ?")
            .bind(res.status, iso(res.resolvedAt ?? now), res.exitPrice, r3(res.resultR), fee, r.id),
        );
      } catch (e) {
        // Без свічок позиція лишається відкритою й займає місце: наступний крок дорахує.
        open++;
        errors.push(`${r.symbol} 5m: ${String(e)}`.slice(0, 200));
      }
    }

    // 2. Події на розгляд: оголошення з черги швидкого шляху плюс новини, що вже пройшли сортувальник.
    const queue = (await this.ctx.storage.get<EventCandidate[]>(EVENT_QUEUE_KEY)) ?? [];
    const symbols = ((await this.ctx.storage.get<BotUniverse>(UNIVERSE_KEY))?.symbols ?? BOT_FALLBACK).slice(0, cfg.topN);
    const inUniverse = new Set(symbols);
    // Новини лишаються в межах топ-N: їхні монети й так беруться зі списку сканера. Оголошення біржі
    // стосуються будь-якого контракту, тож черга швидкого шляху звіряється з повним списком Bybit.
    const tradableList = await this.eventSymbols(now, cfg, false);
    const tradable = new Set(tradableList);
    const fromNews = enabled ? await this.eventNewsCandidates(now, cfg, inUniverse).catch((e) => {
      errors.push(`новини: ${String(e)}`.slice(0, 200));
      return [] as EventCandidate[];
    }) : [];
    const pending = [...queue.filter((q) => tradable.has(q.symbol) || inUniverse.has(q.symbol)), ...fromNews].sort((a, b) => b.at - a.at);
    const take = pending.slice(0, EVENT_PER_STEP);
    // Черга лишає собі оголошення, до яких крок не дійшов: інакше подія згубилась би зовсім (новини
    // повернуться самі, бо їх шукає запит до таблиці news). Усе інше — розглянуте або не з нашого списку.
    const requeued = pending.slice(EVENT_PER_STEP).filter((q) => q.kind === "announce");
    if (queue.length) await this.ctx.storage.put(EVENT_QUEUE_KEY, requeued);
    // Лишки чекати годину не мають: подія свіжа лише кілька хвилин. Крок самого себе не зациклить —
    // кожна розглянута подія лишає рядок у evt_events, тож черга лише коротшає.
    if (requeued.length) await this.enqueueUrgent("bot:evt:run");
    if (!enabled && pending.length) note = "бот вимкнено: події лише записуються, відкриті позиції доводяться до закриття";

    let aiCalls = 0;
    let aiToday = cfg.requireAi && pending.length ? await this.eventAiToday(now) : 0;
    let opened = 0;

    for (const candidate of take) {
      const ageMin = Number(((now - candidate.at) / 60_000).toFixed(1));
      const hash = await eventHash(candidate);
      // null — жодне сито події ще не відхилило; наприкінці це означає «взято».
      let decision: EventDecision | null = null;
      // `move` — свічка сплеску (на ній перевіряються пороги), `since` — увесь рух від події до входу.
      let move: Move | null = null;
      let since: Move | null = null;
      let atr1h: number | null = null;
      let ai: EventVerdict | null = null;
      let positionId: number | null = null;

      try {
        if (await db.prepare("SELECT 1 AS x FROM evt_events WHERE hash = ?").bind(hash).first<{ x: number }>()) continue;

        if (!enabled) decision = "disabled";
        else if (ageMin > cfg.maxAgeMin) decision = "stale";
        else if (!candidate.side) decision = "no_direction";
        else if (open + opened >= cfg.maxPositions) decision = "no_slot";
        else {
          const last = await db
            .prepare("SELECT seen_at FROM evt_events WHERE symbol = ? AND decision = 'traded' ORDER BY id DESC LIMIT 1")
            .bind(candidate.symbol)
            .first<{ seen_at: string }>();
          if (last && now - Date.parse(last.seen_at) < cfg.cooldownHours * HOUR) decision = "cooldown";
        }

        if (decision === null) {
          // Цінове підтвердження: той самий код, що в бектесті. Пороги міряються на окремій свічці 5m
          // (`findSpike`), а не в середньому по відрізку «подія → зараз»: середнє ділиться на довжину
          // відрізка, тож через півгодини після новини поріг 20× вимагав би вже ~120× в одній свічці.
          const [m5, h1] = await Promise.all([candles5m(candidate.symbol), market.candles(candidate.symbol, "1h", 300)]);
          const from = m5.findIndex((c) => c.closeTime > candidate.at);
          const base = from < 0 ? null : baseline(m5, cfg.volWindow);
          const spike = base ? findSpike(m5, from, base, cfg, candidate.side) : null;
          since = base ? windowMove(m5, from, m5.length - 1, base) : null;
          move = spike?.move ?? null;
          const atrSeries = atr(h1);
          atr1h = atr1hAt(h1, atrSeries, now);
          if (!since || atr1h === null) decision = "no_candles";
          else if (!move) decision = "no_confirm";
          // Сплеск міг уже відкотитись: вхід за ринком має сенс лише поки ціна тримається в бік події.
          else if ((since.ret >= 0 ? "long" : "short") !== candidate.side) decision = "no_confirm";
          else {
            const order = eventOrder(candidate.side, since.price, atr1h, cfg);
            if (!order) decision = "no_candles";
            else if (cfg.requireAi && aiToday >= cfg.maxAiPerDay) decision = "ai_budget";
            else {
              if (cfg.requireAi) {
                const res = await this.llm("event", {
                  system: EVENT_SYSTEM,
                  user: JSON.stringify(
                    eventReviewInput({
                      symbol: candidate.symbol,
                      kind: candidate.kind,
                      announceType: candidate.announceType,
                      news: candidate.news ?? null,
                      ageMin,
                      reaction: { movePct: move.ret * 100, moveSigma: move.moveMult, volMult: move.volMult, sinceEventPct: since.ret * 100 },
                      trade: {
                        side: order.side,
                        stopPct: stopDistancePct(order.entry, order.stop),
                        targetR: cfg.targetR,
                        maxHoldHours: cfg.maxHoldHours,
                      },
                      market: { atrRank: percentileOfLast(atrSeries, EVENT_ATR_RANK_WINDOW), coinTrend1h: eventTrend1h(h1) },
                    }),
                  ),
                  schema: EVENT_SCHEMA,
                });
                if (!res) decision = "ai_budget";
                else {
                  aiCalls++;
                  aiToday++;
                  ai = sanitizeEventVerdict(res.data);
                  if (!ai) decision = "error";
                  else if (ai.verdict !== "trade") decision = "ai_skip";
                  else if (ai.probabilityPct < cfg.minProb) decision = "ai_low_prob";
                }
              }
              if (decision === null) {
                // Усі сита пройдено: паперова позиція за ринком.
                const body: EventPositionBody = {
                  v: 1,
                  event: {
                    kind: candidate.kind,
                    source: candidate.source,
                    announceType: candidate.announceType,
                    at: iso(candidate.at),
                    url: candidate.url,
                    news: candidate.news ?? null,
                  },
                  reaction: {
                    movePct: Number((move.ret * 100).toFixed(2)),
                    moveSigma: Number(move.moveMult.toFixed(2)),
                    volMult: Number(move.volMult.toFixed(2)),
                    sincePct: Number((since.ret * 100).toFixed(2)),
                    ageMin,
                  },
                  ai,
                };
                const inserted = await db
                  .prepare(
                    `INSERT INTO evt_positions (event_id, opened_at, symbol, side, entry, stop, target, atr_1h, max_hold_hours, body)
                     VALUES (0, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
                  )
                  .bind(iso(now), candidate.symbol, order.side, order.entry, order.stop, order.target, atr1h, cfg.maxHoldHours, JSON.stringify(body))
                  .first<{ id: number }>();
                positionId = inserted?.id ?? null;
                decision = "traded";
                opened++;
              }
            }
          }
        }
      } catch (e) {
        decision = "error";
        errors.push(`${candidate.symbol}: ${String(e)}`.slice(0, 200));
      }

      const eventRow = await db
        .prepare(
          `INSERT OR IGNORE INTO evt_events (seen_at, event_at, kind, source, announce_type, news_id, symbol, url, hash, side,
             age_min, move_pct, move_sigma, vol_mult, atr_1h, decision, ai_verdict, ai_probability, ai_reason, ai_note, position_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        )
        .bind(
          iso(now),
          iso(candidate.at),
          candidate.kind,
          candidate.source.slice(0, 40),
          candidate.announceType,
          candidate.newsId ?? null,
          candidate.symbol,
          candidate.url.slice(0, 500),
          hash,
          candidate.side,
          ageMin,
          move ? Number((move.ret * 100).toFixed(3)) : null,
          move ? Number(move.moveMult.toFixed(2)) : null,
          move ? Number(move.volMult.toFixed(2)) : null,
          atr1h,
          decision ?? "traded",
          ai?.verdict ?? null,
          ai?.probabilityPct ?? null,
          ai?.reason ?? null,
          ai?.note ?? null,
          positionId,
        )
        .first<{ id: number }>();
      if (positionId !== null && eventRow?.id) {
        statements.push(db.prepare("UPDATE evt_positions SET event_id = ? WHERE id = ?").bind(eventRow.id, positionId));
      }
      seen.push({
        symbol: candidate.symbol,
        kind: candidate.kind,
        source: candidate.source,
        at: iso(candidate.at),
        ageMin,
        decision: decision ?? "traded",
        side: candidate.side,
        movePct: move ? Number((move.ret * 100).toFixed(2)) : null,
        moveSigma: move ? Number(move.moveMult.toFixed(2)) : null,
        volMult: move ? Number(move.volMult.toFixed(2)) : null,
        sincePct: since ? Number((since.ret * 100).toFixed(2)) : null,
        aiVerdict: ai?.verdict ?? null,
        aiProbability: ai?.probabilityPct ?? null,
        aiReason: ai?.reason ?? null,
        aiNote: ai?.note ?? null,
      });
    }

    const left = pending.length - take.length;
    if (left > 0 && !note) note = `${left} подій лишилось на наступний крок: за один запуск бот розглядає ${EVENT_PER_STEP}`;

    statements.push(
      db
        .prepare(
          `INSERT INTO evt_days (day, result_r, fee_r, trades, events, traded, open) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (day) DO UPDATE SET result_r = result_r + excluded.result_r, fee_r = fee_r + excluded.fee_r,
             trades = trades + excluded.trades, events = events + excluded.events, traded = traded + excluded.traded,
             open = excluded.open`,
        )
        .bind(iso(now).slice(0, 10), r3(cycleR), r3(cycleFee), closedTrades, seen.length, opened, open + opened),
    );
    if (statements.length) await db.batch(statements);

    const detail: EventCycleDetail = {
      bot: id,
      events: seen,
      queue: queue.length,
      symbols: tradableList.length,
      resolved,
      opened,
      open: open + opened,
      resultR: r3(cycleR),
      feeR: r3(cycleFee),
      aiCalls,
      note,
      errors: errors.slice(0, 20),
    };
    await this.logRun("bot", started, detail, errors.length && !seen.length && !closedTrades ? errors.join("; ") : null, "crypto");
  }


  /** Список монет бота стрибків: спільний список ботів, обрізаний до його topN. */
  private async spikeUniverse(cfg: SpikeConfig): Promise<string[]> {
    const universe = await this.ctx.storage.get<BotUniverse>(UNIVERSE_KEY);
    return (universe?.symbols ?? BOT_FALLBACK).slice(0, cfg.topN);
  }

  /**
   * Кроки бота стрибків на цикл. Він єдиний разом із ботом подій ходить у кожному циклі, а не раз на
   * годину: стрибок живе `spk_max_age_min` хвилин, тож пропущений цикл — це пропущений стрибок.
   *
   * Вимкнений бот нових позицій не відкриває, але відкриті доводить до виходу, тож крок run лишається,
   * поки є що супроводжувати; сканування списку при цьому не робиться взагалі.
   */
  private async spikeSteps(): Promise<string[]> {
    const values = Object.fromEntries(await this.settingsMap());
    if (values[botEnabledKey("spk")] === "off") {
      const open = await this.env.DB.prepare("SELECT 1 AS x FROM spk_positions WHERE status = 'open' LIMIT 1").first<{ x: number }>();
      return open ? ["bot:spk:run"] : [];
    }
    const cfg = spikeConfig(values);
    const size = (await this.spikeUniverse(cfg)).length;
    const parts = Math.max(1, Math.ceil(size / cfg.chunk));
    return [...Array.from({ length: parts }, (_, i) => `bot:spk:data:${i}`), "bot:spk:run"];
  }

  /**
   * Частина списку бота стрибків: свічки 5m кожної монети порції й найсвіжіший стрибок у кожній.
   *
   * Чому список ділиться на порції: кожен запуск будильника має власні ліміти (50 зовнішніх запитів,
   * 50 звернень до D1, 10 мс процесора), а тут на монету йде один запит свічок і прохід по вікну
   * порівняння. Розмір порції — налаштування `spk_chunk`, щоб його можна було змінити міграцією,
   * не торкаючись коду.
   *
   * ATR 1h для стопа крок НЕ рахує: це ще один запит на монету, а потрібен він лише тим кільком
   * стрибкам, що справді стають угодою, — їх і дорахує крок run.
   */
  private async spikeData(index: number, now: number): Promise<void> {
    const values = Object.fromEntries(await this.settingsMap());
    if (values[botEnabledKey("spk")] === "off") return;
    const cfg = spikeConfig(values);
    const symbols = (await this.spikeUniverse(cfg)).slice(index * cfg.chunk, (index + 1) * cfg.chunk);
    if (!symbols.length) return;
    const market = this.botMarket();
    const part: { finds: SpikeFind[]; errors: string[] } = { finds: [], errors: [] };
    // Не більше трьох монет одночасно, як у скані: спільні IP Cloudflare легко впираються в ліміт частоти Bybit.
    for (let i = 0; i < symbols.length; i += 3) {
      await Promise.all(
        symbols.slice(i, i + 3).map(async (symbol) => {
          try {
            const m5 = await market.candles(symbol, "5m", SPIKE_M5_LIMIT);
            const find = latestSpike(symbol, m5, cfg, now);
            if (find) part.finds.push(find);
          } catch (e) {
            part.errors.push(`${symbol}: ${String(e)}`.slice(0, 200));
          }
        }),
      );
    }
    if (part.finds.length || part.errors.length) await this.ctx.storage.put(SPIKE_PART_KEY(index), part);
  }

  /**
   * Крок бота стрибків: супровід відкритих позицій, розподіл знайдених стрибків по вільних місцях,
   * нові паперові позиції за ринком.
   *
   * Моделі тут немає зовсім: бот не читає заголовків, тож і оцінювати їй нечого — стрибок обсягу
   * рахує код. Запитів: до maxPositions на супровід плюс по одному (свічки 1h для ATR) на кожну
   * взяту угоду. Паперова торгівля: на біржу нічого не йде.
   */
  private async spikeRun(now: number): Promise<void> {
    const id = "spk" as const;
    const started = Date.now();
    const db = this.env.DB;
    const values = Object.fromEntries(await this.settingsMap());
    const cfg = spikeConfig(values);
    const enabled = values[botEnabledKey(id)] !== "off";
    const fees = botFees(values);
    await this.ctx.storage.put(`bot-last:${id}`, now);
    const iso = (t: number) => new Date(t).toISOString();
    const r3 = (v: number) => Number(v.toFixed(3));
    const market = this.botMarket();
    const errors: string[] = [];
    const statements: D1PreparedStatement[] = [];
    const resolved = { target: 0, stop: 0, timeout: 0 };
    const seen: SpikeCycleDetail["spikes"] = [];
    let cycleR = 0;
    let cycleFee = 0;
    let closedTrades = 0;
    let note: string | null = null;

    // 1. Супровід відкритих позицій за свічками 5m.
    const openRows = await db
      .prepare("SELECT id, opened_at, symbol, side, entry, stop, target, atr_1h, max_hold_hours FROM spk_positions WHERE status = 'open' ORDER BY id")
      .all<SpikePositionRow>();
    let open = 0;
    const openSymbols = new Set<string>();
    for (const r of openRows.results) {
      const order = { side: r.side, entry: r.entry, stop: r.stop, target: r.target };
      try {
        const m5 = await market.candles(r.symbol, "5m", SPIKE_M5_LIMIT);
        const res = resolveEvent({ ...order, entryAt: Date.parse(r.opened_at), maxHoldMs: r.max_hold_hours * HOUR }, m5, now);
        if (res.status === "open" || res.exitPrice === null || res.resultR === null) {
          open++;
          openSymbols.add(r.symbol);
          continue;
        }
        const fee = eventFeeR(order, res.status, res.exitPrice, fees);
        resolved[res.status]++;
        closedTrades++;
        cycleR += res.resultR;
        cycleFee += fee;
        statements.push(
          db
            .prepare("UPDATE spk_positions SET status = ?, closed_at = ?, exit_price = ?, result_r = ?, fee_r = ? WHERE id = ?")
            .bind(res.status, iso(res.resolvedAt ?? now), res.exitPrice, r3(res.resultR), fee, r.id),
        );
      } catch (e) {
        // Без свічок позиція лишається відкритою й займає місце: наступний крок дорахує.
        open++;
        openSymbols.add(r.symbol);
        errors.push(`${r.symbol} 5m: ${String(e)}`.slice(0, 200));
      }
    }

    // 2. Стрибки, які знайшли кроки сканування цього циклу.
    const partKeys = Array.from({ length: Math.max(1, Math.ceil(cfg.topN / cfg.chunk)) }, (_, i) => SPIKE_PART_KEY(i));
    const stored = await this.ctx.storage.get<{ finds: SpikeFind[]; errors: string[] }>(partKeys);
    const finds: SpikeFind[] = [];
    for (const [, part] of stored) {
      finds.push(...part.finds);
      errors.push(...part.errors);
    }
    if (stored.size) await this.ctx.storage.delete([...stored.keys()]);

    // 3. Пауза по монеті: від останньої ВЗЯТОЇ угоди, як у бектесті.
    const cooldownUntil = new Map<string, number>();
    if (cfg.cooldownHours > 0 && finds.length) {
      const rows = await db
        .prepare("SELECT symbol, MAX(opened_at) AS at FROM spk_positions WHERE opened_at >= ? GROUP BY symbol")
        .bind(iso(now - cfg.cooldownHours * HOUR))
        .all<{ symbol: string; at: string }>();
      for (const r of rows.results) cooldownUntil.set(r.symbol, cooldownEnd(Date.parse(r.at), cfg));
    }

    // 4. Розподіл по місцях: сильніші за обсягом ідуть першими.
    const plan = planSpikes(finds, cfg, { open, maxPositions: cfg.maxPositions, openSymbols, cooldownUntil, enabled, now });
    let opened = 0;
    for (const item of plan) {
      const { find } = item;
      let decision = item.decision;
      let positionId: number | null = null;
      if (decision === "traded" && item.side) {
        try {
          // ATR 1h потрібен лише тут: стоп 3 ATR — те саме, що міряв бектест.
          const h1 = await market.candles(find.symbol, "1h", 300);
          const atr1h = atr1hAt(h1, atr(h1), now);
          const order = atr1h === null ? null : eventOrder(item.side, find.lastPrice, atr1h, cfg);
          if (!order || atr1h === null) decision = "no_candles";
          else {
            const body: SpikePositionBody = {
              v: 1,
              spike: {
                at: iso(find.at),
                ageMin: item.ageMin,
                movePct: Number((find.ret * 100).toFixed(2)),
                moveSigma: find.moveMult,
                volMult: find.volMult,
                turnoverM: find.turnoverM,
                price: find.price,
              },
            };
            const inserted = await db
              .prepare(
                `INSERT INTO spk_positions (opened_at, symbol, side, entry, stop, target, atr_1h, max_hold_hours, body)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
              )
              .bind(iso(now), find.symbol, order.side, order.entry, order.stop, order.target, atr1h, cfg.maxHoldHours, JSON.stringify(body))
              .first<{ id: number }>();
            positionId = inserted?.id ?? null;
            opened++;
          }
        } catch (e) {
          decision = "error";
          errors.push(`${find.symbol}: ${String(e)}`.slice(0, 200));
        }
      }
      seen.push({
        symbol: find.symbol,
        at: iso(find.at),
        ageMin: item.ageMin,
        decision,
        side: item.side,
        movePct: Number((find.ret * 100).toFixed(2)),
        moveSigma: find.moveMult,
        volMult: find.volMult,
        turnoverM: find.turnoverM,
      });
      // Той самий стрибок бачить кілька циклів поспіль (вікно свіжості довше за цикл), тож рядок один
      // на стрибок, а рішення в ньому — останнє: відмова «немає місця» могла змінитись на угоду.
      if (seen.length <= SPIKE_LOG_MAX) {
        statements.push(
          db
            .prepare(
              `INSERT INTO spk_spikes (seen_at, spike_at, symbol, side, age_min, move_pct, move_sigma, vol_mult, turnover_m, decision, position_id)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (symbol, spike_at) DO UPDATE SET seen_at = excluded.seen_at, age_min = excluded.age_min,
                 decision = excluded.decision, side = excluded.side, position_id = COALESCE(excluded.position_id, position_id)`,
            )
            .bind(
              iso(now),
              iso(find.at),
              find.symbol,
              item.side,
              item.ageMin,
              Number((find.ret * 100).toFixed(3)),
              find.moveMult,
              find.volMult,
              find.turnoverM,
              decision,
              positionId,
            ),
        );
      }
    }

    if (!enabled && finds.length) note = "бот вимкнено: стрибки лише записуються, відкриті позиції доводяться до закриття";
    else if (seen.length > SPIKE_LOG_MAX) note = `стрибків ${seen.length}: у таблицю пішли перші ${SPIKE_LOG_MAX}`;
    else if (enabled && !stored.size && !openRows.results.length) note = "кроки сканування не знайшли жодного стрибка";

    statements.push(
      db
        .prepare(
          `INSERT INTO spk_days (day, result_r, fee_r, trades, spikes, traded, open) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (day) DO UPDATE SET result_r = result_r + excluded.result_r, fee_r = fee_r + excluded.fee_r,
             trades = trades + excluded.trades, spikes = spikes + excluded.spikes, traded = traded + excluded.traded,
             open = excluded.open`,
        )
        .bind(iso(now).slice(0, 10), r3(cycleR), r3(cycleFee), closedTrades, seen.length, opened, open + opened),
    );
    if (statements.length) await db.batch(statements);

    const detail: SpikeCycleDetail = {
      bot: id,
      spikes: seen.slice(0, 40),
      scanned: { symbols: (await this.spikeUniverse(cfg)).length, parts: stored.size },
      resolved,
      opened,
      open: open + opened,
      resultR: r3(cycleR),
      feeR: r3(cycleFee),
      note,
      errors: errors.slice(0, 20),
    };
    await this.logRun("bot", started, detail, errors.length && !seen.length && !closedTrades ? errors.join("; ") : null, "crypto");
  }


  // ── Breakout Retest ───────────────────────────────────────────────────────

  /** Список найгарячіших монет бота: те, що зберіг останній крок `bot:rts:list`. */
  private async retestList_(): Promise<{ symbols: string[]; at: number; error: string | null }> {
    const stored = await this.ctx.storage.get<{ symbols: string[]; at: number; error?: string | null }>(RETEST_LIST_KEY);
    return { symbols: stored?.symbols ?? [], at: stored?.at ?? 0, error: stored?.error ?? null };
  }

  /**
   * Кроки бота пробою з відкатом на цикл. Як і бот стрибків, він ходить у КОЖНОМУ циклі, а не раз на
   * годину: лімітка живе півгодини, відкат після пробою триває хвилини, і пропущений цикл — це
   * пропущений вхід.
   *
   * Вимкнений бот нових ліміток не ставить, але відкриті позиції доводить до виходу, тож крок run
   * лишається, поки є що супроводжувати; список і сканування при цьому не робляться взагалі.
   */
  private async retestSteps(): Promise<string[]> {
    const values = Object.fromEntries(await this.settingsMap());
    if (values[botEnabledKey("rts")] === "off") {
      const active = await this.env.DB.prepare("SELECT 1 AS x FROM bot_orders WHERE bot = 'rts' AND status IN ('pending', 'open') LIMIT 1").first<{ x: number }>();
      return active ? ["bot:rts:run"] : [];
    }
    const cfg = retestConfig(values);
    const parts = Math.max(1, Math.ceil(cfg.topN / cfg.chunk));
    return ["bot:rts:list", ...Array.from({ length: parts }, (_, i) => `bot:rts:data:${i}`), "bot:rts:run"];
  }

  /**
   * Список монет бота: топ за обігом за добу з тікерів Bybit (один запит на цикл).
   *
   * Чому окремий крок, а не спільний `bot:universe`: той список — топ за капіталізацією з CoinGecko,
   * він оновлюється раз на добу й відповідає на інше питання. Тут потрібні монети, де торгують
   * ЗАРАЗ, і саме обіг за добу їх показує. Контракти (щоб відкинути акції, ETF і стейблкоїни)
   * беруться раз на добу й лежать у сховищі.
   */
  private async retestList(now: number): Promise<void> {
    const values = Object.fromEntries(await this.settingsMap());
    if (values[botEnabledKey("rts")] === "off") return;
    const cfg = retestConfig(values);
    const cached = await this.ctx.storage.get<{ at: number; list: { symbol: string; baseCoin: string }[] }>(RETEST_INSTRUMENTS_KEY);
    const stored = await this.retestList_();
    try {
      let instruments = cached?.list ?? [];
      if (!instruments.length || now - (cached?.at ?? 0) > 24 * HOUR) {
        instruments = await new BybitLinear(this.http).linearUsdt();
        if (instruments.length) await this.ctx.storage.put(RETEST_INSTRUMENTS_KEY, { at: now, list: instruments });
      }
      const tickers = await new BybitLinear(this.http).turnovers();
      const symbols = hotUniverse(tickers, instruments, cfg.topN);
      if (!symbols.length) throw new Error("біржа не віддала жодного контракту з обігом");
      await this.ctx.storage.put(RETEST_LIST_KEY, { at: now, symbols, error: null });
    } catch (e) {
      // Старий список краще за порожній: пробій шукається на тих самих монетах, що були гарячими годину тому.
      await this.ctx.storage.put(RETEST_LIST_KEY, { at: stored.at, symbols: stored.symbols, error: String(e).slice(0, 300) });
    }
  }

  /**
   * Частина списку: свічки 15m кожної монети порції й найсвіжіший пробій у кожній.
   *
   * Чому список ділиться на порції: кожен запуск будильника має власні ліміти (50 зовнішніх запитів,
   * 50 звернень до D1, 10 мс процесора), а тут на монету йде один запит свічок і прохід по вікну.
   */
  private async retestData(index: number, now: number): Promise<void> {
    const values = Object.fromEntries(await this.settingsMap());
    if (values[botEnabledKey("rts")] === "off") return;
    const cfg = retestConfig(values);
    const symbols = (await this.retestList_()).symbols.slice(index * cfg.chunk, (index + 1) * cfg.chunk);
    if (!symbols.length) return;
    const market = this.botMarket();
    const part: { finds: RetestFind[]; errors: string[] } = { finds: [], errors: [] };
    // Не більше трьох монет одночасно, як у скані: спільні IP Cloudflare легко впираються в ліміт частоти Bybit.
    for (let i = 0; i < symbols.length; i += 3) {
      await Promise.all(
        symbols.slice(i, i + 3).map(async (symbol) => {
          try {
            const m15 = await market.candles(symbol, "15m", RETEST_M15_LIMIT);
            const find = latestBreakout(symbol, m15, cfg, now);
            if (find) part.finds.push(find);
          } catch (e) {
            part.errors.push(`${symbol}: ${String(e)}`.slice(0, 200));
          }
        }),
      );
    }
    if (part.finds.length || part.errors.length) await this.ctx.storage.put(RETEST_PART_KEY(index), part);
  }

  /**
   * Крок бота: супровід ліміток і позицій минулого циклу, потім нові лімітки під свіжими максимумами.
   *
   * Ордери лежать у спільному `bot_orders`, як у ботів «труби» й Volume Profile, тож і супровід
   * спільний (`botMaintain`): невиконана лімітка знімається, а позиція ведеться за свічками 15m.
   * Різниця одна, і вона з правил користувача: вихід за часом спрацьовує, лише коли позиція в плюсі.
   * Паперова торгівля: на біржу нічого не йде.
   */
  private async retestRun(now: number): Promise<void> {
    const id = "rts" as const;
    const started = Date.now();
    const db = this.env.DB;
    const values = Object.fromEntries(await this.settingsMap());
    const cfg = retestConfig(values);
    const enabled = values[botEnabledKey(id)] !== "off";
    const fees = botFees(values);
    await this.ctx.storage.put(`bot-last:${id}`, now);
    const iso = (t: number) => new Date(t).toISOString();

    const { statements, resolved, open, errors } = await this.botMaintain(id, "retest", fees, now, {
      profitOnlyTimeout: true,
      hardHoldMs: cfg.hardHoldHours > 0 ? cfg.hardHoldHours * HOUR : 0,
    });

    // Сетапи, які знайшли кроки сканування цього циклу.
    const partKeys = Array.from({ length: Math.max(1, Math.ceil(cfg.topN / cfg.chunk)) }, (_, i) => RETEST_PART_KEY(i));
    const stored = await this.ctx.storage.get<{ finds: RetestFind[]; errors: string[] }>(partKeys);
    const finds: RetestFind[] = [];
    for (const [, part] of stored) {
      finds.push(...part.finds);
      errors.push(...part.errors);
    }
    if (stored.size) await this.ctx.storage.delete([...stored.keys()]);

    // Пауза по монеті: від останньої ВИКОНАНОЇ угоди, бо саме вона означає, що бот уже спробував.
    const cooldownUntil = new Map<string, number>();
    if (cfg.cooldownHours > 0 && finds.length) {
      const rows = await db
        .prepare("SELECT symbol, MAX(filled_at) AS at FROM bot_orders WHERE bot = ? AND filled_at >= ? GROUP BY symbol")
        .bind(id, iso(now - cfg.cooldownHours * HOUR))
        .all<{ symbol: string; at: string }>();
      for (const r of rows.results) cooldownUntil.set(r.symbol, retestCooldownEnd(Date.parse(r.at), cfg));
    }

    const list = await this.retestList_();
    const rank = new Map(list.symbols.map((s, i) => [s, i + 1]));
    const openSymbols = new Set(open.map((o) => o.symbol));
    const plan = planRetest(finds, cfg, { open: open.length, maxPositions: cfg.maxPositions, openSymbols, cooldownUntil, enabled, now, rank });

    const insert = db.prepare(
      `INSERT INTO bot_orders (bot, desk, created_at, symbol, side, bias, near, rank, price, atr, entry, stop, target, expires_at, max_hold_hours, body)
       VALUES (?, 'crypto', ?, ?, ?, 'neutral', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let placed = 0;
    const setups: RetestCycleDetail["setups"] = [];
    for (const item of plan) {
      const { find, order } = item;
      if (order) {
        const body: RetestOrderBody = {
          v: 1,
          setup: {
            at: iso(find.at),
            ageBars: find.ageBars,
            prevHigh: find.prevHigh,
            peak: find.peak,
            rangeAtr: find.rangeAtr,
            breakPct: find.breakPct,
            price: find.lastPrice,
            gapPct: order.gapPct,
            turnoverM: find.turnoverM,
            targetR: order.targetR,
          },
          cfg: {
            lookback: cfg.lookback,
            entryPullback: cfg.entryPullback,
            targetGap: cfg.targetGap,
            stopAtr: cfg.stopAtr,
            maxHoldHours: cfg.maxHoldHours,
            hardHoldHours: cfg.hardHoldHours,
          },
        };
        statements.push(
          insert.bind(
            id, iso(now), find.symbol, order.side, item.rank || 99, find.lastPrice, find.atr15, order.entry, order.stop, order.target,
            iso(now + cfg.orderTtlMin * 60_000), cfg.maxHoldHours, JSON.stringify(body),
          ),
        );
        placed++;
      }
      setups.push({
        symbol: find.symbol,
        rank: item.rank,
        side: find.side,
        at: iso(find.at),
        ageBars: find.ageBars,
        rangeAtr: find.rangeAtr,
        breakPct: find.breakPct,
        gapPct: item.order?.gapPct ?? null,
        targetR: item.order?.targetR ?? null,
        turnoverM: find.turnoverM,
        decision: item.decision,
      });
    }

    let note: string | null = null;
    if (!enabled) note = "бот вимкнено: нові лімітки не ставляться, відкриті позиції доводяться до закриття";
    else if (!list.symbols.length) note = "список монет порожній: біржа не віддала обігів";
    else if (!finds.length) note = "пробоїв у цьому циклі немає";

    if (statements.length) await db.batch(statements);

    const detail: RetestCycleDetail = {
      bot: id,
      setups: setups.slice(0, 40),
      universe: { size: list.symbols.length, at: list.at ? iso(list.at) : null, top: list.symbols.slice(0, 10), error: list.error },
      scanned: { symbols: list.symbols.length, parts: stored.size },
      resolved,
      placed,
      open: open.length + placed,
      note,
      errors: errors.slice(0, 20),
      bias: null,
      chosen: plan.filter((p) => p.decision === "placed").map((p) => p.find.symbol),
    };
    await this.logRun("bot", started, detail, errors.length && !setups.length && !resolved.target && !resolved.stop && !resolved.timeout ? errors.join("; ") : null, "crypto");
  }

  /**
   * Доба Funding Carry: раз на добу, у перший цикл після 00:00 UTC. Спершу нараховується фандинг за відкритими
   * позиціями (історія ставок Bybit), потім за середньою ставкою за lookbackDays вирішується, що закрити й що відкрити.
   * Паперова торгівля: на біржу нічого не йде. Запитів: список спотових пар (раз на добу), марк-ціни (один), історія
   * фандингу по одному на монету списку й відкриту позицію поза ним — до ~35 при списку 20 і 10 позиціях.
   */
  private async carryRun(now: number): Promise<void> {
    const id = "carry" as const;
    await this.ctx.storage.put(`bot-last:${id}`, now);
    const day = Math.floor(now / CARRY_DAY) * CARRY_DAY;
    const lastDay = await this.ctx.storage.get<number>(`cry-day:${id}`);
    if (lastDay !== undefined && lastDay >= day) return;
    const started = Date.now();
    const db = this.env.DB;
    const values = Object.fromEntries(await this.settingsMap());
    const cfg = carryConfig(values);
    const enabled = values[botEnabledKey(id)] !== "off";
    const legCost = carryLegCost({ spotTakerPct: SPOT_TAKER_PCT, perpTakerPct: botFees(values).takerPct, slippagePct: 0 });
    const iso = (t: number) => new Date(t).toISOString();
    const errors: string[] = [];
    const detail: CarryCycleDetail = {
      bot: id, universe: { source: "fallback", size: 0, withSpot: 0, error: null }, ranked: [], entered: [], exited: [], fundingPct: 0, feePct: 0,
      bias: null, chosen: [], placed: 0, open: 0, note: null, errors,
    };
    const open = await db
      .prepare("SELECT id, symbol, share, funding, payments, last_funding_at, fee, opened_at FROM carry_positions WHERE status = 'open' ORDER BY id")
      .all<{ id: number; symbol: string; share: number; funding: number; payments: number; last_funding_at: string | null; fee: number; opened_at: string }>();
    if (!enabled && !open.results.length) {
      await this.ctx.storage.put(`cry-day:${id}`, day);
      return;
    }
    const bybit = new BybitLinear(this.http);
    const universe = await this.ctx.storage.get<BotUniverse>(UNIVERSE_KEY);
    const listed = (universe?.symbols ?? BOT_FALLBACK).slice(0, cfg.topN);
    detail.universe = { source: universe?.source ?? "fallback", size: listed.length, withSpot: 0, error: universe?.error ?? null };

    // Спотові пари Bybit: раз на добу, у сховищі рушія. Без них нових входів немає, а супровід працює.
    let spot = await this.ctx.storage.get<{ at: number; bases: string[] }>("carry-spot");
    if (!spot || now - spot.at > 20 * HOUR) {
      try {
        spot = { at: now, bases: [...(await bybit.spotUsdt()).keys()] };
        await this.ctx.storage.put("carry-spot", spot);
      } catch (e) {
        errors.push(`спот: ${String(e)}`.slice(0, 200));
      }
    }
    const spotSet = new Set(spot?.bases ?? []);
    const withSpot = listed.filter((s) => spotSet.has(spotBase(s)));
    detail.universe.withSpot = withSpot.length;

    let marks = new Map<string, { markPrice: number }>();
    try {
      marks = await bybit.funding();
    } catch (e) {
      errors.push(`ціни: ${String(e)}`.slice(0, 200));
    }

    // Історія ставок: для вікна рішення і для нарахувань з останнього врахованого.
    const look = cfg.lookbackDays * CARRY_DAY;
    const symbols = [...new Set([...withSpot, ...open.results.map((p) => p.symbol)])];
    const history = new Map<string, FundingEvent[] | null>();
    for (let i = 0; i < symbols.length; i += 3) {
      await Promise.all(
        symbols.slice(i, i + 3).map(async (symbol) => {
          const pos = open.results.find((p) => p.symbol === symbol);
          const since = Math.min(now - look, pos ? (pos.last_funding_at ? Date.parse(pos.last_funding_at) + 1 : Date.parse(pos.opened_at)) : Infinity);
          try {
            const ev = await bybit.fundingHistory(symbol, since, now, pos ? 3 : 1);
            history.set(symbol, ev.map((e) => ({ at: e.at, paid: e.rate })));
          } catch (e) {
            // Помилка запиту — не привід закривати позицію: монета просто пропускає цю добу.
            history.set(symbol, null);
            errors.push(`${symbol}: ${String(e)}`.slice(0, 200));
          }
        }),
      );
    }
    const aprOf = new Map<string, number | null>();
    for (const [symbol, ev] of history) if (ev) aprOf.set(symbol, fundingApr(ev, now - look, now));
    detail.ranked = symbols
      .filter((s) => history.get(s))
      .map((s) => ({ symbol: s, apr: aprOf.get(s) ?? null, spot: spotSet.has(spotBase(s)), open: open.results.some((p) => p.symbol === s) }))
      .sort((a, b) => (b.apr ?? -Infinity) - (a.apr ?? -Infinity));

    // 1. Нарахування за відкритими позиціями.
    const statements: D1PreparedStatement[] = [];
    const state = new Map(open.results.map((p) => [p.symbol, { ...p }]));
    for (const p of state.values()) {
      const ev = history.get(p.symbol);
      if (!ev) continue;
      const from = p.last_funding_at ? Date.parse(p.last_funding_at) : Date.parse(p.opened_at);
      const fresh = ev.filter((e) => e.at > from && e.at <= now);
      if (!fresh.length) continue;
      const paid = fresh.reduce((sum, e) => sum + e.paid, 0);
      p.funding += paid;
      p.payments += fresh.length;
      p.last_funding_at = iso(Math.max(...fresh.map((e) => e.at)));
      detail.fundingPct += paid * p.share * 100;
    }

    // 2. Рішення. Монета з помилкою запиту в плані не бере участі: її позиція лишається.
    const known = [...state.keys()].filter((s) => history.get(s));
    const plan = planCarry(known, aprOf, enabled ? withSpot.filter((s) => history.get(s)) : [], { ...cfg, maxPositions: cfg.maxPositions - (state.size - known.length) });
    const close = db.prepare("UPDATE carry_positions SET status = 'closed', closed_at = ?, exit_apr = ?, exit_price = ?, funding = ?, payments = ?, last_funding_at = ?, fee = ?, reason = ? WHERE id = ?");
    const keep = db.prepare("UPDATE carry_positions SET funding = ?, payments = ?, last_funding_at = ? WHERE id = ?");
    for (const p of state.values()) {
      if (plan.exit.includes(p.symbol)) {
        const apr = aprOf.get(p.symbol) ?? null;
        p.fee += legCost;
        detail.feePct += legCost * p.share * 100;
        const reason = apr === null ? "no_data" : "below_exit";
        detail.exited.push({ symbol: p.symbol, apr: apr === null ? null : Number(apr.toFixed(2)), reason, netPct: Number(carryNetPct(p).toFixed(4)) });
        statements.push(close.bind(iso(now), apr, marks.get(p.symbol)?.markPrice ?? null, p.funding, p.payments, p.last_funding_at, p.fee, reason, p.id));
      } else {
        statements.push(keep.bind(p.funding, p.payments, p.last_funding_at, p.id));
      }
    }
    const insert = db.prepare("INSERT INTO carry_positions (opened_at, symbol, share, entry_apr, entry_price, fee, last_funding_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
    const share = 1 / cfg.maxPositions;
    for (const symbol of plan.enter) {
      const apr = aprOf.get(symbol)!;
      detail.entered.push({ symbol, apr: Number(apr.toFixed(2)) });
      detail.feePct += legCost * share * 100;
      // Нарахування до входу позиції не належать.
      statements.push(insert.bind(iso(now), symbol, share, apr, marks.get(symbol)?.markPrice ?? null, legCost, iso(now)));
    }
    const openAfter = [...state.keys()].filter((s) => !plan.exit.includes(s)).concat(plan.enter);
    detail.chosen = openAfter;
    detail.placed = plan.enter.length;
    detail.open = openAfter.length;
    detail.fundingPct = Number(detail.fundingPct.toFixed(4));
    detail.feePct = Number(detail.feePct.toFixed(4));
    if (!enabled) detail.note = "бот вимкнений: нових позицій немає, відкриті ведуться до виходу";
    else if (!spotSet.size) detail.note = "немає списку спотових пар Bybit: нових позицій немає";
    statements.push(
      db
        .prepare(
          "INSERT INTO carry_days (day, funding_pct, fee_pct, positions) VALUES (?, ?, ?, ?) ON CONFLICT (day) DO UPDATE SET funding_pct = funding_pct + excluded.funding_pct, fee_pct = fee_pct + excluded.fee_pct, positions = excluded.positions",
        )
        .bind(iso(day).slice(0, 10), detail.fundingPct, detail.feePct, openAfter.length),
    );
    await db.batch(statements);
    await this.ctx.storage.put(`cry-day:${id}`, day);
    await this.logRun("bot", started, detail, null, "crypto");
  }

  /**
   * Доба Trend Basket: раз на добу, у перший цикл після 00:00 UTC. Переоцінка позицій за марк-ціною й нарахування
   * фандингу, потім сигнал (закриття вище середньої) і частки за волатильністю на денних свічках Bybit (кеш), перебалансування
   * зі смугою. Виконання паперове — за марк-ціною в момент циклу. Запитів: марк-ціни (один), денні свічки монет списку
   * (з кешу — лише нові) і історія фандингу по позиціях — до ~30 при списку 10.
   */
  private async trendRun(now: number): Promise<void> {
    const id = "trend" as const;
    await this.ctx.storage.put(`bot-last:${id}`, now);
    const day = Math.floor(now / TREND_DAY) * TREND_DAY;
    const lastDay = await this.ctx.storage.get<number>(`trb-day:${id}`);
    if (lastDay !== undefined && lastDay >= day) return;
    const started = Date.now();
    const db = this.env.DB;
    const values = Object.fromEntries(await this.settingsMap());
    const cfg = trendConfig(values);
    const enabled = values[botEnabledKey(id)] !== "off";
    const cost = botFees(values).takerPct / 100;
    const iso = (t: number) => new Date(t).toISOString();
    const errors: string[] = [];
    const detail: TrendCycleDetail = {
      bot: id, universe: { source: "fallback", size: 0, error: null }, ranked: [], entered: [], exited: [], resized: [], pnlPct: 0, feePct: 0, fundingPct: 0, exposure: 0,
      bias: null, chosen: [], placed: 0, open: 0, note: null, errors,
    };
    type Holding = { id: number; symbol: string; side: "long" | "short"; units: number; last_price: number; last_funding_at: string | null; opened_at: string; pnl: number; fee: number; funding: number; resizes: number };
    const open = await db
      .prepare("SELECT id, symbol, side, units, last_price, last_funding_at, opened_at, pnl, fee, funding, resizes FROM trend_holdings WHERE status = 'open' ORDER BY id")
      .all<Holding>();
    if (!enabled && !open.results.length) {
      await this.ctx.storage.put(`trb-day:${id}`, day);
      return;
    }
    const bybit = new BybitLinear(this.http);
    let marks: Map<string, { markPrice: number }>;
    try {
      marks = await bybit.funding();
    } catch (e) {
      // Без цін ні переоцінки, ні виконання: спробуємо наступної години.
      await this.logRun("bot", started, { ...detail, note: "немає марк-цін Bybit" }, `ціни: ${String(e)}`.slice(0, 300), "crypto");
      return;
    }
    const universe = await this.ctx.storage.get<BotUniverse>(UNIVERSE_KEY);
    const list = universe?.symbols ?? BOT_FALLBACK;
    const top = list.slice(0, cfg.topN);
    const wide = new Set(list.slice(0, cfg.topN * 2));
    detail.universe = { source: universe?.source ?? "fallback", size: top.length, error: universe?.error ?? null };
    const held = new Map(open.results.map((h) => [h.symbol, { ...h }]));
    const evaluate = [...new Set([...top, ...[...held.keys()].filter((s) => wide.has(s))])];

    // Денні свічки через кеш рушія; потрібна свіжа свічка вчорашньої доби.
    const market = this.botMarket();
    const need = Math.max(cfg.smaDays, cfg.volDays + 1) + 5;
    const states = new Map<string, TrendState>();
    const failed = new Set<string>();
    for (let i = 0; i < evaluate.length; i += 3) {
      await Promise.all(
        evaluate.slice(i, i + 3).map(async (symbol) => {
          try {
            const daily = (await market.candles(symbol, "1d", need)).filter((c) => c.openTime < day);
            const last = daily[daily.length - 1];
            const st = last && last.openTime === day - TREND_DAY ? trendState({ symbol, daily }, cfg) : null;
            if (st) states.set(symbol, st);
            else errors.push(`${symbol}: замало свіжих денних свічок`);
          } catch (e) {
            failed.add(symbol);
            errors.push(`${symbol}: ${String(e)}`.slice(0, 200));
          }
        }),
      );
    }
    const targets = enabled ? trendTargets([...states.values()], cfg) : new Map<string, number>();

    const statements: D1PreparedStatement[] = [];
    const update = db.prepare("UPDATE trend_holdings SET units = ?, last_price = ?, last_funding_at = ?, pnl = ?, fee = ?, funding = ?, resizes = ? WHERE id = ?");
    const close = db.prepare(
      "UPDATE trend_holdings SET status = 'closed', closed_at = ?, exit_price = ?, units = 0, last_price = ?, last_funding_at = ?, pnl = ?, fee = ?, funding = ?, resizes = ?, reason = ? WHERE id = ?",
    );
    const insert = db.prepare("INSERT INTO trend_holdings (symbol, side, opened_at, entry_price, entry_weight, units, last_price, last_funding_at, fee) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const weights = new Map<string, number>();
    const opened = (symbol: string, w: number, price: number) => {
      const fee = Math.abs(w) * cost;
      detail.feePct += fee * 100;
      detail.entered.push({ symbol, weight: Number(w.toFixed(4)) });
      weights.set(symbol, w);
      statements.push(insert.bind(symbol, w > 0 ? "long" : "short", iso(now), price, Math.abs(w), w / price, price, iso(now), fee));
    };

    // 1. Переоцінка, фандинг і рішення по відкритих позиціях.
    for (const h of held.values()) {
      const mark = marks.get(h.symbol)?.markPrice;
      if (!mark) {
        // Контракту більше немає: закриваємо за останньою ціною.
        detail.exited.push({ symbol: h.symbol, reason: "no_data", pnlPct: Number(((h.pnl - h.fee + h.funding) * 100).toFixed(4)) });
        statements.push(close.bind(iso(now), h.last_price, h.last_price, h.last_funding_at, h.pnl, h.fee, h.funding, h.resizes, "no_data", h.id));
        continue;
      }
      const move = h.units * (mark - h.last_price);
      h.pnl += move;
      detail.pnlPct += move * 100;
      try {
        const since = h.last_funding_at ? Date.parse(h.last_funding_at) + 1 : Date.parse(h.opened_at);
        const ev = await bybit.fundingHistory(h.symbol, since, now, 3);
        if (ev.length) {
          const paid = -ev.reduce((sum, e) => sum + e.rate, 0) * h.units * mark;
          h.funding += paid;
          detail.fundingPct += paid * 100;
          h.last_funding_at = iso(Math.max(...ev.map((e) => e.at)));
        }
      } catch (e) {
        // Нарахування не пропадуть: наступна доба візьме їх з того самого моменту.
        errors.push(`${h.symbol} фандинг: ${String(e)}`.slice(0, 200));
      }
      const cur = h.units * mark;
      // Монета без свіжих свічок (помилка запиту чи затримка біржі) лишається як є; поза ширшим списком — ціль 0.
      const keep = enabled && wide.has(h.symbol) && (failed.has(h.symbol) || !states.has(h.symbol));
      const target = keep ? cur : wide.has(h.symbol) ? (targets.get(h.symbol) ?? 0) : 0;
      const w = keep ? cur : withBand(cur, target, cfg.band);
      if (w !== 0 && Math.sign(w) === Math.sign(cur)) {
        if (w !== cur) {
          const fee = Math.abs(w - cur) * cost;
          h.fee += fee;
          detail.feePct += fee * 100;
          h.resizes++;
          detail.resized.push({ symbol: h.symbol, from: Number(cur.toFixed(4)), to: Number(w.toFixed(4)) });
        }
        weights.set(h.symbol, w);
        statements.push(update.bind(w / mark, mark, h.last_funding_at, h.pnl, h.fee, h.funding, h.resizes, h.id));
        continue;
      }
      const fee = Math.abs(cur) * cost;
      h.fee += fee;
      detail.feePct += fee * 100;
      const reason = !enabled ? "disabled" : !wide.has(h.symbol) ? "dropped" : h.side === "long" ? "below_sma" : "above_sma";
      detail.exited.push({ symbol: h.symbol, reason, pnlPct: Number(((h.pnl - h.fee + h.funding) * 100).toFixed(4)) });
      statements.push(close.bind(iso(now), mark, mark, h.last_funding_at, h.pnl, h.fee, h.funding, h.resizes, reason, h.id));
      // Зміна знака — новий епізод.
      if (w !== 0) opened(h.symbol, w, mark);
    }

    // 2. Нові позиції.
    for (const [symbol, w] of targets) {
      if (w === 0 || held.has(symbol)) continue;
      const mark = marks.get(symbol)?.markPrice;
      if (!mark) continue;
      opened(symbol, w, mark);
    }

    detail.ranked = evaluate
      .map((symbol) => {
        const st = states.get(symbol);
        return {
          symbol, close: st?.close ?? 0, sma: st?.sma ?? 0, vol: st?.vol ?? 0, dir: st?.dir ?? null,
          target: targets.has(symbol) ? Number(targets.get(symbol)!.toFixed(4)) : null, weight: Number((weights.get(symbol) ?? 0).toFixed(4)),
        };
      })
      .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight) || (b.sma ? b.close / b.sma : 0) - (a.sma ? a.close / a.sma : 0));
    detail.exposure = Number([...weights.values()].reduce((sum, w) => sum + Math.abs(w), 0).toFixed(4));
    detail.chosen = [...weights.keys()];
    detail.placed = detail.entered.length;
    detail.open = weights.size;
    detail.pnlPct = Number(detail.pnlPct.toFixed(4));
    detail.feePct = Number(detail.feePct.toFixed(4));
    detail.fundingPct = Number(detail.fundingPct.toFixed(4));
    if (!enabled) detail.note = "бот вимкнений: позиції закриваються, нових немає";
    statements.push(
      db
        .prepare(
          "INSERT INTO trend_days (day, pnl_pct, fee_pct, funding_pct, exposure, positions) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (day) DO UPDATE SET pnl_pct = pnl_pct + excluded.pnl_pct, fee_pct = fee_pct + excluded.fee_pct, funding_pct = funding_pct + excluded.funding_pct, exposure = excluded.exposure, positions = excluded.positions",
        )
        .bind(iso(day).slice(0, 10), detail.pnlPct, detail.feePct, detail.fundingPct, detail.exposure, weights.size),
    );
    await db.batch(statements);
    await this.ctx.storage.put(`trb-day:${id}`, day);
    await this.logRun("bot", started, detail, null, "crypto");
  }

  /**
   * Година бота родини Channel (c2010, cm5, cm10). Спершу супровід кожної відкритої позиції: вхід за першою ціною
   * після постановки (свічки 15m), стоп за свічками 15m, перерахунок стопа після кожного денного закриття.
   * Потім, у першу годину нової доби UTC, — сигнали на денних свічках, що закрились, по всіх монетах бота.
   *
   * Місця розподіляються так: монета не бере нового входу, поки в ній уже `maxUnits` позицій, і бот не бере нового
   * входу, поки разом відкрито `maxPositions`. Якщо в один день сигналів більше, ніж місць, пріоритет має порядок
   * монет у налаштуваннях. Зайнятість рахується станом на закриття доби, а не на зараз: позиція, що вийшла вже
   * після закриття, місце на той момент займала.
   *
   * Паперова торгівля: на біржу нічого не йде. Фандинг за історичними ставками Bybit рахується на виході.
   */
  private async channelRun(id: ChannelBotId, now: number): Promise<void> {
    const started = Date.now();
    const db = this.env.DB;
    const values = Object.fromEntries(await this.settingsMap());
    const cfg = channelCfg(id, values);
    const enabled = values[botEnabledKey(id)] !== "off";
    const fees = botFees(values);
    await this.ctx.storage.put(`bot-last:${id}`, now);
    const errors: string[] = [];
    const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString());
    const detail: ChannelCycleDetail = {
      bot: id, coins: [], resolved: { filled: 0, stop: 0, cancelled: 0 }, trailed: [], bias: null, chosen: cfg.symbols, placed: 0, open: 0, note: null, errors,
    };
    const market = this.botMarket();

    // 1. Денні свічки всіх монет бота: з них і сигнал, і перерахунок стопа.
    const daily = new Map<string, Candle[]>();
    await Promise.all(
      cfg.symbols.map(async (symbol) => {
        try {
          daily.set(symbol, await market.candles(symbol, "1d", CHANNEL_D1_LIMIT));
        } catch (e) {
          // Без свічок монети її стан не змінюємо: наступна година дорахує.
          errors.push(`${symbol}: немає денних свічок: ${String(e)}`.slice(0, 200));
        }
      }),
    );
    if (!daily.size) {
      detail.note = `немає денних свічок жодної монети (${cfg.symbols.length})`;
      await this.logRun("bot", started, detail, detail.note, "crypto");
      return;
    }
    // Доба в усіх монет одна (UTC), тож межу «після закриття» беремо за найсвіжішою свічкою.
    const lastDaily = [...daily.values()].map((c) => c[c.length - 1]).filter((c): c is Candle => c !== undefined);
    const tClose = lastDaily.length ? Math.max(...lastDaily.map((c) => c.closeTime)) : now;

    // 2. Робочі ордери. Разом з активними беремо виходи після закриття доби t: позиція тоді ще займала місце.
    const rows = await db
      .prepare(
        "SELECT id, symbol, created_at, side, entry, stop, trail_stop, expires_at, status, filled_at, resolved_at, body FROM bot_orders WHERE bot = ? AND (status IN ('pending', 'open') OR (status = 'stop' AND resolved_at > ?)) ORDER BY id",
      )
      .bind(id, iso(tClose))
      .all<{ id: number; symbol: string; created_at: string; side: "long" | "short"; entry: number; stop: number; trail_stop: number | null; expires_at: string; status: string; filled_at: string | null; resolved_at: string | null; body: string }>();

    // 3. Свічки 15m — лише монетам із робочими ордерами: решті вони цієї години не потрібні, а запити й час дорогі.
    const active = rows.results.filter((r) => r.status === "pending" || r.status === "open");
    const m15 = new Map<string, Candle[]>();
    const m15Limit = cfg.symbols.length > 1 ? CHANNEL_M15_MULTI : CHANNEL_M15_LIMIT;
    await Promise.all(
      [...new Set(active.map((r) => r.symbol))].map(async (symbol) => {
        try {
          m15.set(symbol, await market.candles(symbol, "15m", m15Limit));
        } catch (e) {
          errors.push(`${symbol}: немає свічок 15m: ${String(e)}`.slice(0, 200));
        }
      }),
    );

    // 4. Супровід. Кожен ордер веде сам себе: з пірамідингом у монети їх кілька, у кожного свій стоп і свій R.
    const update = db.prepare("UPDATE bot_orders SET status = ?, entry = ?, filled_at = ?, resolved_at = ?, exit_price = ?, result_r = ?, fee_r = ?, trail_stop = ?, body = ? WHERE id = ?");
    const statements: D1PreparedStatement[] = [];
    /** Скільки позицій монети було зайнято на закритті доби; ключ — символ. */
    const held = new Map<string, number>();
    const take = (symbol: string) => held.set(symbol, (held.get(symbol) ?? 0) + 1);
    const positions = new Map<string, ChannelPositionState[]>();
    for (const r of rows.results) {
      const price = m15.get(r.symbol)?.at(-1)?.close ?? daily.get(r.symbol)?.at(-1)?.close ?? null;
      const dailyOf = daily.get(r.symbol);
      const m15Of = m15.get(r.symbol) ?? [];
      // Вихід після закриття доби: місце на момент рішення було зайняте.
      if (r.status === "stop") {
        take(r.symbol);
        continue;
      }
      if (r.status !== "pending" && r.status !== "open") continue;
      if (!dailyOf) {
        // Монета без свічок: стан лишаємо як є, але місце вона займає.
        take(r.symbol);
        continue;
      }
      const priceAt = (at: number) => m15Of.find((c) => c.openTime === at)?.open ?? dailyOf.find((c) => c.openTime <= at && at <= c.closeTime)?.open ?? null;
      const body = JSON.parse(r.body) as ChannelOrderBody;
      let status: "pending" | "open" | "cancelled" | "stop" = r.status;
      let track = body.track;
      let filledAt = r.filled_at ? Date.parse(r.filled_at) : null;
      let resolvedAt: number | null = null;
      let exitPrice: number | null = null;
      let resultR: number | null = null;
      let feeRValue: number | null = null;
      if (status === "pending") {
        const f = fillChannel({ side: r.side, stop: r.stop, placedAt: Date.parse(r.created_at), expiresAt: Date.parse(r.expires_at) }, m15Of, now);
        if (f.status === "cancelled") {
          body.skip = f.reason;
          status = "cancelled";
          resolvedAt = f.at;
          detail.resolved.cancelled++;
        } else if (f.status === "open") {
          status = "open";
          filledAt = f.filledAt;
          track = openTrack(r.side, f.entry, r.stop, f.filledAt, body.signal.day);
          detail.resolved.filled++;
        }
      }
      if (status === "open" && track && filledAt !== null) {
        const adv = advanceChannel(track, dailyOf, m15Of, now, body.cfg.exitDays);
        let funding: ChannelFunding | null = null;
        if (adv.exit) {
          try {
            const events = await new BybitLinear(this.http).fundingHistory(r.symbol, filledAt, adv.exit.to);
            funding = channelFunding(adv.track, events, filledAt, adv.exit, now, (at) => priceAt(at) ?? adv.track.entry);
          } catch (e) {
            // Без ставок вихід не записуємо: наступна година перевірить ту саму свічку знову.
            errors.push(`${r.symbol} фандинг: ${String(e)}`.slice(0, 200));
          }
        }
        if (adv.exit && funding) {
          status = "stop";
          resolvedAt = adv.exit.to;
          exitPrice = adv.exit.price;
          resultR = channelR(adv.track, adv.exit.price);
          // Фандинг у R іде разом із комісіями: чистий результат = result_r − fee_r.
          feeRValue = Number((channelFeeR(adv.track, adv.exit.price, fees) - funding.r).toFixed(4));
          body.exit = adv.exit;
          body.funding = funding;
          detail.resolved.stop++;
          if (adv.exit.to > tClose) take(r.symbol);
        }
        if (!adv.exit || funding) {
          track = adv.track;
          const trailed = adv.trailed.map((x) => ({ day: new Date(x.day).toISOString().slice(0, 10), stop: x.stop }));
          body.trailed.push(...trailed);
          detail.trailed.push(...trailed.map((x) => ({ symbol: r.symbol, ...x })));
        }
        body.track = track;
      }
      if (status === "pending" || status === "open") {
        take(r.symbol);
        const list = positions.get(r.symbol) ?? [];
        list.push({
          id: r.id,
          side: r.side,
          status,
          entry: track?.entry ?? r.entry,
          stop: track?.stop ?? r.stop,
          initialStop: r.stop,
          filledAt: iso(filledAt),
          r: status === "open" && track && price !== null ? channelR(track, price) : null,
        });
        positions.set(r.symbol, list);
        detail.open++;
      }
      if (status === r.status && status === "pending") continue;
      statements.push(update.bind(status, track?.entry ?? r.entry, iso(filledAt), iso(resolvedAt), exitPrice, resultR, feeRValue, track?.stop ?? r.trail_stop, JSON.stringify(body), r.id));
    }
    let openTotal = [...held.values()].reduce((a, b) => a + b, 0);

    // 5. Сигнали свіжих денних свічок — раз на добу на монету, у порядку списку.
    // Доба запам'ятовується окремо по кожній монеті: якщо свічка однієї прийшла з запізненням, вона дочекається
    // свого циклу, а не загубить сигнал через те, що решта монет добу вже закрила.
    const legacyDay = await this.ctx.storage.get<number>(`chn-day:${id}`);
    const seen = (await this.ctx.storage.get<Record<string, number>>(`chn-days:${id}`)) ?? {};
    const lastDayOf = (symbol: string) => seen[symbol] ?? legacyDay;
    const signals = new Map<string, ChannelCoinState["signal"]>();
    const insert = db.prepare(
      `INSERT INTO bot_orders (bot, desk, created_at, symbol, side, bias, near, rank, price, atr, entry, stop, target, expires_at, max_hold_hours, trail_stop, body)
       VALUES (?, 'crypto', ?, ?, ?, 'neutral', NULL, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?)`,
    );
    let newDay = false;
    for (const [rank, symbol] of cfg.symbols.entries()) {
      const d = daily.get(symbol);
      const t = d?.[d.length - 1];
      const last = lastDayOf(symbol);
      if (!d || !t || (last !== undefined && t.openTime <= last)) continue;
      seen[symbol] = t.openTime;
      newDay = true;
      const s = channelSignal(d, cfg.entryDays);
      if (!s) {
        if (!detail.note) detail.note = `${symbol}: для сигналу потрібно ${cfg.entryDays + 1} послідовних денних свічок`;
        continue;
      }
      let action: ChannelAction = "none";
      let note: string | null = null;
      if (s.side) {
        const units = held.get(symbol) ?? 0;
        // Вікно входу міряється від закриття доби САМОЇ монети: у монети із запізнілою свічкою воно вже могло минути.
        ({ action, note } = channelAdmit({ enabled, units, open: openTotal, cfg, sinceClose: now - (t.closeTime + 1) }));
        if (action === "placed") {
          const stop = channelStop(d, s.side, cfg.exitDays);
          const atrs = atr(d, 14);
          const a = atrs.length ? atrs[atrs.length - 1]! : null;
          if (stop === null) {
            action = "expired";
            note = `для стопа потрібно ${cfg.exitDays} послідовних денних свічок`;
          } else {
            const body: ChannelOrderBody = {
              v: 1, kind: "channel", signal: s, cfg: { entryDays: cfg.entryDays, exitDays: cfg.exitDays },
              atrPct: a === null ? null : Number(((a / s.close) * 100).toFixed(3)), track: null, trailed: [], exit: null, funding: null, skip: null,
            };
            statements.push(insert.bind(id, iso(now), symbol, s.side, rank + 1, s.close, a ?? 0, s.close, stop, iso(now + HOUR), stop, JSON.stringify(body)));
            detail.placed++;
            detail.open++;
            take(symbol);
            openTotal++;
          }
        }
      }
      signals.set(symbol, { side: s.side, close: s.close, upper: s.upper, lower: s.lower, day: new Date(s.day).toISOString().slice(0, 10), action, note });
    }

    for (const symbol of cfg.symbols) {
      const d = daily.get(symbol);
      detail.coins.push({
        symbol,
        price: m15.get(symbol)?.at(-1)?.close ?? d?.at(-1)?.close ?? null,
        levels: d ? nextLevels(d, cfg) : null,
        signal: signals.get(symbol) ?? null,
        positions: positions.get(symbol) ?? [],
      });
    }
    if (statements.length) await db.batch(statements);
    // Добу запам'ятовуємо лише після того, як сигнали записано: інакше збій посеред кроку з'їв би їх.
    if (newDay) await this.ctx.storage.put(`chn-days:${id}`, seen);
    if (!enabled && !detail.note) detail.note = "бот вимкнено: нових входів немає, відкриті позиції ведуться до стопа";
    await this.logRun("bot", started, detail, null, "crypto");
  }

  // ── Реальна торгівля ─────────────────────────────────────────────────────

  /**
   * Торговий рахунок біржі. Ключі беруться з секретів і нікуди більше не йдуть: ні в базу, ні в
   * журнал, ні у відповідь API. Без пари ключів повертається null — бот тоді нічого не робить,
   * хоч би що стояло в його налаштуваннях.
   */
  /** Пара ключів із секретів. Значення йде лише на підпис запиту й більше нікуди. */
  private secretPair(exchange: LiveExchange): { key?: string; secret?: string } {
    return exchange === "binance"
      ? { key: this.env.BINANCE_API_KEY, secret: this.env.BINANCE_API_SECRET }
      : { key: this.env.BYBIT_API_KEY, secret: this.env.BYBIT_API_SECRET };
  }

  /** Чи задано пару ключів у секретах. Для стану на сторінці: самих значень не несе. */
  private secretPresence(): SecretPresence {
    return {
      bybit: !!(this.env.BYBIT_API_KEY && this.env.BYBIT_API_SECRET),
      binance: !!(this.env.BINANCE_API_KEY && this.env.BINANCE_API_SECRET),
    };
  }

  /**
   * Клієнт біржі. Ключ береться з таблиці `exchange_keys` (додається на сторінці), а якщо там
   * нічого немає — із секретів. Демо-адресу задає лише ключ зі сторінки: у секреті її задати нічим.
   */
  private async liveAccount(exchange: LiveExchange): Promise<{ account: ExchangeAccount; demo: boolean } | null> {
    const creds = await credentials(this.env.DB, exchange, this.secretPair(exchange));
    if (!creds) return null;
    const base = exchangeHost(exchange, creds.demo);
    const account =
      exchange === "binance"
        ? new BinanceAccount(creds.key, creds.secret, this.http, base)
        : new BybitAccount(creds.key, creds.secret, this.http, base);
    return { account, demo: creds.demo };
  }

  /** Стан ключів обох бірж для застосунку: джерело, хвіст, демо-режим. Без значень. */
  async exchangeKeys(): Promise<Record<LiveExchange, ExchangeKeyState>> {
    return await keyStates(this.env.DB, this.secretPresence());
  }

  /**
   * Пробний запит до біржі: чи приймає вона ключ. Віддає лише «так/ні», режим рахунку й вільні
   * кошти. Ключа в тексті помилки немає — клієнти бірж його туди не пишуть (є тест саме на це).
   */
  async testExchange(exchange: LiveExchange): Promise<{ ok: boolean; demo: boolean; availableUsd?: number; equityUsd?: number; error?: string }> {
    const made = await this.liveAccount(exchange);
    if (!made) return { ok: false, demo: false, error: "ключів немає: ні на сторінці, ні в секретах" };
    try {
      const funds = await made.account.available();
      return { ok: true, demo: made.demo, availableUsd: funds.free, equityUsd: funds.equity };
    } catch (e) {
      return { ok: false, demo: made.demo, error: (e instanceof Error ? e.message : String(e)).slice(0, 300) };
    }
  }

  /**
   * Закриті позиції рахунку з результатом, який порахувала біржа (сторінка бота в «Трейдінгу»).
   *
   * Запит іде звідси, як і всі інші назовні, і робиться лише на відкриття сторінки — не в циклі:
   * це погляд на рахунок, а не частина торгівлі, і жодного рішення з нього не випливає. Список
   * рахунковий, а не ботовий: біржа закриті позиції ботами не підписує (`orderLinkId` у цьому
   * звіті немає), тож хто з ботів зробив рядок, розбирає вже застосунок за власним журналом.
   */
  async closedPnl(exchange: LiveExchange, limit: number): Promise<{ rows: ClosedPnl[]; error?: string }> {
    const made = await this.liveAccount(exchange);
    if (!made) return { rows: [], error: "ключів немає: ні на сторінці, ні в секретах" };
    if (!made.account.closedPnl) return { rows: [], error: `${made.account.name} списку закритих позицій не віддає` };
    try {
      return { rows: await made.account.closedPnl(limit) };
    } catch (e) {
      return { rows: [], error: (e instanceof Error ? e.message : String(e)).slice(0, 300) };
    }
  }

  /**
   * Крок `live:<бот>`: прочитати намір бота з його ж паперових таблиць і повторити його на біржі.
   * Стратегія тут не змінюється й не додається — див. `src/worker/live/`.
   *
   * Головний вимикач перевіряється ще раз, уже на виконанні: між плануванням циклу й цим кроком
   * могли минути хвилини, і вимкнути торгівлю мають змогу зупинити саме її, а не лише наступний цикл.
   */
  private async liveRun(bot: LiveBotId, now: number): Promise<void> {
    const started = Date.now();
    const values = Object.fromEntries(await this.settingsMap());
    const cfg = liveConfig(bot, values);
    if (!liveActive(values[LIVE_ENABLED_KEY] === "on", cfg)) return;
    // Монети сусідніх ботів: рахунок в односторонньому режимі один на всіх, тож позиція в ньому
    // спільна. Без цього бот, у якого наміру по монеті немає, закривав би чужу позицію щоциклу.
    const claims = (await this.ctx.storage.get<Record<string, string[]>>(LIVE_CLAIMS_KEY)) ?? {};
    const foreign = new Set(Object.entries(claims).flatMap(([id, list]) => (id === bot ? [] : list)));
    const made = await this.liveAccount(cfg.exchange);
    if (!made) {
      const detail: Pick<LiveCycleDetail, "bot" | "status"> & { note: string } = {
        bot,
        status: cfg.status,
        note: `ключі ${cfg.exchange} не задано: додай їх у «Трейдінгу» або через wrangler secret put`,
      };
      await this.logRun("live", started, detail, detail.note);
      return;
    }
    let detail: LiveCycleDetail | undefined;
    let error: string | null = null;
    try {
      detail = await runLive({ db: this.env.DB, account: made.account, bot, cfg, values, foreign, now });
      await this.ctx.storage.put<Record<string, string[]>>(LIVE_CLAIMS_KEY, { ...claims, [bot]: detail.claims });
      if (detail.errors.length) error = detail.errors.join("; ").slice(0, 2000);
    } catch (e) {
      error = String(e).slice(0, 500);
    }
    await this.logRun("live", started, detail ?? { bot, status: cfg.status }, error);
  }

  // ── Фон ринку ────────────────────────────────────────────────────────────

  /**
   * Домінація BTC, зміна капіталізації й індекс страху і жадібності — для шкал настрою на сторінці
   * «AI Analyst». Раніше ці числа приходили зі звітів (двічі на добу); звітів немає, тож крок бере їх
   * сам, але не частіше ніж раз на `CONTEXT_TTL_MS`: це два зовнішні запити, а числа добові.
   * Збій джерела не псує цикл — у журналі лишається рядок з помилкою, а застосунок показує попередні.
   */
  private async refreshContext(now: number): Promise<void> {
    const last = await this.env.DB.prepare("SELECT started_at FROM runs WHERE kind = 'context' ORDER BY id DESC LIMIT 1").first<{ started_at: string }>();
    if (last && now - Date.parse(last.started_at) < CONTEXT_TTL_MS) return;
    const started = Date.now();
    const { context, errors } = await marketContext(this.http, this.env.COINGECKO_API_KEY);
    await this.logRun("context", started, context, errors.length ? errors.join("; ") : null);
  }

  // ── Прибирання ───────────────────────────────────────────────────────────

  /**
   * Раз на добу видаляє старі знімки (крім тих, на які посилаються сигнали), новини і журнал запусків.
   * Видаляє порціями, щоб не впертися в ліміти D1.
   */
  private async cleanup(now: number): Promise<void> {
    const db = this.env.DB;
    const last = await db.prepare("SELECT started_at FROM runs WHERE kind = 'cleanup' ORDER BY id DESC LIMIT 1").first<{ started_at: string }>();
    if (last && now - Date.parse(last.started_at) < 20 * HOUR) return;
    const started = Date.now();
    const days = await this.setting("retention_days", 30);
    const cutoff = new Date(now - days * 24 * HOUR).toISOString();
    const runsCutoff = new Date(now - Math.max(days, 90) * 24 * HOUR).toISOString();
    const [snapshots, news, picks, runs, botOrders] = await db.batch<never>([
      db
        .prepare(
          `DELETE FROM snapshots WHERE id IN (
             SELECT s.id FROM snapshots s JOIN runs r ON r.id = s.run_id
             WHERE r.started_at < ? AND s.id NOT IN (SELECT snapshot_id FROM signals WHERE snapshot_id IS NOT NULL)
             LIMIT 20000)`,
        )
        .bind(cutoff),
      db.prepare("DELETE FROM news WHERE id IN (SELECT id FROM news WHERE ts < ? LIMIT 20000)").bind(cutoff),
      // Ідеї лишаються назавжди (історія й облік); видаляються лише старі повтори, які в облік не йдуть.
      db.prepare("DELETE FROM picks WHERE id IN (SELECT id FROM picks WHERE is_repeat = 1 AND created_at < ? AND status != 'open' LIMIT 20000)").bind(runsCutoff),
      db
        .prepare(
          `DELETE FROM runs WHERE id IN (
             SELECT id FROM runs WHERE started_at < ? AND kind IN ('scan', 'news', 'signals', 'probe', 'pipeline', 'bot')
               AND id NOT IN (SELECT run_id FROM snapshots) LIMIT 20000)`,
        )
        .bind(runsCutoff),
      // Угоди ботів лишаються назавжди; зняті без виконання лімітки потрібні лише для частки виконаних за останній час.
      db.prepare("DELETE FROM bot_orders WHERE id IN (SELECT id FROM bot_orders WHERE status = 'cancelled' AND created_at < ? LIMIT 20000)").bind(cutoff),
    ]);
    await this.logRun(
      "cleanup",
      started,
      { retentionDays: days, snapshots: snapshots!.meta.changes, news: news!.meta.changes, picks: picks!.meta.changes, runs: runs!.meta.changes, botOrders: botOrders!.meta.changes },
      null,
    );
  }

  // ── Сповіщення ───────────────────────────────────────────────────────────

  private async push(message: PushMessage): Promise<PushOutcome> {
    const rows = await this.env.DB.prepare("SELECT endpoint, keys FROM push_subscriptions").all<{ endpoint: string; keys: string }>();
    const subscriptions = rows.results.flatMap((r): StoredSubscription[] => {
      try {
        const s = parseSubscription({ endpoint: r.endpoint, keys: JSON.parse(r.keys) });
        return s ? [s] : [];
      } catch {
        return [];
      }
    });
    const outcome = await sendPush(
      this.http,
      {
        vapidPrivateKey: this.env.VAPID_PRIVATE_KEY,
        vapidSubject: this.env.VAPID_SUBJECT,
        telegramToken: this.env.TELEGRAM_BOT_TOKEN,
        telegramChatId: this.env.TELEGRAM_CHAT_ID,
      },
      subscriptions,
      message,
      this.env.APP_ORIGIN,
    );
    if (outcome.webPush.expired.length) {
      const del = this.env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?");
      await this.env.DB.batch(outcome.webPush.expired.map((e) => del.bind(e)));
    }
    return outcome;
  }
}
