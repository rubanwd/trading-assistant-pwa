-- Восьмий бот Event Driven (bot = 'evt'): торгівля подіями з надійних джерел.
--
-- Дві групи подій. Оголошення самої Bybit (/v5/announcements/index, типи new_crypto і delistings) —
-- першоджерело, напрям задає тип події, і заголовок до моделі не йде взагалі. Новини зі стрічок —
-- недовірений текст: монету з заголовка дістає код за списком дозволених тикерів (великими літерами),
-- а на поля його перетворює сортувальник (агент news), і далі конвеєром ідуть лише ці поля.
--
-- Жодна подія не стає угодою без цінового підтвердження: від моменту події ринок має пройти 3…10 типових
-- рухів свічки на обсязі від 20× звичайного, і в той самий бік, що й подія. Останнє слово — за агентом event,
-- який бачить лише числа й переліки. Вхід за ринком, стоп 3 ATR(14) 1h, тейк 2R, горизонт 12 годин.
-- Облік у R, бо стоп є. Паперова торгівля: на біржу нічого не йде.
--
-- Оголошення опитує окремий Cron раз на 2 хвилини (Engine.pulse): він лише ставить крок bot:evt:run
-- у чергу, нічого не рахує й у базу не пише, поки нічого не сталося.
--
-- Бектест (npm run backtest:event, 2023-11 — 2026-10, 30 монет): саму новину перевірити нічим —
-- безкоштовного історичного архіву заголовків із часом публікації не існує, — тож подію в ньому підміняє
-- її ціновий відпечаток (ривок обсягу й розмаху на свічках 5m), а це ті самі функції, якими живий бот
-- підтверджує подію ціною. Зі стартовими значеннями: 990 угод, +0.072R на угоду після комісій,
-- 95% ДІ 0.010…0.130, разом 71R, просадка 20R, 0.9 події на добу; навчання +0.066R, тест +0.082R;
-- при проковзуванні 0.05% лишається +0.056R. Перевага тримається на верхній межі руху: без неї +0.025R
-- і просадка 52R. Затримка входу в межах години майже нічого не змінює (0 хв +0.051R, 15 хв +0.072R,
-- 60 хв +0.022R), тож швидкий шлях виправданий лише оголошеннями, яких бектест не бачить.
--
-- Бот стартово ВИМКНЕНИЙ: цінову частину перевірено, а новинну й модельну — ні.

-- Кожна подія, яку бот побачив, і що він із нею зробив: сюди пишуться і відхилені, бо саме з них видно,
-- чи працюють сита й чи не відсікає модель усе поспіль.
CREATE TABLE evt_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  seen_at TEXT NOT NULL,                 -- UTC, коли бот розглянув подію
  event_at TEXT NOT NULL,                -- UTC, час публікації події
  kind TEXT NOT NULL CHECK (kind IN ('announce', 'news')),
  source TEXT NOT NULL,                  -- bybit:new_crypto, bybit:delistings або назва стрічки
  announce_type TEXT CHECK (announce_type IN ('new_crypto', 'delistings')),  -- NULL для новин
  news_id INTEGER,                       -- рядок news, якщо подія з новини
  symbol TEXT NOT NULL,
  url TEXT NOT NULL,
  hash TEXT NOT NULL UNIQUE,             -- вид+джерело+адреса+монета: та сама подія не розглядається двічі
  side TEXT CHECK (side IN ('long', 'short')),  -- напрям, який задала подія; NULL — тон нейтральний
  age_min REAL,                          -- скільки хвилин минуло від публікації
  move_pct REAL,                         -- рух ціни від події, %
  move_sigma REAL,                       -- той самий рух у типових рухах свічки
  vol_mult REAL,                         -- обсяг після події, разів до звичайного
  atr_1h REAL,
  -- Чому подія стала або не стала угодою.
  decision TEXT NOT NULL CHECK (decision IN (
    'traded', 'no_confirm', 'stale', 'no_direction', 'no_slot', 'cooldown',
    'no_candles', 'ai_skip', 'ai_low_prob', 'ai_budget', 'disabled', 'error'
  )),
  ai_verdict TEXT CHECK (ai_verdict IN ('trade', 'skip')),
  ai_probability INTEGER,                -- % на «закриється в плюсі»
  ai_reason TEXT,                        -- значення з переліку EVENT_REASONS
  ai_note TEXT,
  position_id INTEGER                    -- позиція, якщо подію взято
);
CREATE INDEX evt_events_seen ON evt_events (seen_at DESC);
CREATE INDEX evt_events_news ON evt_events (news_id) WHERE news_id IS NOT NULL;
CREATE INDEX evt_events_symbol ON evt_events (symbol, decision);

CREATE TABLE evt_positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL,             -- 0 лише на мить між вставкою позиції та події
  opened_at TEXT NOT NULL,               -- UTC, вхід за ринком у момент розгляду
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('long', 'short')),
  entry REAL NOT NULL,
  stop REAL NOT NULL,
  target REAL NOT NULL,
  atr_1h REAL NOT NULL,
  max_hold_hours REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'target', 'stop', 'timeout')),
  closed_at TEXT,
  exit_price REAL,
  result_r REAL,                         -- до комісій
  fee_r REAL,                            -- вхід taker, тейк maker, стоп і час taker
  body TEXT NOT NULL                     -- JSON: подія, реакція ціни й відповідь моделі на момент входу
);
CREATE INDEX evt_positions_open ON evt_positions (status) WHERE status = 'open';
CREATE INDEX evt_positions_opened ON evt_positions (opened_at DESC);

-- Денний облік у R: для підсумків за 7 / 30 / 90 днів і кривої на сторінці бота.
CREATE TABLE evt_days (
  day TEXT PRIMARY KEY,                  -- YYYY-MM-DD UTC
  result_r REAL NOT NULL,                -- закриті позиції доби до комісій
  fee_r REAL NOT NULL,
  trades INTEGER NOT NULL,               -- скільки позицій закрито
  events INTEGER NOT NULL,               -- скільки подій розглянуто
  traded INTEGER NOT NULL,               -- скільки з них стали угодою
  open INTEGER NOT NULL                  -- скільки позицій лишилось відкритими
);

INSERT INTO settings (key, value) VALUES
  ('evt_enabled', '"off"'),
  ('evt_fast_pulse', '"on"'),
  ('evt_top_n', '30'),
  ('evt_max_positions', '3'),
  ('evt_vol_window', '288'),
  ('evt_min_vol_mult', '20'),
  ('evt_min_move_mult', '3'),
  ('evt_max_move_mult', '10'),
  ('evt_min_move_pct', '1'),
  ('evt_stop_atr', '3'),
  ('evt_min_stop_pct', '1'),
  ('evt_target_r', '2'),
  ('evt_max_hold_hours', '12'),
  ('evt_cooldown_hours', '12'),
  ('evt_direction', '"momentum"'),
  ('evt_sides', '"both"'),
  ('evt_max_age_min', '30'),
  ('evt_min_relevance', '0.7'),
  ('evt_min_impact', '"high"'),
  ('evt_require_ai', '"on"'),
  ('evt_min_prob', '45'),
  ('evt_max_ai_per_day', '20')
ON CONFLICT (key) DO NOTHING;
